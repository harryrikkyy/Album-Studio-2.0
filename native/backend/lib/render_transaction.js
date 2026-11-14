// A render's PSD and ownership cache form one durable transaction. Cooperating readers
// must recover under both project/output leases before trusting either public name.
// Large sheets are streamed through 1 MiB buffers; no customer/recovery file is deleted.
'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { isDeepStrictEqual } = require('util')
const MAX_CACHE_BYTES = 64 * 1024 * 1024
const MAX_JOURNAL_BYTES = 65536
// The supported positional file-offset bound, not an in-memory allocation.
const MAX_SHEET_BYTES = Number.MAX_SAFE_INTEGER
const STAGE = /^render-[a-f0-9-]{36}$/
const SHA = /^[a-f0-9]{64}$/
/**
 * @param {string} file
 */
const stat = (file) =>
  fs.promises.lstat(file, { bigint: true }).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
/**
 * @param {{ dev: unknown, ino: unknown } | null | undefined} a
 * @param {{ dev: unknown, ino: unknown } | null | undefined} b
 */
const sameNode = (a, b) => !!a && !!b && String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino)
/**
 * @param {Comparable | null | undefined} a
 * @param {Comparable | null | undefined} b
 */
const content = (a, b) => !!a && !!b && a.digest === b.digest && a.size === b.size
/**
 * @param {Comparable | null | undefined} a
 * @param {Comparable | null | undefined} b
 */
const matches = (a, b) => content(a, b) && /** @type {Comparable} */ (a).stamp === /** @type {Comparable} */ (b).stamp
/**
 * @param {Comparable | null | undefined} a
 * @param {Comparable | null | undefined} b
 */
const owned = (a, b) =>
  matches(a, b) &&
  sameNode(/** @type {Comparable} */ (a).node, /** @type {Comparable} */ (b).node) &&
  /** @type {Comparable} */ (a).mode === /** @type {Comparable} */ (b).mode
/**
 * @param {string} what
 */
const changed = (what) =>
  new Error(
    `The ${what} changed during rendering. ` +
      'Existing files and detached recovery snapshots were preserved; review them before retrying.',
  )
/**
 * @param {(() => unknown) | undefined} check
 */
function stopped(check) {
  if (check && check()) {
    /** @type {RecoverableError} */
    const error = new Error('Rendering was cancelled before commit.')
    error.code = 'RENDER_CANCELLED'
    throw error
  }
}

// The same stream/revision primitive will guard native document publication.
const readRecord = require('./verified_file').createVerifiedFileReader({ label: 'Render', changed })

const {
  syncDirectory,
  directory,
  writeNew,
  writeCommitPart,
  copyDetached,
  move,
  boundedNames,
  remember,
  retainedRecord,
  removeRetired,
  sameIdentity,
} = require('./publication_io').createPublicationIO({ subject: 'render', changed, readRecord })
/** @typedef {import('../../contracts/runtime').RecoverableError} RecoverableError */
/** @typedef {import('./verified_file').FileRecord} FileRecord */
/** @typedef {import('./verified_file').FileNode} FileNode */
/** @typedef {import('./publication_io').KnownSnapshots} KnownSnapshots */
/** @typedef {import('./sheets').RenderCache} RenderCache */
/** @typedef {import('./sheets').SheetRecord} SheetRecord */
/** @typedef {Omit<FileRecord, 'bytes'>} RecordDescription */
/**
 * What two files are compared by: a verified record, a journal's description of one, or a foreign public entry.
 * @typedef {{
 *   digest?: string,
 *   size?: string,
 *   stamp?: string,
 *   node?: FileNode,
 *   mode?: number,
 *   foreign?: boolean,
 * }} Comparable
 */
/** @typedef {{ albumFile: string, outputFolder: string }} RenderPaths */
/**
 * @typedef {{
 *   assertOwned: () => unknown,
 *   assertOutput: (requested: string) => unknown,
 *   isCancelled?: () => unknown,
 *   validateSnapshot?: () => unknown,
 * }} RenderCapabilities
 */
/**
 * @typedef {RenderPaths & {
 *   spreadId: string,
 *   source: string,
 *   sourceDigest: string,
 *   expectedProjectRevision: string,
 *   cacheBefore: string | null,
 *   sheetBefore: { digest: string, stamp: string, size?: string } | null,
 *   cacheNext: RenderCache & { spreads: Record<string, SheetRecord> },
 * }} RenderPublication
 */
/** @typedef {Awaited<ReturnType<typeof contextOf>>} RenderContext */
/** @typedef {ReturnType<typeof renderEntryNames>} EntryNames */
/**
 * @typedef {{
 *   kind: string,
 *   target: string,
 *   before: RecordDescription | null,
 *   after: RecordDescription,
 *   old: string,
 *   next: string,
 *   install: string,
 *   capture: string,
 *   discard: string,
 * }} RenderEntry
 */
