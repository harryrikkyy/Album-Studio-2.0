// Revision-checked project saves. A flushed immutable journal precedes every public-name
// mutation; old snapshots and captured customer files are retained in permanent history.
'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const exclusive = require('./exclusive_rename')
const { historyUsage, pruneHistories } = require('./history_retention')
/** @typedef {import('../../contracts/runtime').RecoverableError} RecoverableError */
/** @typedef {RecoverableError & { revision?: string | null }} SaveError */
/** @typedef {import('./verified_file').FileNode} FileNode */
/** @typedef {{ dev: string | bigint, ino: string | bigint }} NodeIdentity */
/** @typedef {{ digest: string, size: number }} Description */
/** @typedef {NonNullable<Awaited<ReturnType<typeof record>>>} ProjectRecord */
/** @typedef {{ digest?: string, size?: number, node?: FileNode, foreign?: boolean }} PublicState */
/** @typedef {Awaited<ReturnType<typeof contextOf>>} ProjectContext */
/**
 * @typedef {{
 *   version: number,
 *   file: string,
 *   folder: string,
 *   name: string,
 *   old: Description,
 *   next: Description,
 *   backup: Description | null,
 *   installProject: FileNode,
 *   installBackup: FileNode,
 * }} ProjectJournal
 */
const MAX_PROJECT_BYTES = 64 * 1024 * 1024
const MAX_JOURNAL_BYTES = 65536
const SAVE = /^save-[a-f0-9-]{36}$/
/** @param {string | Buffer} bytes */
const revisionOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
/**
 * @param {NodeIdentity | null | undefined} a
 * @param {NodeIdentity | null | undefined} b
 */
const sameNode = (a, b) => a && b && String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino)
/**
 * @param {fs.BigIntStats} a
 * @param {fs.BigIntStats | null} b
 */
const sameRead = (a, b) =>
  sameNode(a, b) &&
  /** @type {const} */ (['size', 'mtimeNs', 'ctimeNs']).every((k) => a[k] === /** @type {fs.BigIntStats} */ (b)[k])
/** @param {fs.BigIntStats} st */
const nodeOf = (st) => ({ dev: String(st.dev), ino: String(st.ino) })
/** @param {string} file */
const stat = (file) =>
  fs.promises.lstat(file, { bigint: true }).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
const changed = () =>
  new Error(
    'The project or its backup changed during saving. ' +
      'The current revision and recovery copies have been preserved; review them before retrying.',
  )

/** @param {string} file */
async function record(file, maximum = MAX_PROJECT_BYTES) {
  const before = await stat(file)
  if (!before) return null
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size > BigInt(maximum))
    throw new Error(
      `Project recovery file ${file} must be a regular, independent file no larger than ${maximum} bytes. ` +
        'Preserve the existing entry before retrying.',
    )
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = await handle.stat({ bigint: true })
    if (!sameRead(before, opened)) throw changed()
    const bytes = Buffer.alloc(Number(opened.size) + 1)
    let length = 0
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, length)
      if (!read.bytesRead) break
      length += read.bytesRead
    }
    const after = await handle.stat({ bigint: true }),
      named = await stat(file)
    if (!sameRead(opened, after) || !sameRead(after, named) || BigInt(length) !== opened.size) throw changed()
    return {
      bytes: bytes.subarray(0, length),
      digest: revisionOf(bytes.subarray(0, length)),
      size: length,
      node: nodeOf(after),
      mode: Number(after.mode) & 0o777,
      info: after,
    }
  } finally {
    await handle.close()
  }
}
/**
 * Retained snapshots this save has already read, by name, with the identity each was read at.
 * @typedef {Map<string, ProjectRecord>} KnownSnapshots
 */
/**
 * A retained snapshot, read again only when its identity has changed since this save last read it:
 * a write changes its size, modification or change time. Each journal check then costs one stat
 * per snapshot, not a pass over its bytes; recovery in a later run starts with nothing known. With
 * one-second timestamps (HFS+), a same-size rewrite within the second it was read goes unseen until
 * recovery, or history removal, which reads every byte again; renders accept the same limit.
 * @param {KnownSnapshots | undefined} known
 * @param {string} file
 */
async function snapshotRecord(known, file) {
  const seen = known && known.get(path.basename(file))
  if (seen && sameRead(seen.info, await stat(file))) return seen
  const read = await record(file)
  if (read && known) known.set(path.basename(file), read)
  return read
}
/**
 * @param {PublicState | null | undefined} actual
 * @param {Description | null | undefined} expected
 */
