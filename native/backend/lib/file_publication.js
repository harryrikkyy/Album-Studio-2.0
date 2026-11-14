// Compare-and-publish for a batch in one physical directory. Callers retain the
// namespace/domain capabilities throughout preparation, commit and recovery.
// Existing and proposed bytes are detached history, never hard links or garbage.
'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { assertPublicationParent, isPrivateName } = require('./publication_paths')
const { leaseHeld } = require('./project_lock')
const MAX_JOURNAL = 1024 * 1024
const SHA = /^[a-f0-9]{64}$/
const STAGE = /^files-[a-f0-9-]{36}$/
/** @param {string} file */
const stat = (file) =>
  fs.promises.lstat(file, { bigint: true }).catch((error) => {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null
    throw error
  })
/**
 * @param {{ dev: unknown, ino: unknown } | null | undefined} a
 * @param {{ dev: unknown, ino: unknown } | null | undefined} b
 */
const sameNode = (a, b) => !!a && !!b && String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino)
/**
 * @param {RecordLike | null | undefined} a
 * @param {RecordLike | null | undefined} b
 */
const matches = (a, b) => !!a && !!b && a.digest === b.digest && a.size === b.size && a.stamp === b.stamp
/**
 * @param {RecordLike | null | undefined} a
 * @param {RecordLike | null | undefined} b
 */
const owned = (a, b) =>
  matches(a, b) &&
  sameNode(/** @type {RecordLike} */ (a).node, /** @type {RecordLike} */ (b).node) &&
  /** @type {RecordLike} */ (a).mode === /** @type {RecordLike} */ (b).mode
/** @param {string} what */
const changed = (what) =>
  Object.assign(
    new Error(`The ${what} changed during file publication. Existing files and recovery evidence were preserved.`),
    /** @satisfies {Partial<RecoverableError>} */ ({ code: 'PUBLICATION_CONFLICT' }),
  )
// Finder and network volumes drop these into any folder a person browses; they are never records.
/** @param {string} name */
const ignorable = (name) => name === '.DS_Store' || name.startsWith('._')
/**
 * A conflict naming an entry Album Studio didn't create, and what to do about it.
 * @param {string} folder
 * @param {string} name
 */
function unexpectedEntry(folder, name) {
  const error = changed('folder listing')
  error.message =
    `${folder} contains "${name}", an unexpected entry Album Studio didn't create. If you put it there, move it out ` +
    'and try again; otherwise keep it as evidence. Existing files and recovery evidence were preserved.'
  return error
}
const readRecord = require('./verified_file').createVerifiedFileReader({ label: 'Publication', changed })
const {
  directory,
  syncDirectory,
  writeNew,
  writeCommitPart,
  copyDetached,
  move,
  boundedNames,
  remember,
  retainedRecord,
  removeRetired,
  sameIdentity,
} = require('./publication_io').createPublicationIO({ subject: 'file publication', changed, readRecord })
/**
 * @typedef {import('../../contracts/runtime').RecoverableError} RecoverableError
 * @typedef {import('./verified_file').FileRecord} FileRecord
 * @typedef {import('./verified_file').FileNode} FileNode
 * @typedef {import('./publication_io').KnownSnapshots} KnownSnapshots
 * @typedef {Partial<FileRecord> & { foreign?: boolean }} RecordLike A record, or the marker of a non-regular file.
 * @typedef {RecoverableError & { publicationCommitted?: boolean, publicationRestored?: boolean }} PublicationError
 * @typedef {{
 *   assertOwned: () => unknown,
 *   assertTarget: (file: string) => unknown,
 *   validateSnapshot?: () => unknown,
 *   isCancelled?: () => unknown,
 * }} Capabilities
 * @typedef {{
 *   logical: string,
 *   physical: string,
 *   parentNode: FileNode,
 *   metadata: string,
 *   metadataNode: FileNode,
 *   capabilities: Capabilities,
 * }} PublicationContext
 * @typedef {{ name: string, before: FileRecord | null, after: FileRecord }} JournalEntry
 * @typedef {{
 *   version: number,
 *   name: string,
 *   folder: string,
 *   parentNode: FileNode,
 *   metadataNode: FileNode,
 *   stageNode: FileNode,
 *   entries: JournalEntry[],
 *   commitNode: FileNode,
 * }} Journal
 * @typedef {{ name: string, source: string, sourceDigest: string, before: FileRecord | null }} PublicationInput
 * @typedef {FileRecord & { name: string }} PublishedRecord
 * @typedef {{ committed: boolean, records: PublishedRecord[] }} PublishedBatch
 */
