// Print sheets belong to a persistent spread, independent of delivery page numbering.
'use strict'

const fs = require('fs')
const path = require('path')
const { contentVerified } = require('./inputs')
const { readProjectSnapshot } = require('./project_transaction')
const { assertFilesSettled } = require('./file_publication')
/** @typedef {import('../../contracts/runtime').RecoverableError} RecoverableError */
/**
 * A spread's sheet, as the render record keeps it or as the project adopted it from numbered files.
 * @typedef {{
 *   path: string,
 *   outputFolder?: string,
 *   hash?: string | null,
 *   sheet?: unknown,
 *   sheetDigest?: string | null,
 *   unverified?: boolean,
 *   adopted?: boolean,
 *   legacyPosition?: number,
 *   [field: string]: unknown,
 * }} SheetRecord
 */
/** @typedef {{ version?: number, albumFile?: string, spreads?: Record<string, SheetRecord> }} RenderCache */
/** @typedef {{ outputToken?: string | null, sheetOwnership?: Record<string, SheetRecord> }} SheetWorkspace */
/**
 * @typedef {SheetWorkspace & {
 *   workspace?: SheetWorkspace,
 *   albumPages?: Record<string, { id?: string | null } | null | undefined>,
 * }} SheetProject
 */
/**
 * @param {SheetRecord | null | undefined} record
 * @returns {record is SheetRecord}
 */
const verifiedSheetRecord = (record) =>
  !!(
    contentVerified(record) &&
    !(/** @type {SheetRecord} */ (record).unverified) &&
    /^[a-f0-9]{64}$/.test(/** @type {SheetRecord} */ (record).sheetDigest || '')
  )

/** @param {SheetProject} data */
const workspace = (data) => data.workspace || data
/**
 * @param {SheetWorkspace} ws
 * @param {string} albumFolder
 */
const outputFolder = (ws, albumFolder) => ws.outputToken || path.join(albumFolder, 'exports')
/** @param {string} output */
const renderCachePath = (output) => path.join(output, '.album-studio', 'render-cache.json')
/**
 * @param {string} output
 * @param {unknown} id
 */
const canonicalSheetPath = (output, id) => {
  if (typeof id !== 'string' || !/^spread_[a-zA-Z0-9_-]+$/.test(id))
    throw new Error('This spread has an invalid identity. Recover the album before rendering.')
  return path.join(output, '.album-studio', 'sheets', `${id}.psd`)
}
/** @param {string} file */
const isFile = async (file) =>
  fs.promises.stat(file).then(
    (s) => s.isFile(),
    () => false,
  )
/**
 * @param {string} folder
 * @param {unknown} file
 */