const matches = (actual, expected) =>
  !!actual && !!expected && actual.digest === expected.digest && actual.size === expected.size
/**
 * @param {PublicState | null | undefined} actual
 * @param {Description | null | undefined} expected
 * @param {NodeIdentity | null | undefined} node
 */
const publicOwned = (actual, expected, node) =>
  matches(actual, expected) && sameNode(/** @type {PublicState} */ (actual).node, node)
/** @param {Description} r */
const description = (r) => ({ digest: r.digest, size: r.size })

/** @param {string} folder */
async function syncDirectory(folder) {
  const handle = await fs.promises.open(folder, 'r')
  try {
    await handle.sync()
  } catch (error) {
    if (
      !['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EISDIR'].includes(
        /** @type {{ code: string }} */ (error).code,
      )
    )
      throw error
  } finally {
    await handle.close()
  }
}
/** @param {string} folder */
async function realDirectory(folder, create = false) {
  if (create)
    await fs.promises.mkdir(folder, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
  const info = await stat(folder)
  if (!info || !info.isDirectory() || info.isSymbolicLink() || (await fs.promises.realpath(folder)) !== folder)
    throw new Error(
      `Project recovery directory ${folder} changed or is not a real directory. Preserve it for inspection.`,
    )
  return info
}
/** @param {string} file */
async function contextOf(file) {
  const folder = await fs.promises.realpath(path.dirname(path.resolve(file)))
  const target = path.join(folder, path.basename(file))
  const base = `.album-studio-project-state-${revisionOf(path.basename(target)).slice(0, 24)}`
  return { file: target, folder, metadata: path.join(folder, base) }
}
/**
 * @param {string} file
 * @param {string | Buffer} bytes
 */
async function writeNew(file, bytes, mode = 0o600) {
  const handle = await fs.promises.open(
    file,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0),
    mode,
  )
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
}
/**
 * @param {string} source
 * @param {string} target
 * @param {Description | null} expected
 * @param {KnownSnapshots} [known]
 */
async function copyNew(source, target, expected, known) {
  if (!matches(await record(source), expected)) throw changed()
  await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
  const copied = await record(target),
    after = await record(source)
  if (!copied || !matches(copied, expected) || !matches(after, expected)) throw changed()
  // The source just read is a retained snapshot; later journal checks reuse this read.
  if (after && known) known.set(path.basename(source), after)
  const handle = await fs.promises.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    if (!sameNode(nodeOf(await handle.stat({ bigint: true })), copied.node)) throw changed()
    await handle.sync()
  } finally {
    await handle.close()
  }
  return copied
}
/**
 * @param {string} from
 * @param {string} to
 */
async function move(from, to) {
  const before = await stat(from)
  if (!before) throw new Error(`The project recovery source ${from} is missing.`)
  try {
    await exclusive.renameExclusive(from, to)
  } catch (error) {
    // A timed-out child can have completed its syscall. Accept only the exact moved node.
    if ((await stat(from)) || !sameNode(before, await stat(to))) throw error
  }
  if (!sameNode(before, await stat(to))) throw changed()
  await syncDirectory(path.dirname(from))
  if (path.dirname(from) !== path.dirname(to)) await syncDirectory(path.dirname(to))
}
/**
 * @param {string} stage
 * @param {RecoverableError} error
 */
function recoveryError(stage, error) {
  const retained = error.recoveryStage || stage
  /** @type {RecoverableError} */
  const failure = new Error(
    `${error.message} Project recovery evidence is retained at ${retained}. ` +
      'Keep that folder and the current project/backup before retrying.',
    { cause: error },
  )
  failure.recoveryStage = retained
  if (error.projectCommitted) failure.projectCommitted = true
  if (error.code) failure.code = error.code
  return failure
}
/** @param {any} r */
const validDescription = (r) =>
  r && /^[a-f0-9]{64}$/.test(r.digest) && Number.isSafeInteger(r.size) && r.size >= 0 && r.size <= MAX_PROJECT_BYTES
/** @param {any} n */
const validNode = (n) => n && /^\d+$/.test(n.dev) && /^\d+$/.test(n.ino)
const PROJECT_STAGE_NAMES = new Set([
  'journal.json',
  'old-project.json',
  'next-project.json',
  'old-backup',
  'install-project.json',
  'install-backup',
  'captured-project',
  'captured-backup',
  'discard-project',
  'discard-backup',
  'commit.json',
  'commit.part.json',
])
/**
 * A journal this transaction wrote for this project: version 1, its own stage name, valid
 * snapshot descriptions and installed file nodes.
 * @param {any} journal
 * @param {ProjectContext} context
 * @param {string} stage
 */