/** @param {{ dev?: unknown, ino?: unknown } | null | undefined} n */
const validNode = (n) =>
  !!n && typeof n.dev === 'string' && typeof n.ino === 'string' && /^\d{1,24}$/.test(n.dev) && /^\d{1,24}$/.test(n.ino)
/** @param {any} r A record read from a journal, not yet validated. */
const validRecord = (r) =>
  !!r &&
  typeof r.digest === 'string' &&
  typeof r.size === 'string' &&
  typeof r.stamp === 'string' &&
  SHA.test(r.digest) &&
  /^(0|[1-9]\d{0,15})$/.test(r.size || '') &&
  BigInt(r.size) <= BigInt(Number.MAX_SAFE_INTEGER) &&
  /^\d{1,16}:\d{1,16}$/.test(r.stamp || '') &&
  validNode(r.node) &&
  Number.isInteger(r.mode) &&
  r.mode >= 0 &&
  r.mode <= 0o777 &&
  Number.isFinite(r.mtimeMs) &&
  Number.isFinite(r.atimeMs)
/** @param {unknown} n */
const validName = (n) =>
  typeof n === 'string' &&
  n.length > 0 &&
  n.length <= 255 &&
  n.isWellFormed() &&
  !['.', '..'].includes(n) &&
  path.basename(n) === n &&
  !n.includes('\0') &&
  !isPrivateName(n)
/**
 * @param {string} stage
 * @param {any} error Whatever was thrown.
 * @param {boolean} [committed]
 * @param {PublishedBatch} [result]
 */
function failureAt(stage, error, committed = false, result) {
  const retained = error.recoveryStage || stage
  /** @type {PublicationError} */
  const failure = new Error(`${error.message} File publication evidence is retained at ${retained}.`, { cause: error })
  Object.assign(
    failure,
    /** @satisfies {Partial<RecoverableError & { publicationCommitted: boolean }>} */ ({
      code: error.code || 'PUBLICATION_FAILED',
      recoveryStage: retained,
      recoveryJournal: path.join(retained, 'journal.json'),
      publicationCommitted: committed || !!error.publicationCommitted,
    }),
  )
  if (error.publicationRestored) failure.publicationRestored = true
  if (error.recoveryRequired) failure.recoveryRequired = true
  if (failure.publicationCommitted && result) Object.assign(failure, result)
  return failure
}
/**
 * @param {string} folder
 * @param {Capabilities} capabilities
 */
async function context(folder, capabilities) {
  if (
    typeof folder !== 'string' ||
    !path.isAbsolute(folder) ||
    !capabilities ||
    typeof capabilities.assertOwned !== 'function' ||
    typeof capabilities.assertTarget !== 'function' ||
    (capabilities.validateSnapshot !== undefined && typeof capabilities.validateSnapshot !== 'function') ||
    (capabilities.isCancelled !== undefined && typeof capabilities.isCancelled !== 'function')
  )
    throw new Error('File publication requires an absolute directory and owned namespace/domain capabilities.')
  await capabilities.assertOwned()
  const physical = await fs.promises.realpath(folder),
    parentNode = await directory(physical)
  assertPublicationParent(physical)
  const metadata = path.join(physical, '.album-studio-publications'),
    metadataNode = await directory(metadata, true)
  return { logical: folder, physical, parentNode, metadata, metadataNode, capabilities }
}
/**
 * @param {PublicationContext} c
 * @param {string} [target]
 */
