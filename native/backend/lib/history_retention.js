// history_retention.js — the size of a retained-history folder, and removal of all but its newest
// committed histories. Delivery and project publication retire every finished stage into a history
// folder and never delete it themselves (each holds the files a publication replaced). Removal is
// asked for, never automatic, and keeps every history that isn't provably a committed, unmodified one.
//
// A history to remove is first checked by its owner's validator, then renamed to `.removing-<name>`
// in the same folder (the point after which it will go), checked again there, and only then emptied
// and removed. A removal interrupted part way leaves a `.removing-` folder, which the next removal
// finishes: its history had already been validated twice.

'use strict'

const fs = require('fs')
const path = require('path')

const REMOVING = '.removing-'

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

/**
 * Empties and removes a history already decided on. Only regular files with one link are removed;
 * anything else stops the removal and stays.
 * @param {string} dir
 */
async function removeDecided(dir) {
  for (const name of await fs.promises.readdir(dir)) {
    const file = path.join(dir, name),
      info = await fs.promises.lstat(file)
    if (!info.isFile() || info.nlink !== 1)
      throw new Error(`${file} is not a plain file of this history; it and its folder were kept.`)
    await fs.promises.unlink(file)
  }
  await fs.promises.rmdir(dir)
  await syncDirectory(path.dirname(dir))
}

/**
 * Removes all but the newest `keep` committed histories in `root`. The caller holds the lock its
 * publications take, so no stage retires into `root` meanwhile. `check`, when given, runs before each
 * history is examined and before each is removed; what it throws stops the removal (a lost album
 * lease, say), unlike a validator's refusal, which only keeps that history.
 * @param {string} root
 * @param {ClassifyHistory} classify
 * @param {{ keep?: number, check?: () => unknown }} [options]
 * @returns {Promise<{ removed: string[], kept: { name: string, reason: string }[] }>}
 */
async function pruneHistories(root, classify, { keep = 3, check = () => {} } = {}) {
  if (!Number.isInteger(keep) || keep < 0) throw new Error('The number of histories to keep must be a whole number.')
  /** @type {string[]} */
  const removed = []
  /** @type {{ name: string, reason: string }[]} */
  const kept = []
  const info = await lstat(root)
  if (!info) return { removed, kept }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`${root} is not a history folder; it was kept.`)
  const names = (await fs.promises.readdir(root)).sort()
  // Finish removals an earlier run decided on and was stopped during.
  for (const name of names.filter((n) => n.startsWith(REMOVING))) {
    await check()
    await removeDecided(path.join(root, name))
    removed.push(name.slice(REMOVING.length))
  }
  /** @type {{ name: string, time: number }[]} */
  const committed = []
  for (const name of names.filter((n) => !n.startsWith(REMOVING))) {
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
  committed.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name))
  const newest = committed.splice(Math.max(0, committed.length - keep))
  for (const { name } of newest) kept.push({ name, reason: 'one of the newest committed' })
  for (const { name } of committed) {
    const dir = path.join(root, name),
      decided = path.join(root, REMOVING + name)
    await check()
    await fs.promises.rename(dir, decided)
    await syncDirectory(root)
    try {
      if (!(await classify(decided, name)).committed) throw new Error('it is no longer a committed history')
    } catch (error) {
      await fs.promises.rename(decided, dir)
      await syncDirectory(root)
      kept.push({ name, reason: /** @type {Error} */ (error).message })
      continue
    }
    await removeDecided(decided)
    removed.push(name)
  }
  return { removed, kept }
}

module.exports = { historyUsage, pruneHistories, REMOVING }