/**
 * @typedef {{
 *   version: number,
 *   albumFile: string,
 *   output: string,
 *   name: string,
 *   stageNode: FileNode,
 *   spreadId: string,
 *   projectRevision: string,
 *   entries: RenderEntry[],
 *   commitNode?: FileNode,
 * }} RenderJournal
 */
/**
 * @typedef {Awaited<ReturnType<typeof readRenderRevisions>> & {
 *   logicalSheet: string,
 *   proposed: SheetRecord,
 * }} RenderSources
 */
/** @param {string} file */
const fingerprintRenderFile = (file) => readRecord(file)
/**
 * @template {FileRecord | null} T
 * @param {T} r
 * @returns {T extends FileRecord ? RecordDescription : null}
 */
const description = (r) =>
  /** @type {T extends FileRecord ? RecordDescription : null} */ (
    r && Object.fromEntries(Object.entries(r).filter(([key]) => key !== 'bytes'))
  )
/**
 * @param {RenderPaths} p
 * @param {RenderCapabilities} capabilities
 */
async function contextOf(p, capabilities) {
  if (
    !capabilities ||
    typeof capabilities.assertOwned !== 'function' ||
    typeof capabilities.assertOutput !== 'function'
  )
    throw new Error('Render publication/recovery requires owned project and output capabilities.')
  if (
    !p ||
    typeof p.albumFile !== 'string' ||
    !path.isAbsolute(p.albumFile) ||
    typeof p.outputFolder !== 'string' ||
    !path.isAbsolute(p.outputFolder)
  )
    throw new Error('Render project and output paths must be absolute.')
  await capabilities.assertOwned()
  await capabilities.assertOutput(p.outputFolder)
  const albumFile = await fs.promises.realpath(p.albumFile),
    output = await fs.promises.realpath(p.outputFolder)
  const outputNode = await directory(output),
    metadata = path.join(output, '.album-studio')
  const metadataNode = await directory(metadata, true),
    sheets = path.join(metadata, 'sheets'),
    sheetsNode = await directory(sheets, true)
  return {
    albumFile,
    logicalOutput: p.outputFolder,
    output,
    outputNode,
    metadata,
    metadataNode,
    sheets,
    sheetsNode,
    capabilities,
  }
}
/**
 * @param {RenderContext} c
 */
async function assertContext(c) {
  await c.capabilities.assertOwned()
  await c.capabilities.assertOutput(c.logicalOutput)
  if (
    (await fs.promises.realpath(c.logicalOutput)) !== c.output ||
    (await fs.promises.realpath(c.albumFile)) !== c.albumFile ||
    !sameNode(c.outputNode, await directory(c.output)) ||
    !sameNode(c.metadataNode, await directory(c.metadata)) ||
    !sameNode(c.sheetsNode, await directory(c.sheets))
  )
    throw changed('project/output capability identity')
}
/**
 * @param {string} stage
 * @param {RecoverableError} error
 * @param {object} [result]
 */
function failureAt(stage, error, committed = false, result) {
  const retained = error.recoveryStage || stage
  /** @type {RecoverableError} */
  const failure = new Error(
    `${error.message} Render recovery evidence is retained at ${retained}. ` +
      'Preserve that folder and the current sheet/cache before retrying.',
    { cause: error },
  )
  failure.recoveryStage = retained
  failure.recoveryJournal = path.join(retained, 'journal.json')
  if (error.code) failure.code = error.code
  if (error.renderRestored !== undefined) failure.renderRestored = error.renderRestored
  if (error.recoveryRequired) failure.recoveryRequired = true
  if (committed || error.renderCommitted) {
    failure.renderCommitted = true
    if (result) Object.assign(failure, result)
  }
  return failure
}
/**
 * @param {any} n
 */
const validNode = (n) => n && /^\d+$/.test(n.dev) && /^\d+$/.test(n.ino)
/**
 * @param {any} r
 * @param {number} maximum
 */
const validRecord = (r, maximum) =>
  r &&
  SHA.test(r.digest || '') &&
  /^\d+$/.test(r.size || '') &&
  BigInt(r.size) <= BigInt(maximum) &&
  /^\d+:\d+$/.test(r.stamp || '') &&
  validNode(r.node) &&
  Number.isInteger(r.mode) &&
  r.mode >= 0 &&
  r.mode <= 0o777 &&
  Number.isFinite(r.mtimeMs) &&
  Number.isFinite(r.atimeMs)
/**
 * @param {unknown} id
 */
const validSpreadId = (id) => typeof id === 'string' && /^spread_[a-zA-Z0-9_-]+$/.test(id) && id.length <= 200
// A journal of this context's project and output, written in this exact stage directory.
/**
 * @param {any} journal
 * @param {RenderContext} c
 * @param {string} stage
 * @param {FileNode} stageNode
 */