function validProjectJournal(journal, context, stage) {
  return (
    !!journal &&
    journal.version === 1 &&
    journal.file === context.file &&
    journal.folder === context.folder &&
    journal.name === path.basename(stage) &&
    SAVE.test(journal.name) &&
    validDescription(journal.old) &&
    validDescription(journal.next) &&
    (journal.backup === null || validDescription(journal.backup)) &&
    validNode(journal.installProject) &&
    validNode(journal.installBackup)
  )
}
/**
 * Every stage entry is a known snapshot, journal or marker name (or a restore copy) and an
 * independent regular file.
 * @param {string} stage
 */
async function checkProjectStage(stage) {
  for (const name of await fs.promises.readdir(stage)) {
    if (!PROJECT_STAGE_NAMES.has(name) && !/^restore-(project|backup)-[a-f0-9-]{36}$/.test(name))
      throw new Error(`Unexpected project recovery entry ${path.join(stage, name)}; it was preserved.`)
    const info = await stat(path.join(stage, name))
    if (!info || !info.isFile() || info.isSymbolicLink() || info.nlink !== 1n)
      throw new Error(`Non-regular project recovery entry ${path.join(stage, name)}; it was preserved.`)
  }
}
/**
 * The retained old, next and backup snapshots still match the journal.
 * @param {string} stage
 * @param {ProjectJournal} journal
 * @param {KnownSnapshots} [known]
 */
async function checkProjectSnapshots(stage, journal, known) {
  for (const [name, expected] of /** @type {[string, Description][]} */ ([
    ['old-project.json', journal.old],
    ['next-project.json', journal.next],
    ...(journal.backup ? [['old-backup', journal.backup]] : []),
  ])) {
    if (!matches(await snapshotRecord(known, path.join(stage, name)), expected))
      throw new Error(`The retained project snapshot ${path.join(stage, name)} changed; it was preserved.`)
  }
}
/**
 * Whether the stage holds a commit marker for exactly this journal revision.
 * @param {string} stage
 * @param {string} digest
 */
async function projectCommitted(stage, digest) {
  const committed = await record(path.join(stage, 'commit.json'), MAX_JOURNAL_BYTES)
  if (!committed) return false
  let value
  try {
    value = JSON.parse(String(committed.bytes))
  } catch (_) {
    throw new Error('The project commit marker is invalid.')
  }
  if (!value || value.version !== 1 || value.journal !== digest)
    throw new Error('The project commit marker does not match its journal.')
  return true
}
/**
 * @param {ProjectContext} context
 * @param {string} stage
 * @param {KnownSnapshots} [known]
 */
async function journalOf(context, stage, known) {
  await realDirectory(stage)
  return journalAt(context, stage, path.basename(stage), known)
}
/**
 * The journal of the stage or history at `stage`, which was published as `name`.
 * @param {ProjectContext} context
 * @param {string} stage
 * @param {string} name
 * @param {KnownSnapshots} [known]
 */
async function journalAt(context, stage, name, known) {
  const raw = await record(path.join(stage, 'journal.json'), MAX_JOURNAL_BYTES)
  if (!raw) throw new Error('The project recovery journal is missing.')
  let journal
  try {
    journal = JSON.parse(String(raw.bytes))
  } catch (_) {
    throw new Error('The project recovery journal is invalid JSON.')
  }
  if (!validProjectJournal(journal, context, path.join(path.dirname(stage), name)))
    throw new Error('Invalid project recovery identity or snapshot bounds; no public files were changed.')
  await checkProjectStage(stage)
  await checkProjectSnapshots(stage, journal, known)
  return { journal, digest: raw.digest, committed: await projectCommitted(stage, raw.digest) }
}
/**
 * @param {ProjectContext} context
 * @param {string} stage
 * @param {KnownSnapshots} [known]
 */