async function assertContext(c, target) {
  await c.capabilities.assertOwned()
  if (target) await c.capabilities.assertTarget(path.join(c.logical, target))
  if (
    (await fs.promises.realpath(c.logical)) !== c.physical ||
    !sameNode(await directory(c.physical), c.parentNode) ||
    !sameNode(await directory(c.metadata), c.metadataNode)
  )
    throw changed('publication directory identity')
}
/** @param {PublicationContext} c */
async function checkSnapshot(c) {
  await assertContext(c)
  if (c.capabilities.validateSnapshot) await c.capabilities.validateSnapshot()
  if (c.capabilities.isCancelled && c.capabilities.isCancelled())
    throw Object.assign(
      new Error('File publication was cancelled before commit.'),
      /** @satisfies {Partial<RecoverableError>} */ ({ code: 'PUBLICATION_CANCELLED' }),
    )
}
// A journal this publication wrote for this folder and stage: version 1, its own name and nodes,
// a commit node, and 1-256 entries.
/**
 * @param {Journal} journal
 * @param {PublicationContext} c
 * @param {string} stage
 * @param {FileNode} stageNode
 */
function validPublicationJournal(journal, c, stage, stageNode) {
  return (
    !!journal &&
    journal.version === 1 &&
    journal.folder === c.physical &&
    journal.name === path.basename(stage) &&
    STAGE.test(journal.name) &&
    sameNode(journal.parentNode, c.parentNode) &&
    sameNode(journal.metadataNode, c.metadataNode) &&
    sameNode(journal.stageNode, stageNode) &&
    validNode(journal.commitNode) &&
    Array.isArray(journal.entries) &&
    journal.entries.length > 0 &&
    journal.entries.length <= 256
  )
}
const RETAINED_PREFIXES = ['old', 'next', 'install', 'captured', 'discard']
// Whether a retained copy contradicts its entry: present where the entry records none, missing
// where an old or next copy is required, or not the recorded revision (old and next read-only).
/**
 * @param {string} prefix
 * @param {FileRecord | null} actual
 * @param {FileRecord | null} expected
 */
function retainedMismatch(prefix, actual, expected) {
  const kept = prefix === 'old' || prefix === 'next'
  return (
    (!expected && actual) ||
    (expected && kept && !actual) ||
    (actual && !(kept ? matches(actual, expected) && !(actual.mode & 0o222) : owned(actual, expected)))
  )
}
// One journal entry: a valid name not seen before and valid before/after records. Its retained
// copies' names become allowed; with contents, each must also hold what the entry records.
/**
 * @param {KnownSnapshots | undefined} known
 * @param {string} stage
 * @param {JournalEntry} entry
 * @param {number} i
 * @param {Set<string>} names
 * @param {Set<string>} allowed
 * @param {boolean} contents
 */
async function checkPublicationEntry(known, stage, entry, i, names, allowed, contents) {
  if (
    !entry ||
    !validName(entry.name) ||
    names.has(entry.name) ||
    (entry.before !== null && !validRecord(entry.before)) ||
    !validRecord(entry.after)
  )
    throw changed('publication entry identity')
  names.add(entry.name)
  for (const prefix of RETAINED_PREFIXES) {
    const name = `${prefix}-${i}`
    allowed.add(name)
    if (!contents) continue
    const actual = await retainedRecord(known, path.join(stage, name)),
      expected = prefix === 'old' || prefix === 'captured' ? entry.before : entry.after
    if (retainedMismatch(prefix, actual, expected)) throw changed(`retained publication ${name}`)
  }
}
// Every name in the stage is allowed by the journal (or a restore copy) and an independent regular
// file, and an uncommitted marker is no larger than a journal.
/**
 * @param {string} stage
 * @param {string[]} present
 * @param {Set<string>} allowed
 */
async function checkStageFiles(stage, present, allowed) {
  for (const name of present) {
    if (!allowed.has(name) && !/^restore-\d{1,3}-[a-f0-9-]{36}$/.test(name)) throw unexpectedEntry(stage, name)
    const info = await stat(path.join(stage, name))
    if (
      !info ||
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1n ||
      (name === 'commit.part.json' && info.size > BigInt(MAX_JOURNAL))
    )
      throw changed('publication recovery file identity')
  }
}
// Whether the stage holds a durable commit marker for exactly this journal revision.
/**
 * @param {string} stage
 * @param {Journal} journal
 * @param {string} digest
 */
