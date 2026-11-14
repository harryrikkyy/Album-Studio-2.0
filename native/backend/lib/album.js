// album.js — reads a saved Album Studio project into the model the new interface uses.
//
// A project is a folder holding project.json (or, for old projects, a single .json file). Its
// photos and templates are referenced by folder ("tokens"); the ids inside it are derived from
// display names as the Electron app derived them when uniquely attributable:
//   photo     "img_" + sanitize(<folder display name> + "_" + <thumbnail file name>)
//   template  "tpl_" + sanitize(<template folder name> + "_" + <psd file name>)
// where sanitize() turns every non-alphanumeric character into "_", and a photo folder's display
// name is the master folder's name even when its _Thumbnails subfolder is what got loaded.

'use strict'

const fs = require('fs')
const path = require('path')
const { jpegSize } = require('./jpeg_size')
const { canonicalProject } = require('./project_lock')
const { readProjectSnapshot } = require('./project_transaction')
const { migrateProject, pageCount } = require('./project_domain')
const { prepareSourceAliases } = require('./source_roots')
const { listTemplates } = require('./templates')
const {
  sanitize,
  registryOf,
  assignAssetIds,
  referenceIndex,
  resolveReference,
  fileFromUrl,
  ensureSpreadIds,
} = require('./identity')

/**
 * @typedef {import('../../contracts/types').PersistedProject} PersistedProject
 * @typedef {import('../../contracts/types').SavedWorkspace} SavedWorkspace
 * @typedef {import('../../contracts/types').SavedPage} SavedPage
 * @typedef {import('../../contracts/types').SavedTemplate} SavedTemplate
 * @typedef {import('../../contracts/types').Photo} Photo
 * @typedef {import('../../contracts/types').Template} Template
 * A photo as identity assigned it, before the album adds its use.
 * @typedef {Omit<Photo, 'orient' | 'rotation' | 'usedOn'>} PhotoAsset
 */
/**
 * @template T
 * @typedef {{
 *   byId: Map<string, T>,
 *   byLegacy: Map<string, T[]>,
 *   aliases: Map<string, [string, IdentityAsset][]>,
 * }} ReferenceIndex
 */
/**
 * A spread once migrateProject and ensureSpreadIds have run: it has its id, and its template's counts are numbers.
 * @typedef {SavedTemplate & { h?: number | null, v?: number | null }} PageTemplate
 * @typedef {SavedPage & { id: string, template?: PageTemplate | null }} Page
 */
/**
 * The identity registry a project keeps in its workspace (identity.js reads and fills it).
 * @typedef {{ kind: string, path: string, canonicalPath?: string, aliases?: string[] }} IdentityRoot
 * @typedef {{
 *   kind: string,
 *   rootId: string,
 *   relativePath: string,
 *   legacyId: string,
 *   legacyAliases?: string[],
 * }} IdentityAsset
 * @typedef {{
 *   version: number,
 *   roots: Record<string, IdentityRoot>,
 *   assets: Record<string, IdentityAsset>,
 * }} IdentityRegistry
 */
/**
 * A saved reference or edit that could not be attributed to exactly one photo or template.
 * @typedef {{
 *   kind: string,
 *   id: string,
 *   reason: string,
 *   candidates: unknown,
 *   field?: string,
 *   n?: number,
 * }} IdentityConflict
 */
/**
 * What a saved reference resolved to: the asset, the id of one known but absent, or a conflict.
 * @template T
 * @typedef {{ asset?: T | null, id?: string, conflict?: IdentityConflict }} Resolution
 */
/**
 * What openAlbum has gathered by the time it builds the spreads.
 * @typedef {object} AlbumContext
 * @property {string} file
 * @property {string} folder
 * @property {SavedWorkspace} ws
 * @property {IdentityRegistry} registry
 * @property {Set<number>} legacyPositions
 * @property {PhotoAsset[]} assets
 * @property {Record<string, Photo>} photos
 * @property {Template[]} catalogue
 * @property {IdentityConflict[]} identityConflicts
 * @property {ReferenceIndex<PhotoAsset>} photoIndex
 * @property {ReferenceIndex<Template>} templateIndex
 * @property {Set<string>} blocked the old photo names whose references must stay unresolved
 */

const IMAGE_EXT = /\.(jpe?g|png|tiff?|webp|heic|heif)$/i
const RAW_PREF = /\.(tiff?|cr2|cr3|raw|nef|arw|dng|rw2|orf|raf|psd|psb)$/i

/**
 * @param {string} p
 */
