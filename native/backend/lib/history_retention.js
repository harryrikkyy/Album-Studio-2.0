// history_retention.js — the size of a retained-history folder, and removal of all but its newest
// committed histories. Delivery and project publication retire every finished stage into a history
// folder and never delete it themselves (each holds the files a publication replaced). Removal is
// asked for, never automatic, and keeps every history that isn't provably a committed, unmodified one.
//
// A history to remove is first checked by its owner's validator, then renamed to `.removing-<name>`
// in the same folder, checked again there, and then given a decision marker, `.removal.json`, naming
// each of its files with the identity it had once checked (device, inode, size, modification and
// change time). Emptying removes only files the marker names, unchanged; anything else keeps the
// folder. A removal interrupted part way leaves a `.removing-` folder: with its marker, the next
// removal finishes it by the same rule; without one, it is renamed back and examined afresh.

'use strict'

const fs = require('fs')
const path = require('path')

const REMOVING = '.removing-'
const MARKER = '.removal.json'
const MAX_MARKER_BYTES = 1024 * 1024

/**
 * @typedef {{ committed: boolean, time: number }} HistoryState
 * @typedef {(dir: string, name: string) => Promise<HistoryState>} ClassifyHistory
 *   Validates one history folder, `dir`, retired under `name` (its name until removal renames it),
 *   against its journal, reading its files in full; throws when the folder is unknown, unfinished or
 *   modified. `time` orders committed histories, newest last.
 */

/** @param {string} file */
const lstat = (file) =>
  fs.promises.lstat(file).catch((/** @type {NodeJS.ErrnoException} */ error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })

/** @param {string} folder */
async function syncDirectory(folder) {
  const handle = await fs.promises.open(folder, 'r')
  try {
    await handle.sync()
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code
    if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EISDIR'].includes(code || '')) throw error
  } finally {
    await handle.close()
  }
}

/**
 * Bytes and files under `root`, and how many histories it holds. A missing folder is empty.
 * @param {string} root
 */
async function historyUsage(root) {
  let bytes = 0,
    files = 0,
    histories = 0
  /** @param {string} dir @param {number} depth */
  const walk = async (dir, depth) => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth === 0) histories++
        await walk(file, depth + 1)
      } else if (entry.isFile()) {
        bytes += (await lstat(file))?.size ?? 0
        files++
      }
    }
  }
  await walk(root, 0)
  return { bytes, files, histories }
}

/** @param {fs.BigIntStats} info */
const identityOf = (info) =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map((value) => String(value)).join(':')

/**
 * Writes the decision marker of a checked history: each file's identity now. Only plain files with
 * one link can be named.
 * @param {string} dir
 */
async function writeMarker(dir) {
  /** @type {Record<string, string>} */
  const files = {}
  for (const name of await fs.promises.readdir(dir)) {
    const file = path.join(dir, name),
      info = await fs.promises.lstat(file, { bigint: true })
    if (!info.isFile() || info.nlink !== 1n) throw new Error(`${file} is not a plain file of this history.`)
    files[name] = identityOf(info)
  }
  const handle = await fs.promises.open(path.join(dir, MARKER), 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify({ version: 1, files }))
    await handle.sync()
  } finally {
    await handle.close()
  }
  await syncDirectory(dir)
}

/**
 * Empties and removes a history decided on, by its marker: every other entry must be a file the
 * marker names, with the same identity, or nothing more is removed and the folder stays.
 * @param {string} dir
 */
async function removeDecided(dir) {
  const markerFile = path.join(dir, MARKER),
    markerInfo = await fs.promises.lstat(markerFile)
  if (!markerInfo.isFile() || markerInfo.size > MAX_MARKER_BYTES) throw new Error('Its removal marker is not valid.')
  let files
  try {
    ;({ files } = JSON.parse(await fs.promises.readFile(markerFile, 'utf8')))
  } catch (error) {
    throw new Error('Its removal marker is not valid.', { cause: error })
  }
  if (!files || typeof files !== 'object') throw new Error('Its removal marker is not valid.')
  for (const name of await fs.promises.readdir(dir)) {
    if (name === MARKER) continue
    const file = path.join(dir, name),
      info = await fs.promises.lstat(file, { bigint: true })
    if (!info.isFile() || info.nlink !== 1n || identityOf(info) !== files[name])
      throw new Error(`${file} changed or was added after the history was checked; it and its folder were kept.`)
    await fs.promises.unlink(file)
  }
  await fs.promises.unlink(markerFile)
  await fs.promises.rmdir(dir)
  await syncDirectory(path.dirname(dir))
}

/**
 * @typedef {{ name: string, reason: string }} Kept
 * @typedef {{ removed: string[], kept: Kept[] }} Outcome
 */