function ownJournal(journal, c, stage, stageNode) {
  return (
    !!journal &&
    journal.version === 1 &&
    journal.albumFile === c.albumFile &&
    journal.output === c.output &&
    journal.name === path.basename(stage) &&
    STAGE.test(journal.name) &&
    sameNode(journal.stageNode, stageNode) &&
    (journal.commitNode === undefined || validNode(journal.commitNode)) &&
    SHA.test(journal.projectRevision || '') &&
    validSpreadId(journal.spreadId) &&
    Array.isArray(journal.entries) &&
    journal.entries.length === 2
  )
}
// A publication names a stable spread, an absolute staged source and exact prior, source and project revisions.
/**
 * @param {RenderPublication} p
 */
function validPublication(p) {
  return (
    !!p &&
    validSpreadId(p.spreadId) &&
    typeof p.source === 'string' &&
    path.isAbsolute(p.source) &&
    SHA.test(p.sourceDigest || '') &&
    SHA.test(p.expectedProjectRevision || '') &&
    (p.cacheBefore === null || SHA.test(p.cacheBefore || '')) &&
    (p.sheetBefore === null ||
      (!!p.sheetBefore && SHA.test(p.sheetBefore.digest || '') && /^\d+:\d+$/.test(p.sheetBefore.stamp || '')))
  )
}
// The fixed names and size limit of a journal entry: the sheet first, then the cache.
/**
 * @param {number} i
 */
function renderEntryNames(i) {
  const kind = i ? 'cache' : 'sheet',
    extension = i ? '.json' : '.psd'
  return {
    kind,
    limit: i ? MAX_CACHE_BYTES : MAX_SHEET_BYTES,
    old: `old-${kind}${extension}`,
    next: `next-${kind}${extension}`,
    install: `install-${kind}${extension}`,
  }
}
/**
 * @param {any} entry
 * @param {number} i
 * @param {string[]} targets
 * @param {EntryNames} names
 */
function validRenderEntry(entry, i, targets, names) {
  return (
    !!entry &&
    entry.kind === names.kind &&
    entry.target === targets[i] &&
    entry.old === names.old &&
    entry.next === names.next &&
    entry.install === names.install &&
    entry.capture === `captured-${names.kind}` &&
    entry.discard === `discard-${names.kind}` &&
    (entry.before === null || validRecord(entry.before, names.limit)) &&
    validRecord(entry.after, names.limit)
  )
}
// Each retained copy of an entry: absent where the entry records none, present where an old or next
// copy is required, and the recorded revision (old and next read-only, the rest the same file).
/**
 * @param {KnownSnapshots | undefined} known
 * @param {string} stage
 * @param {RenderEntry} entry
 * @param {EntryNames} names
 */
async function checkRenderRetained(known, stage, entry, names) {
  const { old, next, install, limit } = names
  for (const [name, expected, identity] of /** @type {[string, RecordDescription | null, boolean][]} */ ([
    [old, entry.before, false],
    [next, entry.after, false],
    [install, entry.after, true],
    [entry.capture, entry.before, true],
    [entry.discard, entry.after, true],
  ])) {
    const actual = await retainedRecord(known, path.join(stage, name), limit)
    if (
      (!expected && actual) ||
      (expected && [old, next].includes(name) && !actual) ||
      (actual && !(identity ? owned(actual, expected) : matches(actual, expected)))
    )
      throw changed(`retained render ${name}`)
    if (actual && [old, next].includes(name) && actual.mode & 0o222)
      throw changed(`immutable render ${name} permissions`)
  }
}
// Every name in the stage is allowed by the journal (or a restore copy) and an independent regular
// file, and an uncommitted marker is no larger than a journal.
/**
 * @param {string} stage
 * @param {string[]} present
 * @param {Set<string>} allowed
 */
async function checkRenderStage(stage, present, allowed) {
  for (const name of present) {
    if (!allowed.has(name) && !/^restore-(sheet|cache)-[a-f0-9-]{36}$/.test(name))
      throw new Error(`Unexpected render recovery entry ${path.join(stage, name)} was preserved.`)
    const info = await stat(path.join(stage, name))
    if (!info || !info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) throw changed('render recovery entry')
    if (name === 'commit.part.json' && info.size > BigInt(MAX_JOURNAL_BYTES)) throw changed('render commit preparation')
  }
}
// Whether the stage holds a durable commit marker for exactly this journal revision.
/**
 * @param {string} stage
 * @param {RenderJournal} journal
 * @param {FileRecord} raw
 */
