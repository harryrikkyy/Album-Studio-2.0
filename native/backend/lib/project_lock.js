// Cooperative cross-process project leases. Retired and interrupted owner directories are
// evidence, never garbage: no checksum-then-unlink or recursive deletion is used here.
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const exclusiveRename = require('./exclusive_rename')
/**
 * @typedef {import('../../contracts/runtime').RecoverableError} RecoverableError
 * @typedef {{ file: string, folder: string }} ProjectLocation
 * @typedef {string | { file: string, folder?: string }} ProjectInput A project folder or file, or a location.
 * @typedef {ProjectLocation & { base: string }} LockContext
 * @typedef {{ host: string, boot: string, start: string }} HostIdentity
 * @typedef {{ tails: Map<string, Promise<void>>, host: Promise<HostIdentity> | null }} LeaseState
 * @typedef {{
 *   version: number,
 *   file: string,
 *   folder: string,
 *   pid: number,
 *   host: string,
 *   boot: string,
 *   start: string,
 *   token: string,
 *   kind: string,
 *   createdAt: string
 * }} OwnerRecord
 * @typedef {{ owner: OwnerRecord, text: string, directory: fs.BigIntStats, record: fs.BigIntStats }} OwnerState
 * @typedef {{ folder: string, owner: OwnerRecord, state: OwnerState }} Candidate
 * @typedef {Awaited<ReturnType<typeof acquireProjectLease>> & {
 *   outputNamespace?: import('./output_lock').OutputLease }} ProjectLease
 * A lease inside withProjectOutputs, which attaches the output namespace to it before the work runs.
 * @typedef {ProjectLease & { outputNamespace: import('./output_lock').OutputLease }} HeldProjectLease
 */

const MAX_OWNER = 16384
const sharedKey = Symbol.for('album-studio.project-lease-state')
/** @type {LeaseState} */
const shared =
  /** @type {Record<symbol, LeaseState | undefined>} */ (globalThis)[sharedKey] ||
  /** @type {LeaseState} */ (
    /** @type {Record<symbol, LeaseState | undefined>} */ (globalThis)[sharedKey] = { tails: new Map(), host: null }
  )