/**
 * Removals an earlier run was stopped during: finished by their marker, or, without one, renamed
 * back to be examined afresh.
 * @param {string} root
 * @param {() => unknown} check
 * @param {Outcome} outcome
 */
async function finishLeftovers(root, check, { removed, kept }) {
  for (const name of (await fs.promises.readdir(root)).filter((n) => n.startsWith(REMOVING)).sort()) {
    const decided = path.join(root, name),
      original = path.join(root, name.slice(REMOVING.length)),
      entry = await lstat(decided)
    if (!entry || !entry.isDirectory() || entry.isSymbolicLink()) {
      kept.push({ name, reason: 'not a history folder' })
      continue
    }
    await check()
    if (await lstat(path.join(decided, MARKER))) {
      try {
        await removeDecided(decided)
        removed.push(name.slice(REMOVING.length))
      } catch (error) {
        kept.push({ name, reason: /** @type {Error} */ (error).message })
      }
    } else if (await lstat(original)) kept.push({ name, reason: `its original name is taken` })
    else {
      await fs.promises.rename(decided, original)
      await syncDirectory(root)
    }
  }
}

/**
 * The committed histories in `root`, oldest first; every other entry is kept, with the reason.
 * @param {string} root
 * @param {ClassifyHistory} classify
 * @param {() => unknown} check
 * @param {Kept[]} kept
 */
async function committedHistories(root, classify, check, kept) {
  /** @type {{ name: string, time: number }[]} */
  const committed = []
  for (const name of (await fs.promises.readdir(root)).sort()) {
    if (name.startsWith(REMOVING)) continue
    const dir = path.join(root, name),
      entry = await lstat(dir)
    if (!entry || !entry.isDirectory() || entry.isSymbolicLink()) {
      kept.push({ name, reason: 'not a history folder' })
      continue
    }
    await check()
    try {
      const state = await classify(dir, name)
      if (state.committed) committed.push({ name, time: state.time })
      else kept.push({ name, reason: 'not committed: it was rolled back or restored' })
    } catch (error) {
      kept.push({ name, reason: /** @type {Error} */ (error).message })
    }
  }
  return committed.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name))
}

/**
 * Renames one committed history aside, checks it again, marks it, checks the lease, then empties it.
 * A refusal keeps it (renamed back unless emptying had begun); a failed lease check stops everything.
 * @param {string} root
 * @param {string} name
 * @param {ClassifyHistory} classify
 * @param {() => unknown} check
 * @param {Outcome} outcome
 */
async function removeOne(root, name, classify, check, { removed, kept }) {
  const dir = path.join(root, name),
    decided = path.join(root, REMOVING + name)
  const putBack = async () => {
    await fs.promises.rm(path.join(decided, MARKER), { force: true })
    await fs.promises.rename(decided, dir)
    await syncDirectory(root)
  }
  await check()
  await fs.promises.rename(dir, decided)
  await syncDirectory(root)
  try {
    if (!(await classify(decided, name)).committed) throw new Error('it is no longer a committed history')
    await writeMarker(decided)
  } catch (error) {
    await putBack()
    kept.push({ name, reason: /** @type {Error} */ (error).message })
    return
  }
  try {
    await check()
  } catch (error) {
    await putBack()
    throw error
  }
  try {
    await removeDecided(decided)
    removed.push(name)
  } catch (error) {
    kept.push({ name: REMOVING + name, reason: /** @type {Error} */ (error).message })
  }
}

/**
 * Removes all but the newest `keep` committed histories in `root`. The caller holds the lock its
 * publications take, so no stage retires into `root` meanwhile. `check`, when given, runs before each
 * history is examined and before each is renamed and emptied; what it throws stops the removal (a lost
 * album lease, say), unlike a validator's refusal, which only keeps that history.
 * @param {string} root
 * @param {ClassifyHistory} classify
 * @param {{ keep?: number, check?: () => unknown }} [options]
 * @returns {Promise<Outcome>}
 */
async function pruneHistories(root, classify, { keep = 3, check = () => {} } = {}) {
  if (!Number.isInteger(keep) || keep < 0) throw new Error('The number of histories to keep must be a whole number.')
  /** @type {Outcome} */
  const outcome = { removed: [], kept: [] }
  const info = await lstat(root)
  if (!info) return outcome
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`${root} is not a history folder; it was kept.`)
  await finishLeftovers(root, check, outcome)
  const committed = await committedHistories(root, classify, check, outcome.kept)
  const newest = committed.splice(Math.max(0, committed.length - keep))
  for (const { name } of newest) outcome.kept.push({ name, reason: 'one of the newest committed' })
  for (const { name } of committed) await removeOne(root, name, classify, check, outcome)
  return outcome
}

module.exports = { historyUsage, pruneHistories, REMOVING, MARKER }