async function exists(p) {
  try {
    await fs.promises.access(p)
    return true
  } catch (_) {
    return false
  }
}

/**
 * @param {string} dir
 */
async function readdirSafe(dir) {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true })
  } catch (_) {
    return []
  }
}

/**
 * Resolve a project path (folder or legacy .json) to its JSON file and folder.
 * @param {string} p
 */
async function locateProject(p) {
  const st = await fs.promises.stat(p).catch(() => null)
  if (!st) {
    try {
      return await canonicalProject(p)
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error
    }
    throw new Error(`No project at ${p}. The drive may be disconnected, or the project moved.`)
  }
  if (st.isDirectory()) {
    const file = path.join(p, 'project.json')
    if (!(await exists(file))) {
      try {
        return await canonicalProject(file)
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error
      }
      throw new Error(`${path.basename(p)} isn't an Album Studio project (no project.json).`)
    }
    return canonicalProject(file)
  }
  return canonicalProject(p)
}

/**
 * Photos of one source folder: thumbnails (from _Thumbnails when present), originals, and each
 * thumbnail's current pixel size. Directory stamps cannot prove member contents unchanged:
 * an in-place thumbnail edit must be observed on the next album read.
 * @param {string} master
 */
async function scanPhotoFolder(master) {
  const thumbDir = path.join(master, '_Thumbnails')
  return scanPhotoFolderUncached(master, thumbDir)
}

/**
 * @param {string} master
 * @param {string} thumbDir
 */
async function scanPhotoFolderUncached(master, thumbDir) {
  const display = path.basename(master)
  const hasThumbs = await exists(thumbDir)
  const masterEntries = (await readdirSafe(master)).filter((e) => e.isFile() && !e.name.startsWith('.'))
  // Originals by lower-case base name; RAW/TIFF preferred over a same-named JPEG, as getTrueFile does.
  const originals = new Map()
  for (const e of masterEntries) {
    const base = e.name.replace(/\.[^.]+$/, '').toLowerCase()
    const prev = originals.get(base)
    if (!prev || (!RAW_PREF.test(prev) && RAW_PREF.test(e.name))) originals.set(base, e.name)
  }
  const listed = hasThumbs
    ? (await readdirSafe(thumbDir)).filter((e) => e.isFile() && IMAGE_EXT.test(e.name) && !e.name.startsWith('.'))
    : masterEntries.filter((e) => IMAGE_EXT.test(e.name))
  const photos = await Promise.all(
    listed.map(async (e) => {
      const base = e.name.replace(/\.[^.]+$/, '')
      const orig = originals.get(base.toLowerCase())
      const thumb = path.join(hasThumbs ? thumbDir : master, e.name)
      const size = await jpegSize(thumb)
      return {
        id: 'img_' + sanitize(display + '_' + e.name),
        base,
        folder: master,
        thumb,
        original: orig ? path.join(master, orig) : null,
        width: size ? size.width : null,
        height: size ? size.height : null,
      }
    }),
  )
  photos.sort((a, b) => a.base.localeCompare(b.base, undefined, { numeric: true }))
  return { path: master, name: display, exists: await exists(master), hasThumbs, photos }
}

/**
 * @param {SavedTemplate} tpl
 * @param {Template | null} resolved
 */
async function templatePreview(tpl, resolved) {
  const fromSaved = fileFromUrl(tpl.url)
  if (fromSaved && (await exists(fromSaved))) return fromSaved
  if (!resolved) return null
  if (resolved.preview && (await exists(resolved.preview))) return resolved.preview
  const guess = path.join(resolved.sourceRoot, 'Thumbnails', String(tpl.name || '').replace(/\.psd$/i, '.jpg'))
  return (await exists(guess)) ? guess : null
}

/**
 * @param {string} folder
 * @param {number} n
 */
async function proofFor(folder, n) {
  const num = String(n).padStart(3, '0')
  for (const name of [`live_page_${num}.jpg`, `page_${num}.jpg`]) {
    const p = path.join(folder, 'proofs', 'pages', name)
    if (await exists(p)) return p
  }
  return null
}

/**
 * @param {string} file
 * @param {{ data?: PersistedProject }} options
 */
async function readAlbumData(file, options) {
  try {
    return options.data || (await readProjectSnapshot(file)).data
  } catch (e) {
    throw new Error(`${path.basename(file)} couldn't be read: ${/** @type {Error} */ (e).message}`)
  }
}

/**
 * Where the pages saved without an id sit, which must be noted before those pages are given ids.
 * @param {PersistedProject} data
 */