const inside = (folder, file) => {
  if (typeof file !== 'string') return false
  const rel = path.relative(folder, file)
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

/** @param {string} output @param {{ albumFile?: string }} [options] */
async function readRenderCacheSnapshot(output, { albumFile } = {}) {
  await assertFilesSettled(output)
  await assertFilesSettled(path.join(output, '.album-studio', 'sheets'))
  let data, revision
  try {
    ;({ data, revision } = await readProjectSnapshot(renderCachePath(output)))
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The render record is not an object.')
    if (data.albumFile !== undefined && (typeof data.albumFile !== 'string' || !path.isAbsolute(data.albumFile)))
      throw new Error('The render record has an invalid project association.')
    if (data.version === 2 && (!data.spreads || typeof data.spreads !== 'object' || Array.isArray(data.spreads)))
      throw new Error('The render record has invalid spread entries.')
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return { data: {}, revision: null }
    throw new Error(
      `The rendered-sheet record ${renderCachePath(output)} could not be verified: ` +
        `${/** @type {Error} */ (error).message} Its existing bytes were preserved.`,
    )
  }
  if (albumFile && data.albumFile !== undefined) {
    const owner = await fs.promises.realpath(data.albumFile).catch(() => path.resolve(data.albumFile))
    const requested = await fs.promises.realpath(albumFile)
    if (owner !== requested) {
      /** @type {RecoverableError} */
      const error = new Error(
        `The rendered-sheet folder is associated with another project at ${data.albumFile}. ` +
          'Preserve its files and choose a separate print-sheet folder for this project.',
      )
      error.code = 'OUTPUT_OWNED_BY_OTHER'
      throw error
    }
  }
  return { data, revision }
}

/**
 * @param {string} output
 * @param {{ albumFile?: string }} [options]
 */
async function readRenderCache(output, options) {
  return (await readRenderCacheSnapshot(output, options)).data
}

/**
 * Freeze old numbered-file ownership before the first structural edit; never move open files.
 * @param {SheetProject} data
 * @param {string} albumFolder
 */
async function adoptLegacySheets(data, albumFolder) {
  const ws = workspace(data)
  if (ws.sheetOwnership !== undefined) return ws.sheetOwnership
  /** @type {Record<string, SheetRecord>} */
  const ownership = {}
  const output = outputFolder(ws, albumFolder)
  const cache = await readRenderCache(output)
  for (const [n, page] of Object.entries(data.albumPages || {})) {
    if (!page || !page.id) continue
    const file = path.join(output, `Page_${String(Number(n)).padStart(3, '0')}.psd`)
    if (!(await isFile(file))) continue
    const old = cache[n]
    ownership[page.id] = {
      path: file,
      outputFolder: output,
      hash: typeof old === 'string' ? old : (old && old.hash) || null,
      sheet: old && typeof old === 'object' ? old.sheet || null : null,
      sheetDigest: old && typeof old === 'object' ? old.sheetDigest || null : null,
      // A file without a verified render record may contain irreplaceable manual work.
      unverified: !verifiedSheetRecord(old),
      adopted: true,
      legacyPosition: Number(n),
    }
  }
  ws.sheetOwnership = ownership
  return ownership
}

/**
 * The record is owned by this spread in the CURRENT output folder; unrelated files stay unowned.
 * @param {SheetWorkspace} ws
 * @param {string} albumFolder
 * @param {string | null | undefined} id
 * @param {RenderCache | null} [cache]
 * @returns {Promise<SheetRecord | null>}
 */
async function ownedSheetRecord(ws, albumFolder, id, cache) {
  if (!id) return null
  const output = outputFolder(ws, albumFolder)
  const records = cache || (await readRenderCache(output))
  const record = (records.version === 2 && records.spreads && records.spreads[id]) || (ws.sheetOwnership || {})[id]
  if (
    !record ||
    !inside(output, record.path) ||
    (record.outputFolder && path.resolve(record.outputFolder) !== path.resolve(output))
  )
    return null
  return record
}

/**
 * @param {SheetWorkspace} ws
 * @param {string} albumFolder
 * @param {string | null | undefined} id
 * @param {number} n
 * @param {string} albumFile
 */
async function resolveSpreadSheet(ws, albumFolder, id, n, albumFile) {
  try {
    await readRenderCache(outputFolder(ws, albumFolder), { albumFile })
  } catch (error) {
    if (/** @type {RecoverableError} */ (error).code === 'OUTPUT_OWNED_BY_OTHER') return null
    throw error
  }
  const record = await ownedSheetRecord(ws, albumFolder, id)
  if (record) return (await isFile(record.path)) ? record.path : null
  if (!id && ws.sheetOwnership === undefined) {
    const file = path.join(outputFolder(ws, albumFolder), `Page_${String(n).padStart(3, '0')}.psd`)
    return (await isFile(file)) ? file : null
  }
  return null
}

module.exports = {
  adoptLegacySheets,
  canonicalSheetPath,
  outputFolder,
  ownedSheetRecord,
  readRenderCache,
  readRenderCacheSnapshot,
  renderCachePath,
  resolveSpreadSheet,
  verifiedSheetRecord,
}