async function renderCommit(stage, journal, raw) {
  const marker = await readRecord(path.join(stage, 'commit.json'), MAX_JOURNAL_BYTES, true)
  if (!marker) return false
  if (journal.commitNode && !sameNode(marker.node, journal.commitNode)) throw changed('durable render commit identity')
  if (marker.mode & 0o222) throw changed('immutable render commit permissions')
  let value
  try {
    value = JSON.parse(String(marker.bytes))
  } catch (_) {
    throw new Error('The render commit marker is invalid JSON.')
  }
  if (!value || value.version !== 1 || value.journal !== raw.digest)
    throw new Error('The render commit marker does not match the exact journal revision.')
  return true
}
/**
 * @param {RenderContext} c
 * @param {string} stage
 * @param {KnownSnapshots} [known]
 */
async function journalOf(c, stage, known, contents = true) {
  const stageNode = await directory(stage),
    raw = await readRecord(path.join(stage, 'journal.json'), MAX_JOURNAL_BYTES, true)
  if (!raw) throw new Error('The render recovery journal is missing.')
  if (raw.mode & 0o222) throw changed('immutable render journal permissions')
  let journal
  try {
    journal = JSON.parse(String(raw.bytes))
  } catch (_) {
    throw new Error('The render recovery journal is invalid JSON.')
  }
  if (!ownJournal(journal, c, stage, stageNode))
    throw new Error('Invalid render recovery identity; no public files were changed.')
  const targets = [path.join(c.sheets, `${journal.spreadId}.psd`), path.join(c.metadata, 'render-cache.json')]
  const allowed = new Set(['journal.json', 'commit.part.json', 'commit.json'])
  for (const [i, entry] of journal.entries.entries()) {
    const names = renderEntryNames(i)
    if (!validRenderEntry(entry, i, targets, names))
      throw new Error('Invalid render snapshot paths or revisions; no public files were changed.')
    for (const name of [names.old, names.next, names.install, entry.capture, entry.discard]) allowed.add(name)
    if (contents) await checkRenderRetained(known, stage, entry, names)
  }
  const present = await fs.promises.readdir(stage)
  await checkRenderStage(stage, present, allowed)
  return { journal, digest: raw.digest, committed: await renderCommit(stage, journal, raw), names: present }
}
/**
 * @param {string} file
 * @param {number} maximum
 * @param {string} expectedDigest
 */
async function optionalPublic(file, maximum, expectedDigest) {
  const info = await stat(file)
  if (!info) return null
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) return { foreign: true }
  return readRecord(file, maximum, false, { expectedDigest })
}
/**
 * @param {RenderContext} c
 * @param {RenderJournal} journal
 * @param {boolean} pending
 */
async function inspect(c, journal, pending) {
  await assertContext(c)
  const results = []
  for (const [i, entry] of journal.entries.entries()) {
    const current = await optionalPublic(entry.target, i ? MAX_CACHE_BYTES : MAX_SHEET_BYTES, entry.after.digest)
    const old = matches(current, entry.before),
      next = owned(current, entry.after)
    if (pending && current && !old && !next)
      throw new Error(`Render rollback conflict at ${entry.target}. A manual or unrelated file was preserved.`)
    results.push({ entry, current, old, next })
  }
  return results
}
/**
 * @param {RenderContext} c
 * @param {string} stage
 * @param {RenderEntry} entry
 * @param {string} file
 * @param {FileRecord | null} actual
 */
async function returnCaptured(c, stage, entry, file, actual) {
  if (!actual || (await stat(entry.target))) return
  const restore = path.join(stage, `restore-${entry.kind}-${crypto.randomUUID()}`)
  await copyDetached(file, restore, actual)
  await assertContext(c)
  try {
    await move(restore, entry.target)
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY'].includes(/** @type {{ code: string }} */ (error).code)) throw error
  }
}
/**
 * @param {RenderContext} c
 * @param {string} stage
 * @param {KnownSnapshots} [known]
 */
async function retire(c, stage, known) {
  await journalOf(c, stage, known)
  await assertContext(c)
  const history = path.join(c.metadata, 'render-history')
  await directory(history, true)
  const destination = path.join(history, path.basename(stage)),
    before = await stat(stage)
  try {
    await move(stage, destination)
  } catch (error) {
    if (!(await stat(stage)) && sameNode(before, await stat(destination)))
      throw failureAt(destination, /** @type {RecoverableError} */ (error))
    throw error
  }
  try {
    await journalOf(c, destination, known)
  } catch (error) {
    throw failureAt(destination, /** @type {RecoverableError} */ (error))
  }
  return destination
}
// A publication keeps its spread's newest committed history and removes the older committed ones,
// so retained snapshots stay bounded per spread. A history goes only when its committed journal
// records that exact directory and names every entry in it; restored, unreadable or changed
// histories are kept. A failed removal keeps the rest: the publication has committed.
/**
 * @param {RenderContext} c
 * @param {string} kept
 * @param {string} spreadId
 */
