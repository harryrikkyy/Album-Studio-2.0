'use strict'

// bundled_engine.js — finds the PhotoCraft engine a development checkout has already built, so the
// tests that drive it run with a plain `npm test`. The variables ALBUM_STUDIO_PHOTOCRAFT_CLI and
// ALBUM_STUDIO_RENAME_CLI still win when they name a file that exists; only a missing one is filled
// in, from the app bundles in native/dist ("Album Studio Latest.app" first, then the others, newest
// first). With no engine anywhere, nothing is set and the engine-bound tests skip with a message
// that says how to get one. CI builds its engine and sets both variables, and rejects any skip.

const fs = require('fs')
const path = require('path')

const DIST = path.join(__dirname, '../../../dist')
const PREFERRED = 'Album Studio Latest.app'
const BINARIES = { photocraft: 'photocraft-cli', rename: 'album-studio-rename-exclusive' }

/** The `Contents/Resources/bin` folder of every app bundle in `dist`, the preferred one first. */
function bundleBins(dist) {
  let names
  try {
    names = fs.readdirSync(dist).filter((n) => n.endsWith('.app'))
  } catch {
    return []
  }
  const modified = (n) => {
    try {
      return fs.statSync(path.join(dist, n)).mtimeMs
    } catch {
      return 0
    }
  }
  names.sort((a, b) => (a === PREFERRED ? -1 : b === PREFERRED ? 1 : modified(b) - modified(a)))
  return names.map((n) => path.join(dist, n, 'Contents/Resources/bin'))
}

/** The first bundled copy of `binary`, or null. */
function findBundled(binary, dist = DIST) {
  for (const bin of bundleBins(dist)) {
    const candidate = path.join(bin, binary)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

/**
 * Fill in the engine variables that are unset (or name a missing file) from the bundled engine.
 * Returns what it set, as `{ ALBUM_STUDIO_PHOTOCRAFT_CLI?: string, ALBUM_STUDIO_RENAME_CLI?: string }`.
 */
function useBundledEngine(env = process.env, dist = DIST) {
  const set = {}
  for (const [variable, binary] of [
    ['ALBUM_STUDIO_PHOTOCRAFT_CLI', BINARIES.photocraft],
    ['ALBUM_STUDIO_RENAME_CLI', BINARIES.rename],
  ]) {
    if (env[variable] && fs.existsSync(env[variable])) continue
    const found = findBundled(binary, dist)
    if (found) set[variable] = env[variable] = found
  }
  return set
}

/** Why an engine-bound test is skipped, said the same way everywhere. */
const NO_ENGINE =
  'PhotoCraft engine not found: build one into native/dist (docs/DEVELOPMENT.md) or set ' +
  'ALBUM_STUDIO_PHOTOCRAFT_CLI and ALBUM_STUDIO_RENAME_CLI'

module.exports = { bundleBins, findBundled, useBundledEngine, NO_ENGINE, DIST }