async function retire(context, stage, known) {
  await journalOf(context, stage, known)
  const history = path.join(context.metadata, 'history')
  await realDirectory(history, true)
  const target = path.join(history, path.basename(stage))
  const before = await stat(stage)
  try {
    await move(stage, target)
  } catch (error) {
    if (!(await stat(stage)) && sameNode(before, await stat(target)))
      throw recoveryError(target, /** @type {RecoverableError} */ (error))
    throw error
  }
  try {
    await journalOf(context, target, known)
  } catch (error) {
    throw recoveryError(target, /** @type {RecoverableError} */ (error))
  }
  return target
}
/** @param {string} file */
async function optionalPublic(file) {
  const info = await stat(file)
  if (!info) return null
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) return { foreign: true }
  return record(file)
}
/**
 * @param {ProjectContext} context
 * @param {string} stage
 * @param {ProjectJournal} journal
 * @param {'project' | 'backup'} which
 * @param {() => unknown} assertOwned
 */
async function restoreOne(context, stage, journal, which, assertOwned) {
  const project = which === 'project',
    file = context.file + (project ? '' : '.bak')
  const expected = project ? journal.next : journal.old,
    install = project ? journal.installProject : journal.installBackup
  const capturedPath = path.join(stage, `captured-${which}`),
    baseline = path.join(stage, project ? 'old-project.json' : 'old-backup')
  let current = await optionalPublic(file)
  if (current && publicOwned(current, expected, install)) {
    await assertOwned()
    const discard = path.join(stage, `discard-${which}`)
    if (await stat(discard)) throw new Error(`An existing discard copy ${discard} prevents automatic rollback.`)
    await move(file, discard)
    const captured = await record(discard)
    if (!matches(captured, expected)) {
      // A customer edited at the capture boundary. Return those exact bytes exclusively.
      if (!(await stat(file))) {
        const restore = path.join(stage, `restore-${which}-${crypto.randomUUID()}`)
        await copyNew(discard, restore, captured)
        await move(restore, file)
      }
      throw changed()
    }
    current = null
  }
  // A current foreign/manual entry is authoritative. Never overwrite it while rolling back.
  if (current) return { preservedExternal: !matches(current, project ? journal.old : journal.backup) }
  const captured = await record(capturedPath)
  const source = captured ? capturedPath : baseline,
    expectedOld = captured || (project ? journal.old : journal.backup)
  if (!expectedOld) return { preservedExternal: false }
  const restored = path.join(stage, `restore-${which}-${crypto.randomUUID()}`)
  await copyNew(source, restored, expectedOld)
  await assertOwned()
  try {
    await move(restored, file)
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY'].includes(/** @type {{ code: string }} */ (error).code)) throw error
    return { preservedExternal: true }
  }
  return { preservedExternal: false }
}
/**
 * @param {ProjectContext} context
 * @param {string} stage
 * @param {() => unknown} assertOwned
 */
async function recoverStage(context, stage, assertOwned) {
  let committed = false
  try {
    const state = await journalOf(context, stage),
      { journal } = state
    committed = state.committed
    await assertOwned()
    if (!state.committed) {
      await restoreOne(context, stage, journal, 'project', assertOwned)
      await restoreOne(context, stage, journal, 'backup', assertOwned)
    }
    // Committed public files can have been edited later. Retirement never rewrites them.
    await journalOf(context, stage)
    return await retire(context, stage)
  } catch (error) {
    if (committed) /** @type {RecoverableError} */ (error).projectCommitted = true
    throw recoveryError(stage, /** @type {RecoverableError} */ (error))
  }
}
/** @param {string} file @param {{ assertOwned?: () => unknown }} [options] */
async function recoverProject(file, { assertOwned } = {}) {
  if (typeof assertOwned !== 'function') throw new Error('Project recovery requires an owned album lease.')
  const context = await contextOf(file),
    found = await stat(context.metadata)
  if (!found) return { recovered: [] }
  await realDirectory(context.metadata)
  const recovered = []
  for (const name of (await fs.promises.readdir(context.metadata)).filter((n) => SAVE.test(n)).sort()) {
    recovered.push(await recoverStage(context, path.join(context.metadata, name), assertOwned))
  }
  return { recovered }
}

/**
 * @param {string} file
 * @param {unknown} data
 * @param {string | null | undefined} expectedRevision
 * @param {{ assertOwned?: () => unknown }} [options]
 */
