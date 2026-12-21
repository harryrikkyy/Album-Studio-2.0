// Durable publication for the JPEG/PDF set and its ownership cache. Readers must call
// recoverDeliveries before trusting delivery files: individual names cannot switch atomically.
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { isDeepStrictEqual } = require('util')
const exclusiveRename = require('./exclusive_rename')
const { historyUsage, pruneHistories } = require('./history_retention')
/** @typedef {import('../../contracts/runtime').RecoverableError} RecoverableError */
/** @typedef {NonNullable<Awaited<ReturnType<typeof fingerprint>>>} Fingerprint */
/** @typedef {Awaited<ReturnType<typeof contextOf>>} DeliveryContext */
/** @typedef {{ source: string, target: string }} DeliveryFile */
/** @typedef {{ target: string, stamp: string, digest: string }} DeliveryRecord */
/**
 * @typedef {{
 *   source: string,
 *   target: string,
 *   before: Fingerprint | null,
 *   after: Fingerprint,
 *   backup: string,
 *   discard: string,
 * }} DeliveryEntry
 */
/**
 * @typedef {{
 *   version: number,
 *   root: string,
 *   metadata: string,
 *   stage: string,
 *   albumFile: string,
 *   phase: string,
 *   entries: DeliveryEntry[],
 * }} DeliveryJournal
 */
/** A delivered file as the export cache records it; the stamp and digest are filled in at publication. */
/** @typedef {{ path: string, stamp?: string, digest?: string }} OwnedArtifact */
/**
 * The export ownership cache: each spread's JPEGs, the PDF and every file this album owns.
 * @typedef {{
 *   version?: number,
 *   albumFile?: string,
 *   spreads?: Record<string, { high?: OwnedArtifact, low?: OwnedArtifact }>,
 *   pdf?: OwnedArtifact | null,
 *   ownedFiles?: Record<string, string | { stamp: string, digest?: string }>,
 *   ownedDigests?: Record<string, string>,
 * }} ExportCache
 */
/** @typedef {typeof globalThis & { [localKey]?: Map<string, string> }} LockHost */

const STAGE = /^delivery-[A-Za-z0-9-]{6,80}$/
const HISTORY = 'delivery-history'
const JOURNAL = 'journal.json'
const LOCK = '.delivery.lock'
const RECLAIM = '.delivery.recovery.lock'
const localKey = Symbol.for('album-studio.delivery-locks')
// Left as written: prettier would move the second cast from the assignment's target to the whole assignment.
// prettier-ignore
const localLocks =
  /** @type {LockHost} */ (globalThis)[localKey] ||
  (/** @type {LockHost} */ (globalThis)[localKey] = new Map())