async function publicationCommitted(stage, journal, digest) {
  const marker = await readRecord(path.join(stage, 'commit.json'), MAX_JOURNAL, true)
  if (!marker) return false
  if (!sameNode(marker.node, journal.commitNode) || marker.mode & 0o222)
    throw changed('durable publication commit identity')
  let value
  try {
    value = JSON.parse(String(marker.bytes))
  } catch (_) {
    throw changed('publication commit JSON')
  }
  if (!value || value.version !== 1 || value.journal !== digest) throw changed('exact publication commit revision')
  return true
}
/**
 * @param {PublicationContext} c
 * @param {string} stage
 * @param {KnownSnapshots} [known]
 * @param {boolean} [contents]
 */
async function journalOf(c, stage, known, contents = true) {
  const stageNode = await directory(stage),
    raw = await readRecord(path.join(stage, 'journal.json'), MAX_JOURNAL, true)
  if (!raw || raw.mode & 0o222) throw changed('immutable publication journal')
  /** @type {Journal} */
  let journal
  try {
    journal = JSON.parse(String(raw.bytes))
  } catch (_) {
    throw changed('publication journal JSON')
  }
  if (!validPublicationJournal(journal, c, stage, stageNode)) throw changed('publication journal identity')
  const names = new Set(),
    allowed = new Set(['journal.json', 'commit.part.json', 'commit.json'])
  for (const [i, entry] of journal.entries.entries())
    await checkPublicationEntry(known, stage, entry, i, names, allowed, contents)
  const present = await boundedNames(stage)
  await checkStageFiles(stage, present, allowed)
  return {
    journal,
    digest: raw.digest,
    committed: await publicationCommitted(stage, journal, raw.digest),
    names: present,
  }
}
/**
 * @param {PublicationContext} c
 * @param {Journal} journal
 * @param {boolean} pending
 */
async function inspect(c, journal, pending) {
  await assertContext(c)
  const results = []
  for (const [i, entry] of journal.entries.entries()) {
    await assertContext(c, entry.name)
    const target = path.join(c.physical, entry.name),
      info = await stat(target)
    const current = !info
      ? null
      : info.isFile() && !info.isSymbolicLink() && info.nlink === 1n
        ? await readRecord(target, undefined, false, { expectedDigest: entry.after.digest })
        : { foreign: true }
    const old = matches(current, entry.before),
      next = owned(current, entry.after)
    if (pending && current && !old && !next) throw changed(`manual or unrelated public file ${target}`)
    results.push({ i, entry, target, current, old, next })
  }
  return results
}
/**
 * @param {PublicationContext} c
 * @param {string} stage
 * @param {KnownSnapshots} [known]
 */
async function retire(c, stage, known) {
  await journalOf(c, stage, known)
  await assertContext(c)
  const history = path.join(c.metadata, 'history')
  await directory(history, true)
  const destination = path.join(history, path.basename(stage)),
    before = await stat(stage)
  try {
    await move(stage, destination)
  } catch (error) {
    if (!(await stat(stage)) && sameNode(before, await stat(destination))) throw failureAt(destination, error)
    throw error
  }
  try {
    await journalOf(c, destination, known)
  } catch (error) {
    throw failureAt(destination, error)
  }
  return destination
}
// A publication removes the older committed histories it supersedes, those whose every file it has
// just published again, so retained copies stay bounded per file. A history goes only when its
// committed journal records that exact directory and names every entry in it; restored, unreadable
// or changed histories are kept. A failed removal keeps the rest: the publication has committed.
/**
 * @param {PublicationContext} c
 * @param {string} kept
 * @param {string[]} published
 */