async function saveProject(file, data, expectedRevision, options = {}) {
  const { assertOwned } = options
  if (typeof assertOwned !== 'function' || !/^[a-f0-9]{64}$/.test(expectedRevision || ''))
    throw new Error('A project save requires its exact read revision and an owned album lease.')
  await recoverProject(file, { assertOwned })
  const context = await contextOf(file),
    previous = await record(context.file)
  if (!previous || previous.digest !== expectedRevision) throw changed()
  const backup = await record(`${context.file}.bak`)
  const text = JSON.stringify(data, null, 2)
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_PROJECT_BYTES)
    throw new Error('The project JSON exceeds the supported 64 MiB save budget.')
  await assertOwned()
  await realDirectory(context.metadata, true)
  const prepared = await fs.promises.mkdtemp(path.join(context.metadata, '.prepare-'))
  const name = `save-${crypto.randomUUID()}`,
    stage = path.join(context.metadata, name)
  let published = false,
    committed = false,
    committedRevision = null
  /** @type {KnownSnapshots} */
  const known = new Map()
  try {
    const { next, installedProject, installedBackup } = await prepareProjectSave(
      context,
      prepared,
      name,
      previous,
      backup,
      text,
      known,
    )
    await move(prepared, stage)
    published = true
    const state = await journalOf(context, stage, known)
    await assertOwned()
    await installProjectSave(context, stage, previous, backup, next, installedProject, installedBackup, assertOwned)
    await assertOwned()
    await writeNew(path.join(stage, 'commit.part.json'), JSON.stringify({ version: 1, journal: state.digest }))
    await move(path.join(stage, 'commit.part.json'), path.join(stage, 'commit.json'))
    committed = true
    committedRevision = next.digest
    const historyPath = await retire(context, stage, known)
    return { revision: next.digest, committed: true, historyPath }
  } catch (error) {
    throw await failedProjectSave(
      /** @type {SaveError} */ (error),
      context,
      prepared,
      stage,
      published,
      committed,
      committedRevision,
      assertOwned,
    )
  }
}
/**
 * Writes the old, next and backup snapshots and the copies to install, then the journal that
 * names them, in the private preparation folder.
 * @param {ProjectContext} context
 * @param {string} prepared
 * @param {string} name
 * @param {ProjectRecord} previous
 * @param {ProjectRecord | null} backup
 * @param {string} text
 * @param {KnownSnapshots} known
 */
async function prepareProjectSave(context, prepared, name, previous, backup, text, known) {
  await writeNew(path.join(prepared, 'old-project.json'), previous.bytes, previous.mode)
  await writeNew(path.join(prepared, 'next-project.json'), text, previous.mode)
  if (backup) await writeNew(path.join(prepared, 'old-backup'), backup.bytes, backup.mode)
  const next = await record(path.join(prepared, 'next-project.json'))
  if (!next) throw changed()
  const installedProject = await copyNew(
    path.join(prepared, 'next-project.json'),
    path.join(prepared, 'install-project.json'),
    next,
    known,
  )
  const installedBackup = await copyNew(
    path.join(prepared, 'old-project.json'),
    path.join(prepared, 'install-backup'),
    previous,
    known,
  )
  const journal = {
    version: 1,
    file: context.file,
    folder: context.folder,
    name,
    old: description(previous),
    next: description(next),
    backup: backup ? description(backup) : null,
    installProject: installedProject.node,
    installBackup: installedBackup.node,
  }
  await writeNew(path.join(prepared, 'journal.json'), JSON.stringify(journal))
  await syncDirectory(prepared)
  return { next, installedProject, installedBackup }
}
/**
 * Captures the public backup and project into the stage and installs the prepared copies,
 * checking each capture and the result, with the lease checked between the moves.
 * @param {ProjectContext} context
 * @param {string} stage
 * @param {ProjectRecord} previous
 * @param {ProjectRecord | null} backup
 * @param {ProjectRecord} next
 * @param {ProjectRecord} installedProject
 * @param {ProjectRecord} installedBackup
 * @param {() => unknown} assertOwned
 */
async function installProjectSave(
  context,
  stage,
  previous,
  backup,
  next,
  installedProject,
  installedBackup,
  assertOwned,
) {
  const existingBackup = await record(`${context.file}.bak`)
  if (backup ? !matches(existingBackup, backup) : existingBackup) throw changed()
  if (backup) {
    await move(`${context.file}.bak`, path.join(stage, 'captured-backup'))
    if (!matches(await record(path.join(stage, 'captured-backup')), backup)) throw changed()
  }
  await move(path.join(stage, 'install-backup'), `${context.file}.bak`)
  await assertOwned()
  await move(context.file, path.join(stage, 'captured-project'))
  if (!matches(await record(path.join(stage, 'captured-project')), previous)) throw changed()
  await assertOwned()
  await move(path.join(stage, 'install-project.json'), context.file)
  if (
    !publicOwned(await record(context.file), next, installedProject.node) ||
    !publicOwned(await record(`${context.file}.bak`), previous, installedBackup.node)
  )
    throw changed()
}
/**
 * After a failed save: recover a published stage (reporting where its evidence stays if that
 * fails too), point at unpublished snapshots, and say so when the save had already committed.
 * @param {SaveError} error
 * @param {ProjectContext} context
 * @param {string} prepared
 * @param {string} stage
 * @param {boolean} published
 * @param {boolean} committed
 * @param {string | null} committedRevision
 * @param {() => unknown} assertOwned
 */