async function pruneHistory(c, kept, spreadId) {
  try {
    const history = path.dirname(kept)
    for (const name of await boundedNames(history)) {
      const stage = path.join(history, name)
      if (stage === kept || !STAGE.test(name)) continue
      const state = await journalOf(c, stage, undefined, false).catch(() => null)
      if (!state || !state.committed || state.journal.spreadId !== spreadId) continue
      await assertContext(c)
      await removeRetired(stage, state.names)
    }
  } catch (_) {
    /* The remaining histories are retained. */
  }
}
/**
 * @param {RenderContext} c
 * @param {string} stage
 */
async function recoverStage(c, stage) {
  let committed = false
  try {
    const state = await journalOf(c, stage),
      { journal } = state
    committed = state.committed
    const entries = await inspect(c, journal, !committed)
    if (!committed) {
      // Validate both public names before modifying either. Then roll cache back first.
      for (const { entry, old, next } of entries.reverse()) {
        if (next && !old) {
          await assertContext(c)
          const discard = path.join(stage, entry.discard)
          if (await stat(discard)) throw new Error(`A duplicate discard file ${discard} prevents automatic rollback.`)
          await move(entry.target, discard)
          const captured = await readRecord(discard)
          if (!owned(captured, entry.after)) {
            await returnCaptured(c, stage, entry, discard, captured)
            throw changed('sheet/cache during rollback capture')
          }
        }
        if (!old && entry.before) {
          const restore = path.join(stage, `restore-${entry.kind}-${crypto.randomUUID()}`)
          await copyDetached(path.join(stage, entry.old), restore, entry.before)
          await assertContext(c)
          await move(restore, entry.target)
        }
      }
      const final = await inspect(c, journal, true)
      if (final.some(({ entry, current, old }) => (entry.before ? !old : !!current)))
        throw new Error('The restored render pair changed; recovery evidence was preserved.')
    }
    // A durable commit is final. Later customer edits are never rewritten during retirement.
    return { state: committed ? 'committed' : 'restored', historyPath: await retire(c, stage) }
  } catch (error) {
    throw failureAt(stage, /** @type {RecoverableError} */ (error), committed)
  }
}
/**
 * @param {RenderContext} c
 */
async function recoverInContext(c) {
  await assertContext(c)
  const recovered = [],
    orphanStages = []
  for (const name of (await fs.promises.readdir(c.metadata)).sort()) {
    if (name.startsWith('.render-prepare-')) {
      orphanStages.push(path.join(c.metadata, name))
      continue
    }
    if (!STAGE.test(name)) continue
    recovered.push({ stage: path.join(c.metadata, name), ...(await recoverStage(c, path.join(c.metadata, name))) })
  }
  return { recovered, orphanStages }
}
/**
 * Editors without a project recovery capability must defer an interrupted render.
 * @param {string} output
 */
async function assertRendersSettled(output) {
  const metadata = path.join(output, '.album-studio')
  if (!(await stat(metadata))) return
  const identity = await directory(metadata)
  for (const name of await boundedNames(metadata)) {
    if (!STAGE.test(name)) continue
    const stage = path.join(metadata, name)
    throw Object.assign(
      new Error(
        'An earlier render must finish recovery before this sheet can be saved. ' +
          `Reopen the album's render/export plan; preserve the evidence at ${stage}.`,
      ),
      /** @satisfies {Partial<RecoverableError>} */ ({
        code: 'RENDER_RECOVERY_REQUIRED',
        recoveryRequired: true,
        recoveryStage: stage,
        recoveryJournal: path.join(stage, 'journal.json'),
      }),
    )
  }
  if (!sameNode(identity, await directory(metadata))) throw changed('render recovery directory identity')
}
/**
 * @param {RenderPaths} p
 * @param {RenderCapabilities} capabilities
 */
async function recoverRenders(p, capabilities) {
  return recoverInContext(await contextOf(p, capabilities))
}
/**
 * @param {RenderContext} c
 * @param {RenderPublication} p
 */
async function checkSnapshot(c, p) {
  await assertContext(c)
  stopped(c.capabilities.isCancelled)
  const project = await readRecord(c.albumFile, MAX_CACHE_BYTES, false, { expectedDigest: p.expectedProjectRevision })
  if (!project || project.digest !== p.expectedProjectRevision) throw changed('project revision')
  if (c.capabilities.validateSnapshot) await c.capabilities.validateSnapshot()
  stopped(c.capabilities.isCancelled)
}
/**
 * @param {FileRecord | null} record
 * @param {string} albumFile
 */
function parseCache(record, albumFile) {
  if (!record) return {}
  let value
  try {
    value = JSON.parse(String(record.bytes))
  } catch (_) {
    throw new Error('The existing render cache is invalid JSON; its bytes were preserved.')
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (value.version === 2 && (!value.spreads || typeof value.spreads !== 'object' || Array.isArray(value.spreads)))
  )
    throw new Error('The existing render cache structure is invalid; its bytes were preserved.')
  if (value.albumFile !== undefined && value.albumFile !== albumFile)
    throw new Error('The rendered-sheet folder belongs to another project; choose a separate output folder.')
  return value
}