async function pruneHistory(c, kept, published) {
  try {
    const history = path.dirname(kept)
    for (const name of await boundedNames(history)) {
      const stage = path.join(history, name)
      if (stage === kept || !STAGE.test(name)) continue
      const state = await journalOf(c, stage, undefined, false).catch(() => null)
      if (!state || !state.committed || !state.journal.entries.every((entry) => published.includes(entry.name)))
        continue
      await assertContext(c)
      await removeRetired(stage, state.names)
    }
  } catch (_) {
    /* The remaining histories are retained. */
  }
}
/**
 * @param {PublicationContext} c
 * @param {string} stage
 * @param {number} i
 * @param {string} file
 * @param {string} target
 * @param {FileRecord | null} actual
 */
async function returnCaptured(c, stage, i, file, target, actual) {
  if (!actual || (await stat(target))) return
  const restore = path.join(stage, `restore-${i}-${crypto.randomUUID()}`)
  await copyDetached(file, restore, actual)
  await assertContext(c)
  try {
    await move(restore, target)
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY'].includes(/** @type {{ code: string }} */ (error).code)) throw error
  }
}
/**
 * @param {PublicationContext} c
 * @param {string} stage
 */
async function recoverStage(c, stage) {
  let committed = false
  try {
    const state = await journalOf(c, stage)
    committed = state.committed
    const entries = await inspect(c, state.journal, !committed)
    if (!committed) {
      for (const { i, entry, target, old, next } of entries.reverse()) {
        if (next && !old) {
          await assertContext(c, entry.name)
          const discard = path.join(stage, `discard-${i}`)
          if (await stat(discard)) throw changed('duplicate publication discard')
          await move(target, discard)
          const captured = await readRecord(discard)
          if (!owned(captured, entry.after)) {
            await returnCaptured(c, stage, i, discard, target, captured)
            throw changed('public file during rollback capture')
          }
        }
        if (!old && entry.before) {
          const restore = path.join(stage, `restore-${i}-${crypto.randomUUID()}`)
          await copyDetached(path.join(stage, `old-${i}`), restore, entry.before)
          await assertContext(c, entry.name)
          await move(restore, target)
        }
      }
      const final = await inspect(c, state.journal, true)
      if (final.some(({ entry, current, old }) => (entry.before ? !old : !!current)))
        throw changed('restored publication batch')
    }
    return { state: committed ? 'committed' : 'restored', historyPath: await retire(c, stage) }
  } catch (error) {
    throw failureAt(stage, error, committed)
  }
}
/** @param {PublicationContext} c */
async function recoverInContext(c) {
  await assertContext(c)
  /** @type {({ stage: string } & Awaited<ReturnType<typeof recoverStage>>)[]} */
  const recovered = [],
    /** @type {string[]} */
    orphanStages = []
  for (const name of await boundedNames(c.metadata)) {
    if (ignorable(name)) continue
    if (name.startsWith('.prepare-')) orphanStages.push(path.join(c.metadata, name))
    else if (STAGE.test(name))
      recovered.push({ stage: path.join(c.metadata, name), ...(await recoverStage(c, path.join(c.metadata, name))) })
    else if (['history', 'inputs'].includes(name)) await directory(path.join(c.metadata, name))
    else throw unexpectedEntry(c.metadata, name)
  }
  return { recovered, orphanStages }
}
const SETTLE_POLL_MS = 100
/** The first save stage in a folder's records, or null; anything Album Studio didn't create is refused. */
/** @param {string} metadata */
async function pendingStage(metadata) {
  for (const name of await boundedNames(metadata)) {
    if (ignorable(name)) continue
    if (STAGE.test(name)) return path.join(metadata, name)
    if (!['history', 'inputs'].includes(name) && !name.startsWith('.prepare-')) throw unexpectedEntry(metadata, name)
  }
  return null
}
/** Whether another process is saving into this folder now, i.e. holds the folder's file lease. */
/** @param {string} physical */
async function saveRunning(physical) {
  // An owner that can't be checked counts as running: waiting is safer than declaring a crash.
  return leaseHeld(path.join(physical, '.album-studio-namespace-files.json')).catch((error) => {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'PROJECT_LOCK_UNCERTAIN') return true
    throw error
  })
}
/** @param {string} stage */
const interruptedSave = (stage) =>
  Object.assign(
    new Error(
      'An interrupted native save must be recovered before reading these files. ' +
        `Reopen the album's render/export plan; preserve the evidence at ${stage}.`,
    ),
    /** @satisfies {Partial<RecoverableError>} */ ({
      code: 'PUBLICATION_RECOVERY_REQUIRED',
      recoveryRequired: true,
      recoveryStage: stage,
      recoveryJournal: path.join(stage, 'journal.json'),
    }),
  )