async function failedProjectSave(
  error,
  context,
  prepared,
  stage,
  published,
  committed,
  committedRevision,
  assertOwned,
) {
  if (!published && !(await stat(prepared)) && (await stat(stage))) published = true
  if (published && (await stat(stage))) {
    try {
      const current = await journalOf(context, stage)
      if (current.committed) {
        committed = true
        committedRevision = current.journal.next.digest
      }
      await recoverStage(context, stage, assertOwned)
    } catch (recovery) {
      error.message += ` ${/** @type {RecoverableError} */ (recovery).message}`
      error.recoveryStage = /** @type {RecoverableError} */ (recovery).recoveryStage || stage
    }
  } else if (await stat(prepared)) error.message += ` Unpublished recovery snapshots remain at ${prepared}.`
  if (committed) {
    error.projectCommitted = true
    error.revision = committedRevision
    error.message = `The project was saved, but recovery evidence needs review. ${error.message}`
  }
  return error
}

/**
 * Sizes of this project's retained save history.
 * @param {string} file the project file
 */
async function projectHistoryUsage(file) {
  const context = await contextOf(file)
  return historyUsage(path.join(context.metadata, 'history'))
}
/**
 * Removes all but the newest `keep` committed saves from this project's history. Rolled-back,
 * unknown and modified ones stay. The caller holds the project's lease; `assertOwned` checks it.
 * @param {string} file the project file
 * @param {{ keep?: number, assertOwned?: () => unknown }} [options]
 */
async function pruneProjectHistory(file, { keep = 3, assertOwned } = {}) {
  if (typeof assertOwned !== 'function') throw new Error('Removing project history requires an owned album lease.')
  const context = await contextOf(file)
  await assertOwned()
  return pruneHistories(
    path.join(context.metadata, 'history'),
    async (dir, name) => {
      const state = await journalAt(context, dir, name)
      const marker = await stat(path.join(dir, state.committed ? 'commit.json' : 'journal.json'))
      return { committed: state.committed, time: Number(marker?.mtimeNs ?? 0n) }
    },
    { keep, check: assertOwned },
  )
}
/**
 * Permit a missing project name only when a complete, bounded pending journal retains it.
 * @param {string | { file?: unknown } | null | undefined} input
 */
async function recoveryLocation(input) {
  const supplied = typeof input === 'string' ? input : input && input.file
  if (typeof supplied !== 'string' || !supplied) return null
  let candidate = path.resolve(supplied),
    info = await stat(candidate)
  for (let i = 0; info && info.isSymbolicLink() && i < 16; i++) {
    candidate = path.resolve(path.dirname(candidate), await fs.promises.readlink(candidate))
    info = await stat(candidate)
  }
  if (info && info.isDirectory()) candidate = path.join(await fs.promises.realpath(candidate), 'project.json')
  if (await stat(candidate)) return null
  const context = await contextOf(candidate)
  if (!(await stat(context.metadata))) return null
  await realDirectory(context.metadata)
  for (const name of (await fs.promises.readdir(context.metadata)).filter((n) => SAVE.test(n))) {
    const stage = path.join(context.metadata, name),
      state = await journalOf(context, stage)
    if (state.committed)
      throw recoveryError(
        stage,
        new Error('A committed project is missing; restore it through an explicit recovery review.'),
      )
    if (await record(path.join(stage, 'captured-project'))) return { file: context.file, folder: context.folder }
  }
  return null
}

/** @param {string} file */
async function readProjectSnapshot(file) {
  const current = await record(file)
  if (!current)
    throw Object.assign(
      new Error(`The project ${file} is missing; recover its journal before reading it.`),
      /** @satisfies {Partial<RecoverableError>} */ ({
        code: 'ENOENT',
      }),
    )
  return { data: JSON.parse(String(current.bytes)), revision: current.digest }
}

module.exports = {
  saveProject,
  recoverProject,
  recoveryLocation,
  readProjectSnapshot,
  revisionOf,
  projectHistoryUsage,
  pruneProjectHistory,
  MAX_PROJECT_BYTES,
}