function legacyPagePositions(data) {
  return new Set(
    Object.entries(data.albumPages || {})
      .filter(([, page]) => !(/** @type {SavedPage} */ (page).id))
      .map(([n]) => Number(n)),
  )
}

/**
 * Moves one edit saved under an old photo name to the photo that name now means, if that's safe.
 * @param {SavedWorkspace} ws
 * @param {'imageRotations' | 'imagePlacements' | 'imageAdjustments'} key
 * @param {string} id
 * @param {IdentityRegistry} registry
 * @param {IdentityConflict[]} conflicts
 * @param {Set<string>} blocked
 */
function moveAliasEdit(ws, key, id, registry, conflicts, blocked) {
  const edits = /** @type {Record<string, unknown>} */ (ws[key])
  const matches = Object.entries(registry.assets).filter(
    ([, a]) => a.kind === 'photo' && (a.legacyId === id || (a.legacyAliases || []).includes(id)),
  )
  if (matches.length > 1) {
    conflicts.push({
      kind: 'photo',
      id,
      reason: 'ambiguous-adjustment',
      field: key,
      candidates: matches.map(([assetId]) => assetId),
    })
    return
  }
  if (!matches.length) return
  const [[target]] = matches
  if (edits[target] !== undefined && JSON.stringify(edits[target]) !== JSON.stringify(edits[id])) {
    blocked.add(id)
    conflicts.push({ kind: 'photo', id, reason: 'conflicting-alias-adjustment', field: key, candidates: [target] })
    return
  }
  edits[target] ??= edits[id]
  delete edits[id]
}

/**
 * Old per-photo adjustments cannot be assigned by an ambiguous display-name alias. Include absent
 * registry records in the check so removing a folder cannot transfer its edits. Returns the old
 * names whose references must stay unresolved.
 * @param {SavedWorkspace} ws
 * @param {IdentityRegistry} registry
 * @param {IdentityConflict[]} conflicts
 */
function moveAliasEdits(ws, registry, conflicts) {
  /** @type {Set<string>} */
  const blocked = new Set()
  for (const key of /** @type {const} */ (['imageRotations', 'imagePlacements', 'imageAdjustments']))
    for (const id of Object.keys(ws[key] || {}))
      if (!registry.assets[id]) moveAliasEdit(ws, key, id, registry, conflicts, blocked)
  return blocked
}

/**
 * Resolves a page's photo references, noting each photo's spreads and orientation.
 * @param {SavedPage} page
 * @param {number} n
 * @param {AlbumContext} album
 */
function placePhotos(page, n, album) {
  for (const p of page.photos || []) {
    const { asset, conflict, id } = album.blocked.has(p.id)
      ? {}
      : resolveReference(p, album.assets, 'photo', album.registry, album.photoIndex)
    if (conflict) album.identityConflicts.push({ ...conflict, n })
    if (asset) p.id = asset.id
    else if (id) p.id = id
    const ph = asset && album.photos[asset.id]
    if (ph) {
      ph.usedOn.push(n)
      if (p.orient) ph.orient = p.orient
    }
  }
}

/**
 * @param {Page} page
 * @param {number} n
 * @param {AlbumContext} album
 */
function pageTemplate(page, n, album) {
  const tpl = page.template
  /** @type {Resolution<Template>} */
  const resolution = tpl ? resolveReference(tpl, album.catalogue, 'template', album.registry, album.templateIndex) : {}
  if (resolution.conflict) album.identityConflicts.push({ ...resolution.conflict, n })
  const resolved = resolution.asset || null
  if (resolved) /** @type {PageTemplate} */ (tpl).id = resolved.id
  else if (resolution.id) /** @type {PageTemplate} */ (tpl).id = resolution.id
  return { tpl, resolved }
}

/**
 * @param {PageTemplate | null | undefined} tpl
 * @param {Template | null} resolved
 */
async function templateModel(tpl, resolved) {
  if (!tpl) return null
  return {
    id: tpl.id,
    name: tpl.name || null,
    h: tpl.h ?? null,
    v: tpl.v ?? null,
    file: resolved ? resolved.file : null,
    preview: await templatePreview(tpl, resolved),
  }
}

/**
 * @param {Page} page
 * @param {number} n
 * @param {AlbumContext} album
 */