/** @param {string} stage */
const saveStillRunning = (stage) =>
  Object.assign(
    new Error('A save to these files is still running. Try again when it finishes.'),
    /** @satisfies {Partial<RecoverableError>} */ ({
      code: 'PUBLICATION_IN_PROGRESS',
      retryable: true,
      recoveryStage: stage,
    }),
  )
/**
 * Read-only callers must not interpret a temporarily missing native target as a new file. A save
 * that another process is still running is waited for, up to `waitMs`; a stage nobody holds is an
 * interrupted save, which album admission recovers.
 * @param {string} folder
 * @param {{ waitMs?: number }} [options]
 */
async function assertFilesSettled(folder, { waitMs = 30000 } = {}) {
  let physical
  try {
    physical = await fs.promises.realpath(folder)
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return
    throw error
  }
  const metadata = path.join(physical, '.album-studio-publications'),
    deadline = Date.now() + waitMs
  for (;;) {
    if (!(await stat(metadata))) return
    const identity = await directory(metadata),
      stage = await pendingStage(metadata)
    if (!stage) {
      if (!sameNode(identity, await directory(metadata))) throw changed('native publication metadata identity')
      return
    }
    if (!(await saveRunning(physical))) throw interruptedSave(stage)
    if (Date.now() >= deadline) throw saveStillRunning(stage)
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS))
  }
}
/**
 * @param {string} folder
 * @param {Capabilities} capabilities
 */
async function recoverFiles(folder, capabilities) {
  return recoverInContext(await context(folder, capabilities))
}
/**
 * Whether an interrupted save left a stage in this folder's publication records. Read-only.
 * @param {string} folder
 */
async function hasInterruptedSave(folder) {
  const metadata = path.join(folder, '.album-studio-publications'),
    info = await stat(metadata)
  if (!info) return false
  if (!info.isDirectory()) return true
  return (await boundedNames(metadata)).some((name) => STAGE.test(name))
}

/** Sources are private regular files, streamed into independent snapshots. The caller
 * supplies exact prior records (or null), never a fresh-at-save overwrite permission.
 * @param {{ folder: string, entries: PublicationInput[] }} request
 * @param {Capabilities} capabilities
 */