const unsupportedLinks = new Set(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV', 'EMLINK'])

/**
 * @param {string} folder
 */
async function syncDirectory(folder) {
  let handle
  try {
    handle = await fs.promises.open(folder, 'r')
    await handle.sync()
  } catch (error) {
    // These filesystems offer no directory fsync. File contents are still flushed; this
    // best-effort fallback is not a claim of hardware power-loss durability on those drives.
    if (
      !['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EISDIR'].includes(
        /** @type {{ code: string }} */ (error).code,
      )
    )
      throw error
  } finally {
    if (handle) await handle.close()
  }
}

/**
 * @param {fs.BigIntStats} a
 * @param {fs.BigIntStats} b
 */
function sameIdentity(a, b) {
  return /** @type {const} */ (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']).every((key) => a[key] === b[key])
}

/**
 * Hash through a no-follow handle and reject files changing while they are read. Returns the
 * fingerprint and the identity it was verified against, or null when the file is missing.
 * @param {string} file
 * @param {{ digest: string, size: string, mode: number, atimeMs: number, mtimeMs: number }} [copyMetadata]
 */
async function inspect(file, flush = false, copyMetadata) {
  let handle
  try {
    const before = await fs.promises.lstat(file, { bigint: true })
    if (!before.isFile()) throw new Error(`Delivery file ${file} is not a regular file; symlinks are not supported.`)
    handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    const opened = await handle.stat({ bigint: true })
    if (!sameIdentity(before, opened)) throw new Error(`Delivery file ${file} changed while it was opened.`)
    const hash = crypto.createHash('sha256'),
      buffer = Buffer.alloc(1024 * 1024)
    let position = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (!bytesRead) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
    if (flush) await handle.sync()
    let after = await handle.stat({ bigint: true })
    const named = await fs.promises.lstat(file, { bigint: true }),
      digest = hash.digest('hex')
    if (!sameIdentity(opened, after) || !sameIdentity(after, named))
      throw new Error(`Delivery file ${file} changed while its content was checked.`)
    if (copyMetadata) {
      if (digest !== copyMetadata.digest || String(after.size) !== copyMetadata.size)
        throw new Error(`Delivery file ${file} changed during copying; both copies were preserved.`)
      // Mutate the verified open file, never follow a newly substituted public path.
      await handle.chmod(copyMetadata.mode)
      // utimes takes float seconds, which resolve to about 240 ns today: a source just past a half
      // millisecond can come back just under it and round to another stamp. The stamp's own
      // millisecond keeps the copy's stamp equal to its source's.
      await handle.utimes(copyMetadata.atimeMs / 1000, Math.round(copyMetadata.mtimeMs) / 1000)
      await handle.sync()
      after = await handle.stat({ bigint: true })
      if (!sameIdentity(after, await fs.promises.lstat(file, { bigint: true })))
        throw new Error(`Delivery file ${file} changed while its metadata was restored; both copies were preserved.`)
    }
    const print = {
      digest,
      size: String(after.size),
      stamp: `${after.size}:${Math.round(Number(after.mtimeNs) / 1e6)}`,
      mode: Number(after.mode) & 0o777,
      mtimeMs: Number(after.mtimeNs) / 1e6,
      atimeMs: Number(after.atimeNs) / 1e6,
    }
    return { print, info: after }
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null
    throw error
  } finally {
    if (handle) await handle.close()
  }
}

/**
 * @param {string} file
 * @param {boolean} [flush]
 * @param {{ digest: string, size: string, mode: number, atimeMs: number, mtimeMs: number }} [copyMetadata]
 */
async function fingerprint(file, flush = false, copyMetadata) {
  return (await inspect(file, flush, copyMetadata))?.print ?? null
}

/**
 * Staged files one publication has already hashed, by name, with the identity each was hashed at.
 * @typedef {Map<string, { print: Fingerprint, info: fs.BigIntStats }>} KnownFiles
 */

/**
 * A staged file's fingerprint, read again only when its identity has changed since this publication
 * last hashed it: a write changes its size, modification or change time. The journal checks
 * between publication steps cost one stat each, not a pass over every staged byte. Recovery in a
 * later run starts with nothing known and reads everything. With one-second timestamps (HFS+), a
 * same-size rewrite within the second it was hashed goes unseen until recovery, or history removal,
 * which reads every byte again; renders accept the same limit.
 * @param {KnownFiles | undefined} known
 * @param {string} file
 * @param {boolean} [flush]
 */
async function stagedFingerprint(known, file, flush = false) {
  const seen = known && known.get(path.basename(file))
  if (seen) {
    const now = await fs.promises.lstat(file, { bigint: true }).catch((/** @type {NodeJS.ErrnoException} */ error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (now && now.isFile() && sameIdentity(seen.info, now)) return seen.print
  }
  const read = await inspect(file, flush)
  if (read && known) known.set(path.basename(file), read)
  return read ? read.print : null
}

/**
 * @param {Fingerprint | null | undefined} a
 * @param {Fingerprint | null | undefined} b
 */
function matchesContent(a, b) {
  return !!a && !!b && a.digest === b.digest && a.size === b.size
}
/**
 * @param {Fingerprint | null | undefined} a
 * @param {Fingerprint | null | undefined} b
 */
function matches(a, b) {
  return matchesContent(a, b) && /** @type {Fingerprint} */ (a).stamp === /** @type {Fingerprint} */ (b).stamp
}
/**
 * @param {any} value
 */
function validFingerprint(value) {
  return (
    value &&
    /^[a-f0-9]{64}$/.test(value.digest) &&
    /^\d+$/.test(value.size) &&
    /^\d+:\d+$/.test(value.stamp) &&
    Number.isInteger(value.mode) &&
    value.mode >= 0 &&
    value.mode <= 0o777 &&
    Number.isFinite(value.mtimeMs) &&
    Number.isFinite(value.atimeMs)
  )
}

/**
 * @param {string} folder
 */
async function realDirectory(folder, create = false) {
  if (create)
    await fs.promises.mkdir(folder, { recursive: false }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
  const st = await fs.promises.lstat(folder)
  if (!st.isDirectory() || st.isSymbolicLink() || (await fs.promises.realpath(folder)) !== folder)
    throw new Error(
      `Delivery directory ${folder} is a symlink or has changed. Preserve the recovery files before retrying.`,
    )
}

/**
 * @param {Record<string, string> | undefined} paths
 */
async function contextOf(paths) {
  if (
    !paths ||
    !['sheets', 'high', 'low', 'pdf', 'cache'].every(
      (key) => typeof paths[key] === 'string' && path.isAbsolute(paths[key]),
    )
  )
    throw new Error('Delivery paths must be absolute.')
  const rawRoot = path.dirname(path.resolve(paths.sheets)),
    root = await fs.promises.realpath(rawRoot)
  /**
   * @param {string} file
   */
  const translate = (file) => {
    const relative = path.relative(rawRoot, path.resolve(file))
    if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative))
      throw new Error('Delivery paths must stay inside their output parent.')
    return path.join(root, relative)
  }
  const canonical = Object.fromEntries(
    Object.entries(paths)
      .filter(([key]) => ['sheets', 'high', 'low', 'pdf', 'cache'].includes(key))
      .map(([key, value]) => [key, translate(value)]),
  )
  if (
    canonical.high !== path.join(root, 'JPEG-High-Res') ||
    canonical.low !== path.join(root, 'JPEG-Low-Res') ||
    path.dirname(canonical.pdf) !== root ||
    !canonical.pdf.endsWith('.pdf') ||
    canonical.cache !== path.join(canonical.sheets, '.album-studio', 'export-cache.json')
  )
    throw new Error('Unexpected delivery folder or ownership cache layout.')
  await realDirectory(canonical.sheets)
  const metadata = path.dirname(canonical.cache)
  await realDirectory(metadata, true)
  await syncDirectory(canonical.sheets)
  return { paths: canonical, root, rawRoot, metadata, translate }
}

/**
 * @param {DeliveryContext} context
 * @param {string} file
 */
function allowedTarget(context, file, cache = false) {
  if (cache) return file === context.paths.cache
  return (
    file === context.paths.pdf ||
    ([context.paths.high, context.paths.low].includes(path.dirname(file)) &&
      /^Page_\d+\.jpg$/.test(path.basename(file)))
  )
}

/**
 * @param {DeliveryContext} context
 * @param {string} file
 */
async function checkTargetDirectory(context, file, create = false) {
  if (file === context.paths.cache) return realDirectory(context.metadata)
  const folder = path.dirname(file)
  if (folder !== context.root) {
    await realDirectory(folder, create)
    if (create) await syncDirectory(context.root)
  } else await realDirectory(context.root)
}

/**
 * @param {string} lockFile
 */
async function readOwner(lockFile) {
  let text
  try {
    text = await fs.promises.readFile(lockFile, 'utf8')
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null
    throw error
  }
  let owner
  try {
    owner = JSON.parse(text)
  } catch (_) {
    throw new Error(`Invalid delivery lock ${lockFile}; preserve it for inspection.`)
  }
  if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || !/^[a-f0-9]{32}$/.test(owner.token))
    throw new Error(`Invalid delivery lock ${lockFile}; preserve it for inspection.`)
  let alive = true
  if (owner.pid === process.pid && localLocks.get(path.dirname(lockFile)) !== owner.token) alive = false
  else
    try {
      process.kill(owner.pid, 0)
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ESRCH') alive = false
    }
  return { ...owner, text, alive }
}

/**
 * @param {DeliveryContext} context
 * @template T
 * @param {() => Promise<T>} work
 */
async function locked(context, work) {
  if (localLocks.has(context.metadata))
    throw new Error('Delivery publication or recovery is already in progress for this album.')
  const token = crypto.randomBytes(16).toString('hex'),
    lockFile = path.join(context.metadata, LOCK),
    reclaimFile = path.join(context.metadata, RECLAIM)
  localLocks.set(context.metadata, token)
  let held = false,
    result,
    /** @type {RecoverableError | undefined} */
    failure
  const createLock = async () => {
    const handle = await fs.promises.open(lockFile, 'wx', 0o600)
    held = true
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, token }))
      await handle.sync()
    } finally {
      await handle.close()
    }
    await syncDirectory(context.metadata)
  }
  const reclaim = async () => {
    let guard
    try {
      guard = await fs.promises.open(reclaimFile, 'wx', 0o600)
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error
      /** @type {RecoverableError} */
      const failure = new Error(
        'Delivery lock recovery is already in progress, or was interrupted. ' +
          `Preserve and inspect ${reclaimFile} before retrying.`,
      )
      failure.recoveryLock = reclaimFile
      throw failure
    }
    /** @type {RecoverableError | undefined} */
    let failure
    try {
      await guard.writeFile(JSON.stringify({ pid: process.pid, token }))
      await guard.sync()
      // Serialise stale removers and re-read the owner after claiming the guard. A normal
      // contender that acquires a vacant name can win safely; it will never be unlinked.
      const owner = await readOwner(lockFile)
      if (owner && owner.alive)
        throw new Error('Delivery publication or recovery is already in progress for this album.')
      if (owner) await fs.promises.unlink(lockFile)
      try {
        await createLock()
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST' && !held)
          throw new Error('Delivery publication or recovery is already in progress for this album.')
        throw error
      }
    } catch (error) {
      failure = /** @type {RecoverableError} */ (error)
    }
    try {
      await guard.close()
      const owner = await readOwner(reclaimFile)
      if (!owner || owner.token !== token) {
        /** @type {RecoverableError} */
        const error = new Error(`Delivery recovery guard ${reclaimFile} changed; it was preserved.`)
        error.recoveryLock = reclaimFile
        throw error
      }
      await fs.promises.unlink(reclaimFile).catch((error) => {
        error.recoveryLock = reclaimFile
        throw error
      })
      await syncDirectory(context.metadata)
    } catch (error) {
      if (failure) {
        failure.message += ` Delivery recovery guard cleanup failed: ${/** @type {Error} */ (error).message}`
        failure.recoveryLock = reclaimFile
      } else failure = /** @type {RecoverableError} */ (error)
    }
    if (failure) throw failure
  }
  try {
    for (let attempt = 0; attempt < 3 && !held; attempt++) {
      if (
        await fs.promises.lstat(reclaimFile).then(
          () => true,
          (error) => {
            if (error.code === 'ENOENT') return false
            throw error
          },
        )
      ) {
        /** @type {RecoverableError} */
        const error = new Error(
          'Delivery lock recovery is already in progress, or was interrupted. ' +
            `Preserve and inspect ${reclaimFile} before retrying.`,
        )
        error.recoveryLock = reclaimFile
        throw error
      }
      try {
        await createLock()
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST' || held) throw error
        const owner = await readOwner(lockFile)
        if (owner && owner.alive)
          throw new Error('Delivery publication or recovery is already in progress for this album.')
        if (owner) await reclaim()
      }
    }
    if (!held) throw new Error('Delivery lock changed during recovery; retry after the other process finishes.')
    result = await work()
  } catch (error) {
    failure = /** @type {RecoverableError} */ (error)
  }
  try {
    if (held) {
      const owner = await readOwner(lockFile)
      if (!owner || owner.token !== token) throw new Error('Delivery lock ownership changed during publication.')
      await fs.promises.unlink(lockFile)
      await syncDirectory(context.metadata)
    }
  } catch (error) {
    if (failure) failure.message += ` Delivery lock cleanup failed: ${/** @type {Error} */ (error).message}`
    else {
      failure = /** @type {RecoverableError} */ (
        new Error(`Delivery finished, but lock cleanup failed: ${/** @type {Error} */ (error).message}`, {
          cause: error,
        })
      )
      if (Array.isArray(result)) failure.deliveryCommitted = true
    }
    failure.recoveryLock = lockFile
  }
  localLocks.delete(context.metadata)
  if (failure) throw failure
  return result
}