const digest = (/** @type {string} */ text) => crypto.createHash('sha256').update(text).digest('hex')
/** @typedef {(a: fs.BigIntStats, b: fs.BigIntStats) => boolean} SameStat */
/** @type {SameStat} */
const same = (a, b) =>
  /** @type {const} */ (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']).every((key) => a[key] === b[key])
/** @type {SameStat} */
const sameNode = (a, b) => a.dev === b.dev && a.ino === b.ino
const exists = (/** @type {string} */ file) =>
  fs.promises.lstat(file).then(
    () => true,
    (error) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )
/**
 * @param {string} message
 * @param {string | null} lockPath
 */
function conflict(message, lockPath, code = 'PROJECT_BUSY') {
  /** @type {RecoverableError} */
  const error = new Error(`${message} Existing lock evidence has been preserved${lockPath ? ` at ${lockPath}` : ''}.`)
  error.code = code
  if (lockPath) error.lockPath = lockPath
  return error
}
/**
 * @param {ProjectInput} input
 * @returns {Promise<ProjectLocation>}
 */
async function canonicalProject(input) {
  const supplied = typeof input === 'string' ? input : input && input.file
  if (typeof supplied !== 'string' || !supplied)
    throw new Error('Choose an existing project folder or project JSON file.')
  const candidate = path.resolve(supplied)
  let info, file
  try {
    info = await fs.promises.stat(candidate)
    file = await fs.promises.realpath(info.isDirectory() ? path.join(candidate, 'project.json') : candidate)
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error
    const retained = await require('./project_transaction').recoveryLocation(input)
    if (!retained) throw error
    if (typeof input === 'object' && input.folder && (await fs.promises.realpath(input.folder)) !== retained.folder)
      throw new Error('The supplied project file and folder identify different albums.')
    return retained
  }
  const named = await fs.promises.lstat(file, { bigint: true })
  if (!named.isFile() || named.isSymbolicLink()) throw new Error('The project JSON must resolve to a regular file.')
  if (named.nlink !== 1n)
    throw new Error(
      'The project JSON has hard links or multiple names. Make an independent project copy before editing it.',
    )
  const folder = await fs.promises.realpath(path.dirname(file))
  if (typeof input === 'object' && input.folder && (await fs.promises.realpath(input.folder)) !== folder)
    throw new Error('The supplied project file and folder identify different albums.')
  return { file, folder }
}

/**
 * Callers first obtain canonicalProject; no settled promise tails are retained indefinitely.
 * @template T
 * @param {string} file
 * @param {() => T | Promise<T>} work
 * @returns {Promise<T>}
 */
function serializeProject(file, work) {
  const key = path.resolve(file),
    previous = shared.tails.get(key) || Promise.resolve()
  const next = previous.then(work, work),
    tail = next.then(
      () => {},
      () => {},
    )
  shared.tails.set(key, tail)
  void tail.then(() => {
    if (shared.tails.get(key) === tail) shared.tails.delete(key)
  })
  return next
}
/**
 * @param {string} binary
 * @param {string[]} args
 * @returns {Promise<string>}
 */
function command(binary, args) {
  return new Promise((resolve, reject) =>
    execFile(
      binary,
      args,
      { timeout: 5000, maxBuffer: 65536, env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' } },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    ),
  )
}
/** @param {string} file */
async function boundedText(file, limit = MAX_OWNER) {
  const before = await fs.promises.lstat(file, { bigint: true })
  if (!before.isFile() || before.isSymbolicLink() || before.size > BigInt(limit) || before.nlink !== 1n)
    throw conflict(
      'The project lock owner is oversized, hardlinked or not a regular file.',
      file,
      'PROJECT_LOCK_UNCERTAIN',
    )
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = await handle.stat({ bigint: true })
    if (!same(before, opened))
      throw conflict('The project lock owner changed while opening it.', file, 'PROJECT_LOCK_UNCERTAIN')
    const bytes = Buffer.alloc(limit + 1)
    let total = 0
    for (;;) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total)
      total += bytesRead
      if (total > limit)
        throw conflict('The project lock owner exceeded its bounded size.', file, 'PROJECT_LOCK_UNCERTAIN')
      if (!bytesRead) break
    }
    const after = await handle.stat({ bigint: true }),
      named = await fs.promises.lstat(file, { bigint: true })
    if (!same(opened, after) || !same(after, named))
      throw conflict('The project lock owner changed while reading it.', file, 'PROJECT_LOCK_UNCERTAIN')
    return { text: bytes.toString('utf8', 0, total), identity: after }
  } finally {
    await handle.close()
  }
}
/** @param {number} pid */
async function processStart(pid) {
  if (process.platform === 'darwin') {
    const start = await command('/bin/ps', ['-p', String(pid), '-o', 'lstart='])
    if (!start || start.length > 80) throw new Error('The process start identity could not be verified.')
    return digest(start)
  }
  if (process.platform === 'linux') {
    const value = (await boundedText(`/proc/${pid}/stat`, 8192)).text
    const tail = value.slice(value.lastIndexOf(') ') + 2).split(' '),
      start = tail[19]
    if (!/^\d+$/.test(start || '')) throw new Error('The process start identity could not be verified.')
    return digest(start)
  }
  throw new Error('This platform has no verified project-lock process identity provider.')
}
async function hostIdentity() {
  if (!shared.host)
    shared.host = (async () => {
      let machine, boot
      if (process.platform === 'darwin') {
        const hardware = await command('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
        const uuid = /"IOPlatformUUID"\s*=\s*"([a-f0-9-]{36})"/i.exec(hardware)
        if (!uuid) throw new Error('The machine identity could not be verified.')
        machine = uuid[1].toLowerCase()
        boot = await command('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'])
      } else if (process.platform === 'linux') {
        machine = (await boundedText('/etc/machine-id', 256)).text.trim()
        boot = (await boundedText('/proc/sys/kernel/random/boot_id', 256)).text.trim()
      } else throw new Error('This platform has no verified project-lock host identity provider.')
      if (!/^[a-f0-9-]{32,36}$/i.test(machine) || !/^[a-f0-9-]{36}$/i.test(boot))
        throw new Error('The host or boot identity is not authoritative.')
      return {
        host: digest(`${process.platform}:${os.hostname()}:${machine}`),
        boot: digest(boot.toLowerCase()),
        start: await processStart(process.pid),
      }
    })().catch((error) => {
      shared.host = null
      throw conflict(
        `Project ownership cannot be verified on this host: ${error.message}`,
        null,
        'PROJECT_LOCK_UNCERTAIN',
      )
    })
  return shared.host
}
/** @param {string} folder */
async function syncDirectory(folder) {
  const handle = await fs.promises.open(folder, 'r')
  try {
    await handle.sync()
  } catch (error) {
    if (
      !(
        /** @type {(string | undefined)[]} */ ([
          'EINVAL',
          'ENOTSUP',
          'EOPNOTSUPP',
          'ENOSYS',
          'EPERM',
          'EISDIR',
        ]).includes(/** @type {NodeJS.ErrnoException} */ (error).code)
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
  const info = await fs.promises.lstat(folder, { bigint: true })
  if (!info.isDirectory() || info.isSymbolicLink() || (await fs.promises.realpath(folder)) !== folder)
    throw conflict('A project lock directory is a symlink or changed.', folder, 'PROJECT_LOCK_UNCERTAIN')
  return info
}
const OWNER_FIELDS = ['version', 'file', 'folder', 'pid', 'host', 'boot', 'start', 'token', 'kind', 'createdAt']
// An owner record with exactly the expected fields, for this project file and folder.
/**
 * @param {any} owner
 * @param {ProjectLocation} context
 * @returns {owner is OwnerRecord}
 */
function validOwner(owner, context) {
  return (
    !!owner &&
    Object.keys(owner).length === OWNER_FIELDS.length &&
    OWNER_FIELDS.every((key) => Object.hasOwn(owner, key)) &&
    owner.version === 1 &&
    owner.file === context.file &&
    owner.folder === context.folder &&
    Number.isSafeInteger(owner.pid) &&
    owner.pid >= 1 &&
    ['host', 'boot', 'start', 'token'].every((key) => /^[a-f0-9]{64}$/.test(owner[key])) &&
    typeof owner.kind === 'string' &&
    !!owner.kind &&
    owner.kind.length <= 80 &&
    ![...owner.kind].some((c) => c.charCodeAt(0) < 32) &&
    typeof owner.createdAt === 'string' &&
    Number.isFinite(Date.parse(owner.createdAt))
  )
}
/**
 * @param {string} folder
 * @param {LockContext} context
 * @returns {Promise<OwnerState>}
 */
async function readOwner(folder, context) {
  const before = await realDirectory(folder)
  if (JSON.stringify((await fs.promises.readdir(folder)).sort()) !== '["owner.json"]')
    throw conflict('Unexpected files in the project lock directory.', folder, 'PROJECT_LOCK_UNCERTAIN')
  const read = await boundedText(path.join(folder, 'owner.json'))
  let owner
  try {
    owner = JSON.parse(read.text)
  } catch (_) {
    throw conflict('Invalid project lock owner JSON.', folder, 'PROJECT_LOCK_UNCERTAIN')
  }
  if (!validOwner(owner, context))
    throw conflict('Invalid project lock owner identity.', folder, 'PROJECT_LOCK_UNCERTAIN')
  if (!same(before, await realDirectory(folder)))
    throw conflict('The project lock directory changed while reading it.', folder, 'PROJECT_LOCK_UNCERTAIN')
  return { owner, text: read.text, directory: before, record: read.identity }
}
/**
 * @param {OwnerRecord} record
 * @param {HostIdentity} local
 */
async function ownerAlive(record, local) {
  if (record.host !== local.host)
    throw conflict(
      'The project lock belongs to another or unverified host; its process cannot be checked safely.',
      null,
      'PROJECT_LOCK_UNCERTAIN',
    )
  if (record.boot !== local.boot) return false
  try {
    process.kill(record.pid, 0)
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ESRCH') return false
    throw conflict('The project lock process is live or its status is uncertain.', null, 'PROJECT_LOCK_UNCERTAIN')
  }
  let start
  try {
    start = await processStart(record.pid)
  } catch (_) {
    try {
      process.kill(record.pid, 0)
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ESRCH') return false
    }
    throw conflict('The project lock process start identity is uncertain.', null, 'PROJECT_LOCK_UNCERTAIN')
  }
  return start === record.start
}
/**
 * Whether a live process holds the lease on `input` now. Read-only: never creates, reclaims or waits.
 * @param {ProjectInput} input
 */
async function leaseHeld(input) {
  let canonical
  try {
    canonical = await canonicalProject(input)
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return false
    throw error
  }
  const base = `.album-studio-project-${digest(path.basename(canonical.file)).slice(0, 24)}`
  const context = { ...canonical, base },
    lockPath = path.join(canonical.folder, `${base}.lock`)
  if (!(await exists(lockPath))) return false
  return ownerAlive((await readOwner(lockPath, context)).owner, await hostIdentity())
}
/**
 * @param {LockContext} context
 * @param {HostIdentity} local
 * @param {string} kind
 * @returns {Promise<Candidate>}
 */
async function candidate(context, local, kind) {
  const token = crypto.randomBytes(32).toString('hex')
  const folder = await fs.promises.mkdtemp(path.join(context.folder, `${context.base}.candidate-`))
  const owner = {
    version: 1,
    file: context.file,
    folder: context.folder,
    pid: process.pid,
    ...local,
    token,
    kind,
    createdAt: new Date().toISOString(),
  }
  const handle = await fs.promises.open(
    path.join(folder, 'owner.json'),
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0),
    0o600,
  )
  try {
    await handle.writeFile(JSON.stringify(owner))
    await handle.sync()
  } finally {
    await handle.close()
  }
  await syncDirectory(folder)
  await syncDirectory(context.folder)
  return { folder, owner, state: await readOwner(folder, context) }
}
/**
 * @param {string} folder
 * @param {LockContext} context
 * @param {OwnerState} expected
 */
async function sameOwner(folder, context, expected) {
  const actual = await readOwner(folder, context)
  if (
    actual.text !== expected.text ||
    !sameNode(actual.directory, expected.directory) ||
    !same(actual.record, expected.record)
  )
    throw conflict('Project lock ownership changed.', folder, 'PROJECT_LOCK_LOST')
  return actual
}
/**
 * @param {string} from
 * @param {string} to
 * @param {LockContext} context
 * @param {OwnerState} expected
 */
async function moveOwner(from, to, context, expected) {
  try {
    await exclusiveRename.renameExclusive(from, to)
  } catch (/** @type {any} */ error) {
    // The bounded helper can report a timeout after its syscall completed. Resolve that
    // outcome through both names and the exact immutable owner, rather than retrying it.
    let completed = false
    if (!(await exists(from).catch(() => true)) && (await exists(to).catch(() => false))) {
      try {
        await sameOwner(to, context, expected)
        completed = true
      } catch (_) {
        /* Preserve both uncertain names. */
      }
    }
    if (!completed) {
      error.message += ` Both lock locations were preserved for inspection: ${from}; ${to}.`
      error.lockPath = from
      error.recoveryPath = to
      throw error
    }
  }
}
/**
 * @param {string} folder
 * @param {LockContext} context
 * @param {OwnerState} expected
 * @param {string} reason
 */
async function retire(folder, context, expected, reason) {
  await sameOwner(folder, context, expected)
  const history = path.join(context.folder, '.album-studio-project-lock-history')
  await realDirectory(history, true)
  const target = path.join(history, `${context.base}-${reason}-${crypto.randomUUID()}`)
  await moveOwner(folder, target, context, expected)
  try {
    await sameOwner(target, context, expected)
  } catch (/** @type {any} */ error) {
    // The exact captured directory remains intact. Restore only to a still-vacant name.
    try {
      await moveOwner(target, folder, context, expected)
    } catch (restore) {
      error.message += ` Recovery evidence retained at ${target}; original path preserved: ${
        /** @type {Error} */ (restore).message
      }`
    }
    throw error
  }
  await syncDirectory(context.folder)
  await syncDirectory(history)
  return target
}
/**
 * @param {Candidate} candidate
 * @param {string} target
 * @param {LockContext} context
 */
async function publish(candidate, target, context) {
  await sameOwner(candidate.folder, context, candidate.state)
  await moveOwner(candidate.folder, target, context, candidate.state)
  const state = await sameOwner(target, context, candidate.state)
  await syncDirectory(context.folder)
  return state
}

/** @param {unknown} kind */
function assertLeaseKind(kind) {
  if (typeof kind !== 'string' || !kind || kind.length > 80 || [...kind].some((c) => c.charCodeAt(0) < 32))
    throw new Error('A project lease needs a short operation kind.')
}
// The lock's owner has died: under a reclamation guard, retire it and publish this owner instead.
// Returns the published owner state, if any, and the failure to report: a guard that can't be
// released joins an earlier failure. The caller needs held even when this failed, to say so.
/**
 * @param {LockContext} context
 * @param {HostIdentity} local
 * @param {Candidate} prepared
 * @param {string} lockPath
 * @param {(operation: string) => Promise<Candidate>} takeGuard
 * @param {(guard: Candidate) => Promise<string>} releaseGuard
 */
async function reclaimStaleOwner(context, local, prepared, lockPath, takeGuard, releaseGuard) {
  const observed = await readOwner(lockPath, context)
  if (await ownerAlive(observed.owner, local))
    throw conflict(`This project is busy in another ${observed.owner.kind} operation. Wait for it to finish.`, lockPath)
  const guard = await takeGuard('stale-owner-recovery')
  let failure,
    held = null
  try {
    const current = await readOwner(lockPath, context)
    if (await ownerAlive(current.owner, local)) throw conflict('This project is busy in another operation.', lockPath)
    await retire(lockPath, context, current, 'stale')
    held = await publish(prepared, lockPath, context)
  } catch (error) {
    failure = /** @type {Error} */ (error)
  }
  try {
    await releaseGuard(guard)
  } catch (error) {
    if (failure) failure.message += ` Guard recovery failed: ${/** @type {Error} */ (error).message}`
    else failure = /** @type {Error} */ (error)
  }
  return { held, failure }
}
// After a failed acquisition: retire this attempt's unused owner if it still exists, and name the
// lock (and any owner this attempt did acquire) in the error.
/**
 * @param {RecoverableError} error
 * @param {Candidate} prepared
 * @param {LockContext} context
 * @param {OwnerState | null} held
 * @param {string} lockPath
 */
async function retireUnusedOwner(error, prepared, context, held, lockPath) {
  if (await exists(prepared.folder).catch(() => false)) {
    try {
      await retire(prepared.folder, context, prepared.state, 'unused')
    } catch (retirement) {
      error.message += ` Unused owner evidence remains at ${prepared.folder}: ${
        /** @type {Error} */ (retirement).message
      }`
    }
  }
  if (!error.lockPath) error.lockPath = lockPath
  if (held) error.message += ` The acquired owner remains preserved at ${lockPath}; no project work was started.`
  return error
}

/**
 * @param {ProjectInput} input
 * @param {{ kind?: string }} [options]
 */
async function acquireProjectLease(input, { kind = 'project' } = {}) {
  assertLeaseKind(kind)
  const canonical = await canonicalProject(input),
    local = await hostIdentity()
  const context = { ...canonical, base: `.album-studio-project-${digest(path.basename(canonical.file)).slice(0, 24)}` }
  const initialFolder = await realDirectory(context.folder),
    lockPath = path.join(context.folder, `${context.base}.lock`),
    guardPath = `${lockPath}.reclaim`
  const prepared = await candidate(context, local, kind)
  let held = /** @type {OwnerState | null} */ (null),
    released = false,
    releasePromise = /** @type {Promise<void> | null} */ (null)
  const assertFolder = async () => {
    if (
      !sameNode(initialFolder, await realDirectory(context.folder)) ||
      (await canonicalProject(canonical)).file !== canonical.file
    )
      throw conflict('The album directory or project path changed.', lockPath, 'PROJECT_LOCK_LOST')
  }
  const takeGuard = async (/** @type {string} */ operation) => {
    const guard = await candidate(context, local, operation)
    try {
      await publish(guard, guardPath, context)
    } catch (error) {
      if (
        /** @type {(string | undefined)[]} */ (['EEXIST', 'ENOTEMPTY']).includes(
          /** @type {NodeJS.ErrnoException} */ (error).code,
        )
      )
        throw conflict(
          'Project lock recovery or release is already in progress or was interrupted. ' +
            'Inspect its preserved reclamation guard before retrying.',
          guardPath,
        )
      throw error
    }
    return guard
  }
  const releaseGuard = (/** @type {Candidate} */ guard) => retire(guardPath, context, guard.state, 'guard')
  try {
    if (await exists(guardPath))
      throw conflict(
        'Project lock recovery or release is already in progress or was interrupted. ' +
          'Inspect the preserved reclamation guard before retrying.',
        guardPath,
      )
    try {
      held = await publish(prepared, lockPath, context)
    } catch (error) {
      if (
        !(
          /** @type {(string | undefined)[]} */ (['EEXIST', 'ENOTEMPTY']).includes(
            /** @type {NodeJS.ErrnoException} */ (error).code,
          )
        )
      )
        throw error
      const reclaimed = await reclaimStaleOwner(context, local, prepared, lockPath, takeGuard, releaseGuard)
      held = reclaimed.held
      if (reclaimed.failure) throw reclaimed.failure
    }
    await assertFolder()
    if (await exists(guardPath)) {
      // A reclaimer won the gap between the initial guard check and publication. No caller
      // work has begun. Retire only this complete owner and fail closed while it finishes.
      await retire(lockPath, context, /** @type {OwnerState} */ (held), 'contended')
      held = null
      throw conflict('Project lock recovery raced acquisition; retry when it finishes.', guardPath)
    }
    await sameOwner(lockPath, context, /** @type {OwnerState} */ (held))
  } catch (error) {
    throw await retireUnusedOwner(/** @type {RecoverableError} */ (error), prepared, context, held, lockPath)
  }
  const lease = {
    ...canonical,
    kind,
    token: prepared.owner.token,
    lockPath,
    async assertOwned() {
      if (released) throw conflict('This project lease has already been released.', lockPath, 'PROJECT_LOCK_LOST')
      await assertFolder()
      await sameOwner(lockPath, context, /** @type {OwnerState} */ (held))
      if (await exists(guardPath))
        throw conflict(
          'Project ownership is being recovered or released; wait before publishing.',
          guardPath,
          'PROJECT_LOCK_LOST',
        )
    },
    async release() {
      if (released) return
      if (releasePromise) return releasePromise
      releasePromise = (async () => {
        await assertFolder()
        await sameOwner(lockPath, context, /** @type {OwnerState} */ (held))
        const guard = await takeGuard('lease-release')
        let failure
        try {
          await retire(lockPath, context, /** @type {OwnerState} */ (held), 'released')
          released = true
        } catch (error) {
          failure = /** @type {Error} */ (error)
        }
        try {
          await releaseGuard(guard)
        } catch (error) {
          if (failure) failure.message += ` Guard release failed: ${/** @type {Error} */ (error).message}`
          else failure = /** @type {Error} */ (error)
        }
        if (failure) throw failure
      })()
      try {
        await releasePromise
      } finally {
        if (!released) releasePromise = null
      }
    },
  }
  return lease
}

module.exports = { canonicalProject, acquireProjectLease, leaseHeld, serializeProject }