async function publishFiles({ folder, entries }, capabilities) {
  if (!validPublicationEntries(entries))
    throw new Error('Publication requires 1–256 distinct file names, exact prior records and staged source digests.')
  const c = await context(folder, capabilities)
  await recoverInContext(c)
  await checkSnapshot(c)
  const { before, sources } = await readPublicationRevisions(c, entries)
  const prepared = await fs.promises.mkdtemp(path.join(c.metadata, '.prepare-')),
    name = `files-${crypto.randomUUID()}`,
    stage = path.join(c.metadata, name)
  /** @type {KnownSnapshots} */
  const known = new Map()
  let exposed = false,
    committed = false,
    result
  try {
    const { records, journal, revision, commitNode } = await preparePublication(
      c,
      entries,
      before,
      sources,
      prepared,
      name,
      known,
    )
    const exactJournal = async () => {
      const state = await journalOf(c, stage, known)
      if (state.digest !== revision) throw changed('durable publication journal revision')
      return state
    }
    await checkSnapshot(c)
    await move(prepared, stage)
    exposed = true
    await exactJournal()
    result = { committed: true, records: records.map((e) => ({ name: e.name, ...e.after })) }
    await installPublication(c, stage, records, known, exactJournal)
    await commitPublication(c, stage, journal, revision, commitNode, exactJournal)
    committed = true
    const historyPath = await retire(c, stage, known)
    await pruneHistory(
      c,
      historyPath,
      records.map((record) => record.name),
    )
    return { ...result, historyPath }
  } catch (error) {
    throw await failedPublication(
      c,
      /** @type {PublicationError} */ (error),
      prepared,
      stage,
      exposed,
      committed,
      result,
    )
  }
}
// 1–256 distinct, valid names, each with an absolute staged source, its digest and an exact prior
// record (or null).
/** @param {PublicationInput[]} entries */
function validPublicationEntries(entries) {
  return (
    Array.isArray(entries) &&
    entries.length > 0 &&
    entries.length <= 256 &&
    !entries.some(
      (e) =>
        !e ||
        !validName(e.name) ||
        typeof e.source !== 'string' ||
        !path.isAbsolute(e.source) ||
        !SHA.test(e.sourceDigest || '') ||
        (e.before !== null && !validRecord(e.before)),
    ) &&
    new Set(entries.map((e) => e.name)).size === entries.length
  )
}
// Each entry's current public revision and staged source, read under the folder's capabilities;
// both must be exactly what the caller expects.
/**
 * @param {PublicationContext} c
 * @param {PublicationInput[]} entries
 */
async function readPublicationRevisions(c, entries) {
  const before = [],
    sources = []
  for (const entry of entries) {
    await assertContext(c, entry.name)
    const current = await readRecord(path.join(c.physical, entry.name), undefined, false, {
      expectedDigest: entry.before && entry.before.digest,
    })
    const source = await readRecord(entry.source, undefined, false, { expectedDigest: entry.sourceDigest })
    if (entry.before ? !owned(current, entry.before) : current) throw changed(`previous revision of ${entry.name}`)
    if (!source || source.digest !== entry.sourceDigest) throw changed(`staged source ${entry.name}`)
    before.push(current)
    sources.push(source)
  }
  return { before, sources }
}
// Copies each staged source (next, install) and current file (old) into the private preparation
// folder, then writes the immutable journal that names them.
/**
 * @param {PublicationContext} c
 * @param {PublicationInput[]} entries
 * @param {(FileRecord | null)[]} before
 * @param {FileRecord[]} sources
 * @param {string} prepared
 * @param {string} name
 * @param {KnownSnapshots} known
 */
async function preparePublication(c, entries, before, sources, prepared, name, known) {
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
  /** @type {JournalEntry[]} */
  const records = []
  for (const [i, entry] of entries.entries()) {
    const next = await retainCopy(entry.source, `next-${i}`, sources[i], 0o400)
    const after = await retainCopy(path.join(prepared, `next-${i}`), `install-${i}`, {
      ...next,
      mode: before[i] ? before[i].mode : 0o600,
    })
    if (before[i]) await retainCopy(path.join(c.physical, entry.name), `old-${i}`, before[i], 0o400)
    records.push({ name: entry.name, before: before[i], after })
  }
  const commitNode = await writeNew(path.join(prepared, 'commit.part.json'), '', 0o600)
  const journal = {
    version: 1,
    name,
    folder: c.physical,
    parentNode: c.parentNode,
    metadataNode: c.metadataNode,
    stageNode: await directory(prepared),
    entries: records,
    commitNode,
  }
  const bytes = Buffer.from(JSON.stringify(journal)),
    revision = crypto.createHash('sha256').update(bytes).digest('hex')
  if (bytes.length > MAX_JOURNAL) throw new Error('The publication journal exceeds its 1 MiB limit.')
  await writeNew(path.join(prepared, 'journal.json'), bytes, 0o400)
  await syncDirectory(prepared)
  return { records, journal, revision, commitNode }
}
// Captures each current public file into the stage and installs its prepared copy, re-checking the
// folder, the journal and each file's identity around every move.
/**
 * @param {PublicationContext} c
 * @param {string} stage
 * @param {JournalEntry[]} records
 * @param {KnownSnapshots} known
 * @param {() => Promise<unknown>} exactJournal
 */