/**
 * @param {string} stage
 * @param {DeliveryJournal} journal
 * @param {() => unknown} [isCancelled]
 * @param {() => unknown} [validateSnapshot]
 */
async function saveJournal(stage, journal, initial = false, isCancelled, validateSnapshot) {
  const file = path.join(stage, JOURNAL),
    temporary = path.join(stage, `${JOURNAL}.new`)
  if (!initial) await checkTemporaryJournal(temporary, journal)
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    (initial ? fs.constants.O_EXCL : fs.constants.O_TRUNC) |
    (fs.constants.O_NOFOLLOW || 0)
  const handle = await fs.promises.open(temporary, flags, 0o600)
  try {
    await handle.writeFile(JSON.stringify(journal) + '\n')
    await handle.sync()
  } finally {
    await handle.close()
  }
  // Before this atomic marker replacement the pending journal still authorises rollback.
  // A stop request during the record write/flush must be honoured at that last boundary.
  if (!initial && journal.phase === 'committed') {
    cancelled(isCancelled)
    if (validateSnapshot) await validateSnapshot()
    cancelled(isCancelled)
  }
  if (initial) {
    try {
      await fs.promises.link(temporary, file)
    } catch (error) {
      if (!unsupportedLinks.has(/** @type {{ code: string }} */ (error).code)) throw error
      await fs.promises.copyFile(temporary, file, fs.constants.COPYFILE_EXCL)
      const copied = await fs.promises.open(file, 'r')
      try {
        await copied.sync()
      } finally {
        await copied.close()
      }
    }
    await fs.promises.unlink(temporary)
  } else await fs.promises.rename(temporary, file)
  await syncDirectory(stage)
}

