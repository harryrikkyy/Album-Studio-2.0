'use strict'

// Preloaded into every backend test process (`node --require`). It finds the bundled engine when
// the variables are unset (see bundled_engine.js), and when there is no engine to find it makes
// the tests that need one skip, with the reason, instead of fail. See skip_without_engine.js.

const { DIST, useBundledEngine } = require('./bundled_engine')
const { skipWhenEngineMissing } = require('./skip_without_engine')

const dist = process.env.ALBUM_STUDIO_ENGINE_DIST ?? DIST
const set = useBundledEngine(process.env, dist)
const isTestFile = process.argv[1]?.endsWith('.test.js')
if (set.ALBUM_STUDIO_PHOTOCRAFT_CLI && isTestFile && !process.env.ALBUM_STUDIO_ENGINE_QUIET)
  process.stderr.write(`# engine: ${set.ALBUM_STUDIO_PHOTOCRAFT_CLI}\n`)

const fs = require('fs')
const missing = ['ALBUM_STUDIO_PHOTOCRAFT_CLI', 'ALBUM_STUDIO_RENAME_CLI'].filter(
  (variable) => !process.env[variable] || !fs.existsSync(process.env[variable]),
)
if (missing.length) skipWhenEngineMissing()