async function installPublication(c, stage, records, known, exactJournal) {
  for (const [i, entry] of records.entries()) {
    await checkSnapshot(c)
    await assertContext(c, entry.name)
    await exactJournal()
    // Identity checks around the moves: the captured original is re-read once captured, and the
    // published batch is re-read just before the commit marker.
    const target = path.join(c.physical, entry.name),
      current = await stat(target)
    if (entry.before ? !sameIdentity(current, entry.before) : current) throw changed(`public revision of ${entry.name}`)
    if (entry.before) {
      const capture = path.join(stage, `captured-${i}`)
      await move(target, capture)
      const actual = await readRecord(capture, undefined, false, { expectedDigest: entry.before.digest })
      if (!actual || !owned(actual, entry.before)) {
        await returnCaptured(c, stage, i, capture, target, actual)
        throw changed(`atomic capture of ${entry.name}`)
      }
      await remember(known, capture, actual)
    }
    await checkSnapshot(c)
    await move(path.join(stage, `install-${i}`), target)
    if (!sameIdentity(await stat(target), entry.after)) throw changed(`installed revision of ${entry.name}`)
  }
}
// Confirms the published batch is this publication's, then writes, verifies and moves the commit
// marker that makes it final.
/**
 * @param {PublicationContext} c
 * @param {string} stage
 * @param {Journal} journal
 * @param {string} revision
 * @param {FileNode} commitNode
 * @param {() => Promise<unknown>} exactJournal
 */
async function commitPublication(c, stage, journal, revision, commitNode, exactJournal) {
  await exactJournal()
  if ((await inspect(c, journal, true)).some(({ next }) => !next)) throw changed('published batch ownership')
  await checkSnapshot(c)
  const markerBytes = Buffer.from(JSON.stringify({ version: 1, journal: revision })),
    markerDigest = crypto.createHash('sha256').update(markerBytes).digest('hex')
  await writeCommitPart(stage, markerBytes, commitNode)
  await checkSnapshot(c)
  await exactJournal()
  const marker = await readRecord(path.join(stage, 'commit.part.json'), MAX_JOURNAL)
  if (
    !marker ||
    marker.digest !== markerDigest ||
    marker.size !== String(markerBytes.length) ||
    !sameNode(marker.node, commitNode) ||
    marker.mode & 0o222
  )
    throw changed('exact publication commit preparation')
  await move(path.join(stage, 'commit.part.json'), path.join(stage, 'commit.json'), commitNode)
  await exactJournal()
}
// After a failed publication: decide whether the stage was exposed, recover it, and report where
// the evidence stays and whether the batch had committed.
/**
 * @param {PublicationContext} c
 * @param {PublicationError} error
 * @param {string} prepared
 * @param {string} stage
 * @param {boolean} exposed
 * @param {boolean} committed
 * @param {PublishedBatch} [result]
 */
async function failedPublication(c, error, prepared, stage, exposed, committed, result) {
  if (!exposed && !(await stat(prepared)) && (await stat(stage))) exposed = true
  if (exposed && (await stat(stage))) {
    try {
      const state = await journalOf(c, stage)
      committed = state.committed
      const recovery = await recoverStage(c, stage)
      error.recoveryStage = recovery.historyPath
      if (!state.committed) error.publicationRestored = true
    } catch (/** @type {any} */ recovery) {
      error.message += ` ${recovery.message}`
      error.recoveryStage = recovery.recoveryStage || stage
      error.recoveryRequired = true
      if (recovery.publicationCommitted) committed = true
    }
  }
  return failureAt(exposed ? stage : prepared, error, committed, result)
}
module.exports = {
  publishFiles,
  recoverFiles,
  hasInterruptedSave,
  assertFilesSettled,
  fingerprintFile: readRecord,
  /**
   * @param {RecordLike | null | undefined} actual
   * @param {RecordLike | null | undefined} expected
   */
  matchesFileRevision: (actual, expected) => validRecord(expected) && owned(actual, expected),
}