/**
 * @param {string} file
 */
async function readJournalFile(file) {
  const state = await fs.promises.lstat(file)
  if (!state.isFile() || state.isSymbolicLink())
    throw new Error(`Recovery journal ${file} is not a regular file; it was preserved.`)
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    try {
      return JSON.parse(await handle.readFile('utf8'))
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      throw new Error(`Invalid delivery recovery journal JSON at ${file}; it was preserved.`)
    }
  } finally {
    await handle.close()
  }
}

/**
 * @param {string} file
 * @param {DeliveryJournal} journal
 */
async function checkTemporaryJournal(file, journal) {
  let candidate
  try {
    candidate = await readJournalFile(file)
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return
    throw error
  }
  if (
    !candidate ||
    candidate.version !== journal.version ||
    candidate.root !== journal.root ||
    candidate.metadata !== journal.metadata ||
    candidate.stage !== journal.stage ||
    candidate.albumFile !== journal.albumFile ||
    !['pending', 'rollingBack', 'committed'].includes(candidate.phase) ||
    !isDeepStrictEqual(candidate.entries, journal.entries)
  )
    throw new Error(`Unexpected recovery journal copy ${file}; it was preserved.`)
}

/**
 * @param {string} stage
 * @param {RecoverableError} error
 */
function recoveryError(stage, error) {
  const recoveryStage = error.recoveryStage || stage
  /** @type {RecoverableError} */
  const out = new Error(
    'Delivery needs recovery. ' +
      `Keep ${recoveryStage} and its journal/backups; ` +
      `reconnect the drive or resolve the file conflict before exporting again. ${error.message}`,
    { cause: error },
  )
  out.recoveryJournal = error.recoveryJournal || path.join(recoveryStage, JOURNAL)
  out.recoveryStage = recoveryStage
  if (error.code) out.code = error.code
  return out
}

// A plain stage-local source name that cannot alias the journal, a backup or a discard.
/**
 * @param {unknown} source
 */
const plainSource = (source) =>
  typeof source === 'string' &&
  !source.includes('\\') &&
  ![...source].some((c) => c.charCodeAt(0) < 32) &&
  path.basename(source) === source &&
  !['.', '..', JOURNAL, `${JOURNAL}.new`].includes(source) &&
  !source.startsWith('backup-') &&
  !source.startsWith('discard-')
/**
 * @param {DeliveryContext} context
 * @param {any} entry
 * @param {number} i
 * @param {boolean} cache
 */
function validEntry(context, entry, i, cache) {
  return (
    !!entry &&
    plainSource(entry.source) &&
    (!cache || entry.source === 'cache.next.json') &&
    entry.backup === `backup-${i}` &&
    entry.discard === `discard-${i}` &&
    typeof entry.target === 'string' &&
    allowedTarget(context, entry.target, cache) &&
    (entry.before === null || validFingerprint(entry.before)) &&
    validFingerprint(entry.after)
  )
}

/**
 * @param {DeliveryContext} context
 * @param {string} stage
 * @param {any} journal
 * @param {string | undefined} albumFile
 */
function validateJournal(context, stage, journal, albumFile) {
  if (
    !journal ||
    journal.version !== 1 ||
    journal.root !== context.root ||
    journal.metadata !== context.metadata ||
    journal.stage !== stage ||
    typeof journal.albumFile !== 'string' ||
    !path.isAbsolute(journal.albumFile) ||
    (albumFile && journal.albumFile !== albumFile) ||
    !['pending', 'rollingBack', 'committed'].includes(journal.phase) ||
    !Array.isArray(journal.entries) ||
    !journal.entries.length
  )
    throw new Error('Invalid delivery recovery journal or album identity; no files were changed.')
  const targets = new Set(),
    sources = new Set()
  for (const [i, entry] of journal.entries.entries()) {
    const cache = i === journal.entries.length - 1
    if (!validEntry(context, entry, i, cache)) throw new Error('Invalid delivery entry; no files were changed.')
    if (targets.has(entry.target.toLowerCase()) || sources.has(entry.source.toLowerCase()))
      throw new Error('Duplicate delivery recovery entry; no files were changed.')
    targets.add(entry.target.toLowerCase())
    sources.add(entry.source.toLowerCase())
  }
}

/**
 * Install without replacing a file which appeared after the ownership check.
 * @param {string} source
 * @param {string} target
 * @param {Fingerprint} expected
 */
async function installExclusive(source, target, expected) {
  if (!matches(await fingerprint(source, true), expected)) throw new Error(`Delivery recovery copy ${source} changed.`)
  // Public files are independently editable. A hard link would let an ordinary later
  // edit change the retained source or sole old backup through its shared inode.
  // FICLONE permits efficient copy-on-write storage without sharing mutable file identity.
  await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
  if (!matches(await fingerprint(target, true, expected), expected) || !matches(await fingerprint(source), expected))
    throw new Error(`Delivery file ${target} changed during copying; both copies were preserved.`)
  await syncDirectory(path.dirname(target))
}

/**
 * @param {string} source
 * @param {string} target
 * @param {Fingerprint | null} captured
 */