// The optional snapshot and cancellation validators, where given, are functions.
/**
 * @param {RenderCapabilities} capabilities
 */
function validRenderCapabilities(capabilities) {
  return !(
    (capabilities &&
      capabilities.validateSnapshot !== undefined &&
      typeof capabilities.validateSnapshot !== 'function') ||
    (capabilities && capabilities.isCancelled !== undefined && typeof capabilities.isCancelled !== 'function')
  )
}
// The exact public sheet and cache this publication replaces, and its verified staged source.
/**
 * @param {RenderContext} c
 * @param {RenderPublication} p
 */
async function readRenderRevisions(c, p) {
  const sheet = path.join(c.sheets, `${p.spreadId}.psd`),
    cacheFile = path.join(c.metadata, 'render-cache.json')
  const beforeSheet = await readRecord(sheet, MAX_SHEET_BYTES, false, {
    expectedDigest: p.sheetBefore && p.sheetBefore.digest,
  })
  const beforeCache = await readRecord(cacheFile, MAX_CACHE_BYTES, true, { expectedDigest: p.cacheBefore })
  if (
    p.sheetBefore
      ? !matches(beforeSheet, { ...p.sheetBefore, size: p.sheetBefore.size || p.sheetBefore.stamp.split(':')[0] })
      : beforeSheet
  )
    throw changed('previous sheet revision')
  if (p.cacheBefore ? !beforeCache || beforeCache.digest !== p.cacheBefore : beforeCache)
    throw changed('render-cache revision')
  const oldCache = parseCache(beforeCache, c.albumFile),
    source = await readRecord(p.source, MAX_SHEET_BYTES, false, { expectedDigest: p.sourceDigest })
  if (!source || source.digest !== p.sourceDigest) throw changed('staged source revision')
  return { sheet, cacheFile, beforeSheet, beforeCache, oldCache, source }
}
// The next cache names this project and spread, leaves every other spread as it was and keeps the
// sheet at its reserved path. Returns the spread's proposed record.
/**
 * @param {RenderPublication} p
 * @param {RenderContext} c
 * @param {any} oldCache
 * @param {string} logicalSheet
 */
function checkNextCache(p, c, oldCache, logicalSheet) {
  if (
    !p.cacheNext ||
    p.cacheNext.version !== 2 ||
    p.cacheNext.albumFile !== c.albumFile ||
    !p.cacheNext.spreads ||
    typeof p.cacheNext.spreads !== 'object' ||
    Array.isArray(p.cacheNext.spreads) ||
    !p.cacheNext.spreads[p.spreadId]
  )
    throw new Error('The next render cache must identify the canonical project and rendered spread.')
  if (oldCache.version === 2) {
    /**
     * @param {{ spreads: Record<string, unknown> }} value
     */
    const unchanged = (value) => Object.fromEntries(Object.entries(value.spreads).filter(([id]) => id !== p.spreadId))
    if (!isDeepStrictEqual(unchanged(oldCache), unchanged(p.cacheNext)))
      throw new Error('The next render cache changes another spread; preserve its exact ownership record.')
  }
  const proposed = p.cacheNext.spreads[p.spreadId]
  if (
    (proposed.path !== undefined && path.resolve(proposed.path) !== path.resolve(logicalSheet)) ||
    (proposed.outputFolder !== undefined && path.resolve(proposed.outputFolder) !== path.resolve(c.logicalOutput))
  )
    throw new Error('The next sheet record is outside the reserved logical output path.')
  return proposed
}
// Retains detached copies of the source, the current sheet and cache and the next cache in the
// private folder, then writes the immutable journal that names them.
/**
 * @param {RenderContext} c
 * @param {RenderPublication} p
 * @param {string} prepared
 * @param {string} name
 * @param {KnownSnapshots} known
 * @param {RenderSources} sources
 */
