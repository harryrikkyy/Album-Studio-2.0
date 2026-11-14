// Filesystem adapter for identity's pure registry rules. Physical aliases can share a new
// identity; separately saved identities remain distinct and require an explicit choice.
'use strict'
const fs = require('fs')
const path = require('path')
const { rootFor } = require('./identity')
/**
 * @typedef {import('./identity').AssetKind} AssetKind
 * @typedef {import('./identity').AssetCandidate} AssetCandidate
 * @typedef {import('./identity').IdentityRoot} IdentityRoot
 * @typedef {import('./identity').IdentityRegistry} IdentityRegistry
 * @typedef {[id: string, root: IdentityRoot]} SavedRoot
 * @typedef {{ id: string, real: string, aliases: string[] }} ChosenRoot
 */

/**
 * @param {string} folder
 */
async function canonical(folder) {
  try {
    return await fs.promises.realpath(folder)
  } catch (error) {
    if (
      /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ||
      /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOTDIR'
    )
      return null
    throw error
  }
}
/**
 * Each physical folder behind the candidates, with the chosen folders that lead to it, as first seen.
 * @param {AssetCandidate[]} candidates
 * @returns {Promise<Map<string, string[]>>}
 */
async function realFolders(candidates) {
  const logicalRoots = [
      ...new Set(candidates.map((a) => path.resolve(/** @type {string} */ (a.folder || a.sourceRoot)))),
    ],
    groups = new Map()
  for (const folder of logicalRoots) {
    const real = await canonical(folder)
    if (!real) continue
    if (!groups.has(real)) groups.set(real, [])
    groups.get(real).push(folder)
  }
  return groups
}
/**
 * The saved roots of this kind, by the physical folder each one is in.
 * @param {IdentityRegistry} registry
 * @param {AssetKind} kind
 * @returns {Promise<Map<string, SavedRoot[]>>}
 */
async function savedRoots(registry, kind) {
  const saved = new Map()
  for (const [id, root] of Object.entries(registry.roots)) {
    if (root.kind !== kind) continue
    const real = root.canonicalPath || (await canonical(root.path))
    if (!real) continue
    if (!saved.has(real)) saved.set(real, [])
    saved.get(real).push([id, root])
  }
  return saved
}
/**
 * The root a chosen folder belongs to, new if nothing is saved there; null when the choice is the user's.
 * @param {string} folder
 * @param {SavedRoot[]} saved
 * @param {IdentityRegistry} registry
 * @param {AssetKind} kind
 * @param {string} real
 */
function rootOf(folder, saved, registry, kind, real) {
  const exact = saved.filter(([, root]) => path.resolve(root.path) === folder || (root.aliases || []).includes(folder))
  if (exact.length === 1) return exact[0][0]
  if (!exact.length && saved.length === 1) return saved[0][0]
  return saved.length ? null : rootFor(registry, kind, real)
}
/**
 * Settles one physical folder: fills `chosen`, saves its aliases, and returns the conflict if it has one.
 * @param {string} real
 * @param {string[]} folders
 * @param {SavedRoot[]} saved
 * @param {IdentityRegistry} registry
 * @param {AssetKind} kind
 * @param {Map<string, ChosenRoot>} chosen
 */
function chooseRoots(real, folders, saved, registry, kind, chosen) {
  const selected = new Set()
  let undecided = false
  for (const folder of folders) {
    const id = rootOf(folder, saved, registry, kind, real)
    if (id === null) {
      undecided = true
      continue
    }
    chosen.set(folder, { id, real, aliases: folders })
    selected.add(id)
  }
  if (saved.length <= 1) {
    const id = selected.values().next().value
    if (id) {
      const root = registry.roots[id]
      root.canonicalPath = real
      root.aliases = [...new Set([...(root.aliases || []), root.path, real, ...folders])]
    }
  }
  if (selected.size <= 1 && !undecided) return null
  return {
    kind,
    id: saved[0][0],
    reason: 'physical-source-alias',
    candidates: saved.map(([id]) => id),
    field: 'sourceRoots',
  }
}
/**
 * The candidate with its root and every path its file may be under; nothing if its folder wasn't settled.
 * @template {AssetCandidate} T
 * @param {T} a
 * @param {AssetKind} kind
 * @param {Map<string, ChosenRoot>} chosen
 * @param {IdentityRegistry} registry
 */
function located(a, kind, chosen, registry) {
  const logical = path.resolve(/** @type {string} */ (a.folder || a.sourceRoot)),
    root = chosen.get(logical)
  if (!root) return []
  const file = /** @type {string} */ (kind === 'photo' ? a.thumb : a.file),
    relative = path.relative(logical, path.resolve(file)),
    folders = [...root.aliases, ...(registry.roots[root.id].aliases || [])]
  return [
    {
      ...a,
      identityRootId: root.id,
      canonicalRoot: root.real,
      locatorAliases: [
        ...new Set([file, path.join(root.real, relative), ...folders.map((folder) => path.join(folder, relative))]),
      ],
    },
  ]
}
/**
 * @template {AssetCandidate} T
 * @param {T[]} candidates
 * @param {AssetKind} kind
 * @param {IdentityRegistry} registry
 */
async function prepareSourceAliases(candidates, kind, registry) {
  const groups = await realFolders(candidates),
    savedByCanonical = await savedRoots(registry, kind),
    chosen = new Map(),
    conflicts = []
  for (const [real, folders] of groups) {
    const conflict = chooseRoots(real, folders, savedByCanonical.get(real) || [], registry, kind, chosen)
    if (conflict) conflicts.push(conflict)
  }
  return { candidates: candidates.flatMap((a) => located(a, kind, chosen, registry)), conflicts }
}
module.exports = { prepareSourceAliases }