async function returnCapturedEdit(source, target, captured) {
  // The atomic capture can win a race with an external edit. Return that exact edited
  // version to its name if it is still vacant, while retaining the recovery copy.
  if (!captured) return
  try {
    if (!(await fingerprint(target))) await installExclusive(source, target, captured)
  } catch (_) {
    /* Both paths are reported by the recovery error; never replace an occupied name. */
  }
}

/**
 * @param {DeliveryContext} context
 * @param {string} stage
 * @param {DeliveryJournal} journal
 * @param {KnownFiles} [known]
 */
async function inspectEntries(context, stage, journal, known) {
  const inspected = []
  for (const entry of journal.entries) {
    await checkTargetDirectory(context, entry.target, true)
    const current = await fingerprint(entry.target),
      backup = await stagedFingerprint(known, path.join(stage, entry.backup)),
      discard = await stagedFingerprint(known, path.join(stage, entry.discard))
    // A complete exclusive copy can be killed before its timestamps are restored.
    // Its full content checksum proves ownership during rollback; committed files must also
    // retain the stamp which the cache records.
    const old = matches(current, entry.before),
      next = journal.phase === 'committed' ? matches(current, entry.after) : matchesContent(current, entry.after)
    if (
      (current && !old && !next) ||
      (backup && !matches(backup, entry.before)) ||
      (discard && !matchesContent(discard, entry.after))
    )
      throw new Error(
        `Delivery rollback conflict at ${entry.target}; its edited/unrelated file and recovery copies were preserved.`,
      )
    if (journal.phase === 'committed') {
      if (!next)
        throw new Error(`Committed delivery conflict at ${entry.target}; the journal and backups were preserved.`)
    } else if (entry.before && !old && !backup)
      throw new Error(`Delivery recovery cannot locate the previous file ${entry.target}.`)
    inspected.push({ entry, current, backup, discard, old, next })
  }
  return inspected
}

/**
 * @param {string} stage
 * @param {DeliveryJournal} journal
 * @param {KnownFiles} [known]
 */
async function validateStage(stage, journal, known) {
  if (!isDeepStrictEqual(await readJournalFile(path.join(stage, JOURNAL)), journal))
    throw new Error(`Edited delivery journal in ${stage}; it was preserved.`)
  const allowed = new Set([JOURNAL, `${JOURNAL}.new`])
  for (const entry of journal.entries) for (const name of [entry.source, entry.backup, entry.discard]) allowed.add(name)
  const names = await fs.promises.readdir(stage)
  if (names.some((name) => !allowed.has(name)))
    throw new Error(`Unexpected files in ${stage}; the delivery journal and backups were preserved.`)
  await checkTemporaryJournal(path.join(stage, `${JOURNAL}.new`), journal)
  for (const entry of journal.entries) {
    for (const [name, expected] of /** @type {[string, Fingerprint | null][]} */ ([
      [entry.source, entry.after],
      [entry.backup, entry.before],
      [entry.discard, entry.after],
    ])) {
      const actual = await stagedFingerprint(known, path.join(stage, name))
      if (actual && !(name === entry.discard ? matchesContent(actual, expected) : matches(actual, expected)))
        throw new Error(
          `Unknown or edited recovery file ${path.join(stage, name)}; the delivery journal was preserved.`,
        )
    }
  }
  if (!isDeepStrictEqual((await fs.promises.readdir(stage)).sort(), names.sort()))
    throw new Error(`Delivery recovery files in ${stage} changed during validation; they were preserved.`)
}

/**
 * @param {DeliveryContext} context
 * @param {string} stage
 * @param {DeliveryJournal} journal
 * @param {KnownFiles} [known]
 */
async function cleanup(context, stage, journal, known) {
  // Retire the entire stage intact. A customer can still have a backup open for editing;
  // checksum-then-unlink cannot safely destroy that mutable recovery data. History grows
  // until an explicit, bounded cleanup workflow is implemented; never prune it here.
  await validateStage(stage, journal, known)
  const historyRoot = path.join(context.metadata, HISTORY)
  await realDirectory(historyRoot, true)
  await syncDirectory(context.metadata)
  await validateStage(stage, journal, known)
  const history = path.join(historyRoot, path.basename(stage))
  let retired = false
  try {
    await exclusiveRename.renameExclusive(stage, history)
    retired = true
    await syncDirectory(context.metadata)
    await syncDirectory(historyRoot)
    await validateStage(history, journal, known)
  } catch (/** @type {any} */ error) {
    // A timed-out helper may already have completed its syscall. Locate the retained
    // directory rather than reporting a journal at its now-vacant original path.
    if (!retired) {
      /**
       * @param {string} file
       */
      const exists = (file) =>
        fs.promises.lstat(file).then(
          () => true,
          (e) => {
            if (e.code === 'ENOENT') return false
            throw e
          },
        )
      try {
        retired = !(await exists(stage)) && (await exists(history))
      } catch (_) {
        error.message += ` Check both ${stage} and ${history} after reconnecting the drive.`
      }
    }
    if (retired) throw recoveryError(history, error)
    throw error
  }
  return history
}

/**
 * @param {DeliveryContext} context
 * @param {string} stage
 * @param {string | undefined} albumFile
 */