async function prepareRender(c, p, prepared, name, known, sources) {
  const { sheet, cacheFile, beforeSheet, beforeCache, source, logicalSheet, proposed } = sources
  /**
   * @param {string} from
   * @param {string} file
   * @param {FileRecord} expected
   * @param {number} [mode]
   */
  const retainCopy = async (from, file, expected, mode) => {
    const target = path.join(prepared, file),
      record = await copyDetached(from, target, expected, mode)
    await remember(known, target, record)
    return record
  }
  const snapshot = await retainCopy(p.source, 'next-sheet.psd', source, 0o400)
  const installSheet = await retainCopy(path.join(prepared, 'next-sheet.psd'), 'install-sheet.psd', {
    ...snapshot,
    mode: source.mode,
  })
  if (beforeSheet) await retainCopy(sheet, 'old-sheet.psd', beforeSheet, 0o400)
  if (beforeCache) await retainCopy(cacheFile, 'old-cache.json', beforeCache, 0o400)
  const nextCache = {
    ...p.cacheNext,
    spreads: {
      ...p.cacheNext.spreads,
      [p.spreadId]: {
        ...proposed,
        path: logicalSheet,
        outputFolder: c.logicalOutput,
        sheet: installSheet.stamp,
        sheetDigest: installSheet.digest,
      },
    },
  }
  const bytes = Buffer.from(JSON.stringify(nextCache, null, 1))
  if (bytes.length > MAX_CACHE_BYTES) throw new Error('The next render cache exceeds its supported 64 MiB JSON policy.')
  await writeNew(path.join(prepared, 'next-cache.json'), bytes, 0o400)
  const nextCacheRecord = await readRecord(path.join(prepared, 'next-cache.json'), MAX_CACHE_BYTES)
  if (!nextCacheRecord) throw changed('prepared render cache')
  await remember(known, path.join(prepared, 'next-cache.json'), nextCacheRecord)
  const installCache = await retainCopy(path.join(prepared, 'next-cache.json'), 'install-cache.json', {
    ...nextCacheRecord,
    mode: beforeCache ? beforeCache.mode : 0o600,
  })
  const entries = /** @type {Array<[string, string, FileRecord | null, FileRecord]>} */ ([
    ['sheet', sheet, beforeSheet, installSheet],
    ['cache', cacheFile, beforeCache, installCache],
  ]).map(([kind, target, before, after]) => ({
    kind,
    target,
    before: description(before),
    after: description(after),
    old: `old-${kind}${kind === 'sheet' ? '.psd' : '.json'}`,
    next: `next-${kind}${kind === 'sheet' ? '.psd' : '.json'}`,
    install: `install-${kind}${kind === 'sheet' ? '.psd' : '.json'}`,
    capture: `captured-${kind}`,
    discard: `discard-${kind}`,
  }))
  // Reserve the marker's independent inode before sealing the journal. Its contents
  // are filled only after both public files pass verification; an identical-byte
  // substituted marker can never acquire this transaction's restart authority.
  const commitNode = await writeNew(path.join(prepared, 'commit.part.json'), '', 0o600)
  const journal = {
    version: 1,
    albumFile: c.albumFile,
    output: c.output,
    name,
    stageNode: await directory(prepared),
    spreadId: p.spreadId,
    projectRevision: p.expectedProjectRevision,
    entries,
    commitNode,
  }
  const journalBytes = Buffer.from(JSON.stringify(journal)),
    journalRevision = crypto.createHash('sha256').update(journalBytes).digest('hex')
  await writeNew(path.join(prepared, 'journal.json'), journalBytes, 0o400)
  await syncDirectory(prepared)
  return { entries, journal, journalRevision, commitNode, installSheet, installCache, nextCache }
}
// Captures each current public file into the stage and installs its prepared copy, re-checking the
// snapshot, the journal and each file's identity around every move.
/**
 * @param {RenderContext} c
 * @param {RenderPublication} p
 * @param {string} stage
 * @param {RenderEntry[]} entries
 * @param {KnownSnapshots} known
 * @param {() => Promise<unknown>} exactJournal
 */
async function installRender(c, p, stage, entries, known, exactJournal) {
  for (const entry of entries) {
    await checkSnapshot(c, p)
    await exactJournal()
    // Identity checks around the moves: the captured original is re-read once captured, and the
    // published pair is re-read just before the commit marker.
    const current = await stat(entry.target)
    if (entry.before ? !sameIdentity(current, entry.before) : current)
      throw changed(`existing ${entry.kind} at publication`)
    if (entry.before) {
      await move(entry.target, path.join(stage, entry.capture))
      const captured = await readRecord(path.join(stage, entry.capture), undefined, false, {
        expectedDigest: entry.before.digest,
      })
      if (!captured || !owned(captured, entry.before)) {
        await returnCaptured(c, stage, entry, path.join(stage, entry.capture), captured)
        throw changed(`${entry.kind} at atomic capture`)
      }
      await remember(known, path.join(stage, entry.capture), captured)
    }
    await checkSnapshot(c, p)
    await move(path.join(stage, entry.install), entry.target)
    if (!sameIdentity(await stat(entry.target), entry.after)) throw changed(`installed ${entry.kind}`)
  }
}
// Confirms the published pair is this publication's, then writes, verifies and moves the commit
// marker that makes it final.
/**
 * @param {RenderContext} c
 * @param {RenderPublication} p
 * @param {string} stage
 * @param {RenderJournal} journal
 * @param {string} journalRevision
 * @param {FileNode} commitNode
 * @param {() => Promise<unknown>} exactJournal
 */
