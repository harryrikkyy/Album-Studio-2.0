// history_storage.js — an album's delivery and project histories: their size, for Settings, and
// removal of all but the newest few, for the prune-history command. Removal takes the album's
// project lease, the one every edit, render and delivery takes, so it can't run while Album Studio
// is working on the album. Settings can't start removal until the pinned engine's contract has a
// method for it; `storage.usage` already reports caches by any id, so sizes need no change.

'use strict'

const fs = require('fs')
const path = require('path')
const { canonicalProject } = require('./project_lock')
const { deliverPaths } = require('./deliver')
const { outputFolder } = require('./sheets')
const { deliveryHistoryUsage, pruneDeliveryHistory } = require('./delivery_transaction')
const projectTransaction = require('./project_transaction')

const HISTORIES = [
  { id: 'delivery-history', label: 'Delivery history' },
  { id: 'project-history', label: 'Project save history' },
]

/**
 * The project file and the delivery paths of the album at `album`, as an export would use them.
 * @param {string} album
 */
async function albumHistoryPaths(album) {
  const { file, folder } = await canonicalProject(album)
  const data = JSON.parse(await fs.promises.readFile(file, 'utf8'))
  const ws = (data && data.workspace) || data || {}
  return { file, delivery: deliverPaths({ name: path.basename(folder) }, outputFolder(ws, folder)) }
}

/**
 * Delivery history lives in the album's output folder, which an album that was never rendered
 * doesn't have yet: then its history is empty.
 * @param {Record<string, string>} paths
 */
async function deliveryUsage(paths) {
  try {
    return await deliveryHistoryUsage(paths)
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return { bytes: 0, files: 0, histories: 0 }
    throw error
  }
}

/**
 * Sizes of the album's two histories, as album-scope entries for `storage.usage`.
 * @param {string} album
 */
async function albumHistoryUsage(album) {
  const { file, delivery } = await albumHistoryPaths(album)
  const [deliveries, saves] = await Promise.all([deliveryUsage(delivery), projectTransaction.projectHistoryUsage(file)])
  return [deliveries, saves].map((usage, i) => ({
    ...HISTORIES[i],
    scope: 'album',
    bytes: usage.bytes,
    files: usage.files,
  }))
}

/**
 * Removes all but the newest `keep` committed project saves, then deliveries, under the album's
 * lease. Histories that fail a check stay, with the reason; a lost lease stops the removal.
 * @param {string} album
 * @param {{ keep?: number }} [options]
 */
async function pruneAlbumHistory(album, { keep = 3 } = {}) {
  return require('./project').withProjectLease(
    album,
    async (/** @type {{ lease: import('./project_lock').ProjectLease }} */ { lease }) => {
      const { file, delivery } = await albumHistoryPaths(album)
      const assertOwned = () => lease.assertOwned()
      const project = await projectTransaction.pruneProjectHistory(file, { keep, assertOwned })
      await assertOwned()
      // An album that was never rendered has no output folder, and so no delivery history.
      const output = await fs.promises.lstat(delivery.sheets).catch((error) => {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null
        throw error
      })
      const deliveries = output
        ? await pruneDeliveryHistory(delivery, { albumFile: file, keep })
        : { removed: [], kept: [] }
      return { project, delivery: deliveries }
    },
    { kind: 'history removal' },
  )
}

module.exports = { HISTORIES, albumHistoryUsage, pruneAlbumHistory }