async function recoverStage(context, stage, albumFile) {
  let journal,
    validated = false
  try {
    await realDirectory(stage)
    journal = await readJournalFile(path.join(stage, JOURNAL))
    validateJournal(context, stage, journal, albumFile)
    validated = true
    const entries = await inspectEntries(context, stage, journal)
    if (journal.phase !== 'committed') {
      journal.phase = 'rollingBack'
      await saveJournal(stage, journal)
      for (const state of entries.reverse()) {
        const { entry } = state
        // Capturing the published name, instead of unlinking it, retains any edit racing
        // recovery. A later checksum mismatch keeps the captured file and journal.
        if (state.next && !state.old) {
          if (state.discard)
            throw new Error(`Duplicate publication copies at ${entry.target}; inspect the recovery stage.`)
          await exclusiveRename.renameExclusive(entry.target, path.join(stage, entry.discard))
          await syncDirectory(path.dirname(entry.target))
          await syncDirectory(stage)
          const captured = await fingerprint(path.join(stage, entry.discard))
          if (!matchesContent(captured, entry.after)) {
            await returnCapturedEdit(path.join(stage, entry.discard), entry.target, captured)
            throw new Error(
              `Delivery rollback conflict: ${entry.target} changed during restoration; ` +
                `its captured file at ${path.join(stage, entry.discard)} was preserved.`,
            )
          }
        }
        if (entry.before && !state.old)
          await installExclusive(path.join(stage, entry.backup), entry.target, entry.before)
      }
      await inspectEntries(context, stage, journal)
    }
    const history = await cleanup(context, stage, journal)
    return { state: journal.phase === 'committed' ? 'committed' : 'restored', history }
  } catch (error) {
    const failure = recoveryError(stage, /** @type {RecoverableError} */ (error))
    if (validated && journal.phase === 'committed') failure.deliveryCommitted = true
    throw failure
  }
}

/**
 * @param {DeliveryContext} context
 * @param {string | undefined} albumFile
 */
async function recoverUnlocked(context, albumFile) {
  const recovered = [],
    orphanStages = []
  for (const name of (await fs.promises.readdir(context.metadata))
    .filter((name) => name !== HISTORY && STAGE.test(name))
    .sort()) {
    const stage = path.join(context.metadata, name)
    await realDirectory(stage)
    const hasJournal = await fs.promises.lstat(path.join(stage, JOURNAL)).then(
      () => true,
      (error) => {
        if (error.code === 'ENOENT') return false
        throw error
      },
    )
    if (hasJournal) recovered.push({ stage, ...(await recoverStage(context, stage, albumFile)) })
    else orphanStages.push(stage) // No publication began; preserve unfinished preparation.
  }
  return { recovered, orphanStages }
}

/**
 * @param {{ albumFile?: string }} [options]
 * @param {Record<string, string>} paths
 */
async function recoverDeliveries(paths, options = {}) {
  const { albumFile } = options
  const context = await contextOf(paths)
  return locked(context, () => recoverUnlocked(context, albumFile))
}

/**
 * Cache readiness: new records verify content, while legacy records retain stamp policy.
 * @param {unknown} file
 * @param {unknown} stamp
 * @param {unknown} digest
 */
async function verifyOwnedArtifact(file, stamp, digest) {
  if (
    typeof file !== 'string' ||
    typeof stamp !== 'string' ||
    !/^\d+:\d+$/.test(stamp) ||
    (digest != null && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)))
  )
    return false
  try {
    const st = await fs.promises.lstat(file, { bigint: true })
    if (!st.isFile() || `${st.size}:${Math.round(Number(st.mtimeNs) / 1e6)}` !== stamp) return false
    if (digest == null) return true
    const actual = await fingerprint(file)
    return !!actual && actual.stamp === stamp && actual.digest === digest
  } catch (_) {
    return false
  }
}

/**
 * @param {ExportCache} cache
 */
function ownedFiles(cache) {
  /** @type {Map<string, { stamp?: string, digest?: string, path?: string }>} */
  const owned = new Map()
  for (const [file, value] of Object.entries(cache.ownedFiles || {}))
    owned.set(
      file,
      typeof value === 'string' ? { stamp: value, digest: cache.ownedDigests && cache.ownedDigests[file] } : value,
    )
  for (const entry of Object.values(cache.spreads || {}))
    for (const key of /** @type {const} */ (['high', 'low']))
      if (entry[key]) owned.set(entry[key].path, { ...owned.get(entry[key].path), ...entry[key] })
  if (cache.pdf) owned.set(cache.pdf.path, { ...owned.get(cache.pdf.path), ...cache.pdf })
  return owned
}

/**
 * @param {(() => unknown) | undefined} isCancelled
 */
function cancelled(isCancelled) {
  if (isCancelled && isCancelled())
    throw Object.assign(
      new Error('Delivery was cancelled; the previous complete delivery was restored.'),
      /** @satisfies {Partial<RecoverableError>} */ ({
        code: 'DELIVERY_CANCELLED',
      }),
    )
}

// Every file to publish, checked and fingerprinted: a private source, an allowed and new target,
// and a current target this album owns.
/**
 * @param {DeliveryContext} context
 * @param {string} stage
 * @param {DeliveryFile[]} files
 * @param {ReturnType<typeof ownedFiles>} owned
 * @param {KnownFiles} known
 */
async function collectDeliveryEntries(context, stage, files, owned, known) {
  const entries = [],
    sources = new Set(),
    targets = new Set()
  for (const [i, item] of files.entries()) {
    const source = context.translate(item.source),
      target = context.translate(item.target)
    if (
      path.dirname(source) !== stage ||
      !allowedTarget(context, target) ||
      /^(?:journal\.json(?:\.new)?|cache\.next\.json|backup-.*|discard-.*)$/.test(path.basename(source)) ||
      targets.has(target.toLowerCase()) ||
      sources.has(source.toLowerCase())
    )
      throw new Error('Duplicate or invalid delivery source/target path.')
    targets.add(target.toLowerCase())
    sources.add(source.toLowerCase())
    await checkTargetDirectory(context, target, true)
    const after = await stagedFingerprint(known, source, true),
      before = await fingerprint(target, true),
      expected = owned.get(item.target) || owned.get(target)
    if (!after) throw new Error(`Prepared delivery file ${source} is missing.`)
    if (
      before &&
      (!expected || expected.stamp !== before.stamp || (expected.digest && expected.digest !== before.digest))
    )
      throw new Error(`Delivery file ${target} is unowned or has been edited. Preserve it elsewhere before exporting.`)
    entries.push({
      source: path.basename(source),
      target,
      before,
      after,
      backup: `backup-${i}`,
      discard: `discard-${i}`,
    })
  }
  return entries
}
// The export cache on disk must be the caller's, unchanged. Returns its fingerprint.
/**
 * @param {DeliveryContext} context
 * @param {ExportCache} cache
 * @param {DeliveryEntry[]} entries
 */