async function commitRender(c, p, stage, journal, journalRevision, commitNode, exactJournal) {
  await exactJournal()
  const publicEntries = await inspect(c, journal, true)
  if (publicEntries.some(({ next }) => !next)) throw changed('published sheet/cache ownership')
  await checkSnapshot(c, p)
  const markerBytes = Buffer.from(JSON.stringify({ version: 1, journal: journalRevision })),
    markerDigest = crypto.createHash('sha256').update(markerBytes).digest('hex')
  await writeCommitPart(stage, markerBytes, commitNode)
  // Honour stop/source changes even if they occur during the commit record's write/fsync.
  await checkSnapshot(c, p)
  await exactJournal()
  const marker = await readRecord(path.join(stage, 'commit.part.json'), MAX_JOURNAL_BYTES)
  if (
    !marker ||
    marker.digest !== markerDigest ||
    marker.size !== String(markerBytes.length) ||
    !sameNode(marker.node, commitNode) ||
    marker.mode & 0o222
  )
    throw changed('exact render commit preparation bytes or identity')
  await move(path.join(stage, 'commit.part.json'), path.join(stage, 'commit.json'), commitNode)
  await exactJournal()
}
// After a failed publication: decide whether the stage was exposed, recover it, and report where
// the evidence stays and whether the pair had committed.
/**
 * @param {RenderContext} c
 * @param {RecoverableError} error
 * @param {string} prepared
 * @param {string} stage
 * @param {boolean} exposed
 * @param {boolean} committed
 * @param {object | undefined} result
 */
async function failedRender(c, error, prepared, stage, exposed, committed, result) {
  if (!exposed && !(await stat(prepared)) && (await stat(stage))) exposed = true
  if (exposed && (await stat(stage))) {
    try {
      const state = await journalOf(c, stage)
      committed = state.committed
      const recovery = await recoverStage(c, stage)
      error.recoveryStage = recovery.historyPath
      if (!state.committed) error.renderRestored = true
    } catch (recovery) {
      error.message += ` ${/** @type {RecoverableError} */ (recovery).message}`
      error.recoveryStage = /** @type {RecoverableError} */ (recovery).recoveryStage || stage
      error.recoveryRequired = true
      if (/** @type {RecoverableError} */ (recovery).renderCommitted) committed = true
    }
  }
  return failureAt(exposed ? stage : prepared, error, committed, result)
}

/**
 * cacheBefore is the exact SHA-256 of bytes read before construction, or null if absent.
 * sheetBefore is the verified prior digest/stamp (fingerprintRenderFile is convenient), or null.
 * cacheNext carries the complete next cache and recipe record; this function fills the final
 * detached install's path/stamp/digest before writing the immutable journal. Logical output
 * paths stay logical in the cache; physical paths are journal capability checks only.
 * @param {RenderPublication} p
 * @param {RenderCapabilities} capabilities
 */
async function publishRender(p, capabilities) {
  if (!validPublication(p))
    throw new Error('Render publication requires stable spread identity and exact prior/source/project revisions.')
  if (!validRenderCapabilities(capabilities))
    throw new Error('Render snapshot/cancellation validators must be functions.')
  const c = await contextOf(p, capabilities)
  await recoverInContext(c)
  await checkSnapshot(c, p)
  const sources = await readRenderRevisions(c, p)
  const logicalSheet = path.join(c.logicalOutput, '.album-studio', 'sheets', `${p.spreadId}.psd`)
  const proposed = checkNextCache(p, c, sources.oldCache, logicalSheet)
  const prepared = await fs.promises.mkdtemp(path.join(c.metadata, '.render-prepare-')),
    name = `render-${crypto.randomUUID()}`,
    stage = path.join(c.metadata, name)
  /** @type {KnownSnapshots} */
  const known = new Map()
  let exposed = false,
    committed = false,
    result
  try {
    const { entries, journal, journalRevision, commitNode, installSheet, installCache, nextCache } =
      await prepareRender(c, p, prepared, name, known, { ...sources, logicalSheet, proposed })
    const exactJournal = async () => {
      const state = await journalOf(c, stage, known)
      if (state.digest !== journalRevision) throw changed('durable render journal revision')
      return state
    }
    await checkSnapshot(c, p)
    await move(prepared, stage)
    exposed = true
    await exactJournal()
    result = {
      committed: true,
      sheetRecord: { ...description(installSheet), path: logicalSheet, outputFolder: c.logicalOutput },
      cacheRevision: installCache.digest,
      cache: nextCache,
      cacheData: nextCache,
    }
    await installRender(c, p, stage, entries, known, exactJournal)
    await commitRender(c, p, stage, journal, journalRevision, commitNode, exactJournal)
    committed = true
    const historyPath = await retire(c, stage, known)
    await pruneHistory(c, historyPath, p.spreadId)
    return { ...result, historyPath }
  } catch (error) {
    throw await failedRender(c, /** @type {RecoverableError} */ (error), prepared, stage, exposed, committed, result)
  }
}

module.exports = { publishRender, recoverRenders, assertRendersSettled, fingerprintRenderFile }
