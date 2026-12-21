#!/usr/bin/env node
'use strict'

// prune-history.js — sizes an album's delivery and project histories and removes all but the
// newest few committed ones of each, with the checks the app makes before it trusts a history.
// Histories that are rolled back, edited or unknown stay, and the reason is printed. It takes the
// album's lease, so it refuses while Album Studio is editing, rendering or delivering that album.
//
//   npm run history:prune -- "<album folder>" [--keep 3] [--dry-run]
//
// --dry-run only measures. The engine's publication helper is found in native/dist, as the tests
// find it, unless ALBUM_STUDIO_RENAME_CLI names one.

const USAGE = 'Usage: npm run history:prune -- "<album folder>" [--keep 3] [--dry-run]'

/**
 * @param {string[]} argv
 * @returns {{ album: string, keep: number, dryRun: boolean }}
 */
function parse(argv) {
  let album = null,
    keep = 3,
    dryRun = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dry-run') dryRun = true
    else if (arg === '--keep') {
      const value = argv[++i]
      if (!/^\d+$/.test(value ?? '')) throw new Error(`--keep needs a whole number. ${USAGE}`)
      keep = Number(value)
    } else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}. ${USAGE}`)
    else if (album === null) album = arg
    else throw new Error(`Give one album folder. ${USAGE}`)
  }
  if (album === null) throw new Error(USAGE)
  return { album, keep, dryRun }
}

/** @param {number} bytes */
const size = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${bytes.toLocaleString('en-US')} bytes`)

/**
 * @param {{ label: string, bytes: number, files: number }[]} usage
 * @param {(line: string) => void} print
 */
function printUsage(usage, print) {
  for (const entry of usage) print(`  ${entry.label}: ${size(entry.bytes)} in ${entry.files} files`)
}

/**
 * @param {string[]} argv
 * @param {(line: string) => void} [print]
 */
async function main(argv, print = (line) => process.stdout.write(`${line}\n`)) {
  const options = parse(argv)
  require('../native/backend/test/helpers/bundled_engine').useBundledEngine(process.env)
  const { albumHistoryUsage, pruneAlbumHistory } = require('../native/backend/lib/history_storage')
  print('Before:')
  printUsage(await albumHistoryUsage(options.album), print)
  if (options.dryRun) return 0
  const result = await pruneAlbumHistory(options.album, { keep: options.keep })
  for (const [label, outcome] of [
    ['Project saves', result.project],
    ['Deliveries', result.delivery],
  ]) {
    print(`${label}: removed ${outcome.removed.length}, kept ${outcome.kept.length}`)
    for (const kept of outcome.kept) print(`  kept ${kept.name}: ${kept.reason}`)
  }
  print('After:')
  printUsage(await albumHistoryUsage(options.album), print)
  return 0
}

if (require.main === module)
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 1
    },
  )

module.exports = { parse, main }