async function checkCurrentCache(context, cache, entries) {
  const beforeCache = await fingerprint(context.paths.cache, true)
  if (!beforeCache && entries.some((entry) => entry.before))
    throw new Error(
      'The export ownership cache is missing; existing delivery files cannot be claimed from caller data alone.',
    )
  if (beforeCache) {
    let disk
    try {
      disk = JSON.parse(await fs.promises.readFile(context.paths.cache, 'utf8'))
    } catch (_) {
      throw new Error('The existing export cache is unowned or invalid; preserve it before exporting.')
    }
    if (!isDeepStrictEqual(disk, cache) || !matches(await fingerprint(context.paths.cache), beforeCache))
      throw new Error('The export ownership cache changed or belongs to another album; export again after recovery.')
  }
  return beforeCache
}
// The caller's next cache, with each published file's staged stamp and digest filled in.
/**
 * @param {ExportCache} cache
 * @param {(records: DeliveryRecord[]) => any} makeCache
 * @param {DeliveryRecord[]} records
 * @param {string} albumFile
 * @param {DeliveryContext} context
 */
async function buildNextCache(cache, makeCache, records, albumFile, context) {
  let next = await makeCache(records)
  if (Buffer.isBuffer(next) || typeof next === 'string') next = JSON.parse(next.toString())
  else next = JSON.parse(JSON.stringify(next))
  if (!next || next.version !== 2 || next.albumFile !== albumFile)
    throw new Error('The next export cache must retain the current album identity and version.')
  next.ownedFiles = { ...(next.ownedFiles || {}) }
  next.ownedDigests = { ...(cache.ownedDigests || {}), ...(next.ownedDigests || {}) }
  for (const record of records) {
    next.ownedFiles[record.target] = record.stamp
    next.ownedDigests[record.target] = record.digest
  }
  for (const spread of Object.values(next.spreads || {}))
    for (const key of ['high', 'low'])
      if (spread[key]) {
        const record = records.find((item) => context.translate(item.target) === context.translate(spread[key].path))
        if (record) {
          spread[key].stamp = record.stamp
          spread[key].digest = record.digest
        }
      }
  if (next.pdf) {
    const record = records.find((item) => context.translate(item.target) === context.translate(next.pdf.path))
    if (record) {
      next.pdf.stamp = record.stamp
      next.pdf.digest = record.digest
    }
  }
  return next
}
// Writes the next cache into a stage that holds only the files to publish. Returns its path.
/**
 * @param {string} stage
 * @param {unknown} next
 * @param {DeliveryFile[]} files
 */
async function writeNextCache(stage, next, files) {
  const allowed = new Set(files.map((item) => path.basename(item.source)))
  if ((await fs.promises.readdir(stage)).some((name) => !allowed.has(name)))
    throw recoveryError(
      stage,
      new Error(`Unexpected files in the delivery stage ${stage}; preserve them before publishing.`),
    )
  const cacheSource = path.join(stage, 'cache.next.json'),
    handle = await fs.promises.open(cacheSource, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(next, null, 1))
    await handle.sync()
  } finally {
    await handle.close()
  }
  return cacheSource
}
// Cache building is allowed to be asynchronous. Recheck every old target before the
// journal and first exposure, then check each one again at its own capture boundary.
/**
 * @param {DeliveryEntry[]} entries
 */
async function recheckTargets(entries) {
  for (const entry of entries) {
    const actual = await fingerprint(entry.target)
    if (entry.before ? !matches(actual, entry.before) : actual)
      throw new Error(`Delivery file ${entry.target} changed while its ownership cache was prepared.`)
  }
}
// Captures each current target into the stage and installs its staged file, then records the commit.
/**
 * @param {DeliveryContext} context
 * @param {string} stage
 * @param {DeliveryEntry[]} entries
 * @param {DeliveryJournal} journal
 * @param {(() => unknown) | undefined} isCancelled
 * @param {(() => unknown) | undefined} validateSnapshot
 * @param {KnownFiles} known
 */
async function installDelivery(context, stage, entries, journal, isCancelled, validateSnapshot, known) {
  for (const entry of entries) {
    cancelled(isCancelled)
    await checkTargetDirectory(context, entry.target)
    const actual = await fingerprint(entry.target)
    if (entry.before ? !matches(actual, entry.before) : actual)
      throw new Error(`Delivery file ${entry.target} changed during export.`)
    if (entry.before) {
      await exclusiveRename.renameExclusive(entry.target, path.join(stage, entry.backup))
      await syncDirectory(path.dirname(entry.target))
      await syncDirectory(stage)
      const captured = await stagedFingerprint(known, path.join(stage, entry.backup), true)
      if (!matches(captured, entry.before)) {
        await returnCapturedEdit(path.join(stage, entry.backup), entry.target, captured)
        throw new Error(
          `Delivery file ${entry.target} changed during publication; ` +
            `its captured file at ${path.join(stage, entry.backup)} was preserved.`,
        )
      }
    }
    cancelled(isCancelled)
    await installExclusive(path.join(stage, entry.source), entry.target, entry.after)
  }
  cancelled(isCancelled)
  await inspectEntries(context, stage, { ...journal, phase: 'committed' }, known)
  cancelled(isCancelled)
  journal.phase = 'committed'
  await saveJournal(stage, journal, false, isCancelled, validateSnapshot)
}

/**
 * makeCache(records) builds the next cache from staged stamps, before exposing any file.
 * @param {DeliveryFile[]} files
 * @param {ExportCache} cache
 * @param {string} suppliedStage
 * @param {{
 *   paths?: Record<string, string>,
 *   makeCache?: (records: Array<{ target: string, stamp: string, digest: string }>) => any,
 *   isCancelled?: () => boolean,
 *   validateSnapshot?: () => unknown,
 *   albumFile?: string
 * }} [options]
 */