async function spreadModel(page, n, album) {
  const { ws, folder, file, legacyPositions, photos } = album
  placePhotos(page, n, album)
  const ids = (page.photos || []).map((p) => p.id)
  const { tpl, resolved } = pageTemplate(page, n, album)
  return {
    id: page.id,
    n,
    photoIds: ids,
    missingPhotos: ids.filter((id) => !photos[id]).length,
    template: await templateModel(tpl, resolved),
    proof: await proofFor(folder, n),
    sheet: await require('./sheets').resolveSpreadSheet(ws, folder, legacyPositions.has(n) ? null : page.id, n, file),
    edited: Boolean((ws.pageOverlays || {})[n] || (ws.pageLayerEdits || {})[n] || (ws.pageBackgrounds || {})[n]),
  }
}

/**
 * The user's turn (0, 90, 180, 270, clockwise), and the orientation of a photo no spread
 * recorded: from the thumbnail's size and that turn.
 * @param {Photo} ph
 * @param {SavedWorkspace} ws
 */
function finishPhoto(ph, ws) {
  ph.rotation = (((Number((ws.imageRotations || {})[ph.id]) || 0) % 360) + 360) % 360
  ph.placement = (ws.imagePlacements || {})[ph.id] || null
  ph.adjust = (ws.imageAdjustments || {})[ph.id] || null
  if (ph.orient || !ph.width || !ph.height) return
  const quarter = ph.rotation === 90 || ph.rotation === 270
  const landscape = ph.width >= ph.height
  ph.orient = landscape !== quarter ? 'h' : 'v'
}

/**
 * @param {{path: string}} params  a project folder (or a legacy .json file)
 * @param {{ data?: PersistedProject }} [options]  the project as already read, in place of reading it
 */
async function openAlbum({ path: projectPath }, options = {}) {
  if (!projectPath) throw new Error('missing `path`')
  const { file, folder } = await locateProject(projectPath)
  const data = await readAlbumData(file, options)
  migrateProject(data)
  /** @type {SavedWorkspace} */
  const ws = data.workspace || data
  const registry = registryOf(data)
  const legacyPositions = legacyPagePositions(data)
  // Read-only opens derive repeatable legacy IDs; a subsequent atomic edit persists them.
  ensureSpreadIds(data, { seed: file })
  const pages = data.albumPages || {}
  const spreadCount = pageCount(data)

  // Photos: every folder in the project, in parallel.
  const folders = await Promise.all([...new Set(ws.imageTokens || [])].map(scanPhotoFolder))
  const sources = await prepareSourceAliases(
    folders.flatMap((f) => f.photos),
    'photo',
    registry,
  )
  const assets = assignAssetIds(sources.candidates, 'photo', registry)
  /** @type {Record<string, any>} */
  const photos = {}
  for (const p of assets) photos[p.id] = { ...p, orient: null, usedOn: [] }

  // Templates referenced by spreads → their PSD and preview.
  /** @type {IdentityConflict[]} */
  const identityConflicts = [...sources.conflicts]
  // The album model needs identities and paths, not every template's canvas size. Still
  // inventory the folders on each read; fitting/autofill request verified dimensions separately.
  const catalogue = await listTemplates(ws.templateTokens || [], registry, {
    dimensions: false,
    onConflict: (conflict) => identityConflicts.push(conflict),
  })
  const album = {
    file,
    folder,
    ws,
    registry,
    legacyPositions,
    assets,
    photos,
    catalogue,
    identityConflicts,
    photoIndex: referenceIndex(assets, 'photo', registry),
    templateIndex: referenceIndex(catalogue, 'template', registry),
    blocked: moveAliasEdits(ws, registry, identityConflicts),
  }

  const spreads = []
  for (let n = 1; n <= spreadCount; n++) {
    const page = pages[n] || pages[String(n)] || { photos: [], template: null }
    spreads.push(await spreadModel(/** @type {Page} */ (page), n, album))
  }
  for (const ph of Object.values(photos)) finishPhoto(ph, ws)

  const used = Object.values(photos).filter((p) => p.usedOn.length).length
  return {
    path: folder,
    file,
    name: path.basename(folder),
    savedAt: data.savedAt || null,
    outputFolder: ws.outputToken || null,
    photoFolders: folders.map(({ photos: list, ...f }) => ({ ...f, count: list.length })),
    templateCollections: (ws.templateTokens || []).map((d) => ({ path: d, name: path.basename(d) })),
    spreads,
    photos,
    pool: assets.map((/** @type {{ id: string }} */ p) => p.id),
    identityConflicts,
    stats: {
      spreads: spreadCount,
      photos: Object.keys(photos).length,
      used,
      planned: spreads.filter((s) => s.photoIds.length).length,
    },
  }
}

module.exports = { openAlbum, locateProject, sanitize }