async function publishDelivery(files, cache, suppliedStage, options = {}) {
  const { paths, makeCache, isCancelled, validateSnapshot, albumFile = cache && cache.albumFile } = options
  if (
    !cache ||
    typeof albumFile !== 'string' ||
    !path.isAbsolute(albumFile) ||
    cache.albumFile !== albumFile ||
    typeof makeCache !== 'function' ||
    !Array.isArray(files)
  )
    throw new Error('Delivery publication requires matching album identity, files, and a cache builder.')
  if (validateSnapshot !== undefined && typeof validateSnapshot !== 'function')
    throw new Error('The delivery snapshot validator must be a function.')
  const context = await contextOf(paths),
    stage = context.translate(suppliedStage)
  if (path.dirname(stage) !== context.metadata || path.basename(stage) === HISTORY || !STAGE.test(path.basename(stage)))
    throw new Error('Delivery staging must be a private delivery folder beside the export cache.')
  await realDirectory(stage)
  return locked(context, async () => {
    await recoverUnlocked(context, albumFile)
    cancelled(isCancelled)
    /** @type {KnownFiles} */
    const known = new Map()
    const entries = await collectDeliveryEntries(context, stage, files, ownedFiles(cache), known),
      beforeCache = await checkCurrentCache(context, cache, entries)
    const records = entries.map((entry, index) => ({
      target: files[index].target,
      stamp: entry.after.stamp,
      digest: entry.after.digest,
    }))
    const next = await buildNextCache(cache, makeCache, records, albumFile, context)
    cancelled(isCancelled)
    const cacheSource = await writeNextCache(stage, next, files),
      i = entries.length
    entries.push({
      source: 'cache.next.json',
      target: context.paths.cache,
      before: beforeCache,
      // validateJournal rejects a missing fingerprint before anything reads it.
      after: /** @type {Fingerprint} */ (await stagedFingerprint(known, cacheSource, true)),
      backup: `backup-${i}`,
      discard: `discard-${i}`,
    })
    await recheckTargets(entries)
    const journal = {
      version: 1,
      root: context.root,
      metadata: context.metadata,
      stage,
      albumFile,
      phase: 'pending',
      entries,
    }
    validateJournal(context, stage, journal, albumFile)
    await syncDirectory(stage)
    try {
      await saveJournal(stage, journal, true)
    } catch (error) {
      throw recoveryError(stage, /** @type {RecoverableError} */ (error))
    }
    try {
      await installDelivery(context, stage, entries, journal, isCancelled, validateSnapshot, known)
    } catch (error) {
      try {
        if ((await recoverStage(context, stage, albumFile)).state === 'committed')
          /** @type {RecoverableError} */ (error).deliveryCommitted = true
      } catch (recovery) {
        const failure = recoveryError(
          /** @type {RecoverableError} */ (recovery).recoveryStage || stage,
          new Error(`${/** @type {Error} */ (error).message} ${/** @type {RecoverableError} */ (recovery).message}`, {
            cause: error,
          }),
        )
        if (/** @type {RecoverableError} */ (recovery).deliveryCommitted) failure.deliveryCommitted = true
        throw failure
      }
      throw error
    }
    // A committed marker is final. Cleanup failure must not be reported as rolled-back work.
    try {
      await cleanup(context, stage, journal, known)
    } catch (error) {
      const failure = recoveryError(stage, /** @type {RecoverableError} */ (error))
      failure.deliveryCommitted = true
      throw failure
    }
    return records
  })
}

/**
 * Sizes of this delivery's retained history. It only reads: unlike publishing, it neither makes
 * nor checks the delivery folders, so Settings can size any album, and a folder it can't read
 * counts as empty.
 * @param {Record<string, string>} paths
 */
async function deliveryHistoryUsage(paths) {
  if (!paths || typeof paths.cache !== 'string' || !path.isAbsolute(paths.cache))
    throw new Error('Delivery paths must be absolute.')
  return historyUsage(path.join(path.dirname(paths.cache), HISTORY))
}

/**
 * Removes all but the newest `keep` committed deliveries from the history, under the lock every
 * delivery takes. Restored, unknown and modified histories stay.
 * Only deliveries this album made can go: several albums, or a copy of one, can share an output
 * folder, and `albumFile` is the project file each delivery's journal names.
 * @param {Record<string, string>} paths
 * `check`, when given, runs before each history is examined or removed; a caller holding a lease
 * passes its check, and a failure stops the removal.
 * @param {{ albumFile: string, keep?: number, check?: () => unknown }} options
 */
async function pruneDeliveryHistory(paths, { albumFile, keep = 3, check }) {
  if (typeof albumFile !== 'string' || !path.isAbsolute(albumFile))
    throw new Error("Removing delivery history requires the album's project file.")
  const context = await contextOf(paths)
  return locked(context, () =>
    pruneHistories(
      path.join(context.metadata, HISTORY),
      async (dir, name) => {
        const journal = await readJournalFile(path.join(dir, JOURNAL))
        // The same identity checks recovery makes: this album, and the stage this history was.
        if (!STAGE.test(name)) throw new Error('Its name is not a delivery stage name.')
        validateJournal(context, path.join(context.metadata, name), journal, undefined)
        if (journal.albumFile !== albumFile) throw new Error('It belongs to another album.')
        if (journal.phase !== 'committed') return { committed: false, time: 0 }
        await validateStage(dir, journal)
        const marker = await fs.promises.lstat(path.join(dir, JOURNAL), { bigint: true })
        return { committed: true, time: Number(marker.mtimeNs) }
      },
      { keep, check },
    ),
  )
}

module.exports = { publishDelivery, recoverDeliveries, verifyOwnedArtifact, deliveryHistoryUsage, pruneDeliveryHistory }
