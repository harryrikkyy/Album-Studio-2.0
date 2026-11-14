'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { bundleBins, findBundled, useBundledEngine, NO_ENGINE } = require('./helpers/bundled_engine')
const { isMissingEngine } = require('./helpers/skip_without_engine')

const PHOTOCRAFT = 'photocraft-cli'
const RENAME = 'album-studio-rename-exclusive'

/** A `dist` folder with the named bundles; each lists the binaries it holds, and its age in seconds. */
function dist(t, bundles) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundled-engine-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const [name, { has = [], age = 0 }] of Object.entries(bundles)) {
    const bin = path.join(root, name, 'Contents/Resources/bin')
    fs.mkdirSync(bin, { recursive: true })
    for (const file of has) fs.writeFileSync(path.join(bin, file), '#!/bin/sh\n', { mode: 0o755 })
    const when = new Date(Date.now() - age * 1000)
    fs.utimesSync(path.join(root, name), when, when)
  }
  fs.writeFileSync(path.join(root, 'Album Studio Latest.build.json'), '{}')
  return root
}
const names = (root, bins) => bins.map((b) => path.relative(root, b).split(path.sep)[0])

test('bundles are listed with Latest first and the rest newest first; a missing dist lists none', (t) => {
  const root = dist(t, {
    'Album Studio Old.app': { age: 5000 },
    'Album Studio Latest.app': { age: 9000 },
    'Album Studio New.app': { age: 10 },
  })
  assert.deepEqual(names(root, bundleBins(root)), [
    'Album Studio Latest.app',
    'Album Studio New.app',
    'Album Studio Old.app',
  ])
  assert.deepEqual(bundleBins(path.join(root, 'nowhere')), [])
})

test('a binary is taken from the first bundle that holds it', (t) => {
  const root = dist(t, {
    'Album Studio Latest.app': { has: [PHOTOCRAFT] },
    'Album Studio Quality.app': { has: [PHOTOCRAFT, RENAME] },
  })
  assert.equal(
    findBundled(PHOTOCRAFT, root),
    path.join(root, 'Album Studio Latest.app/Contents/Resources/bin', PHOTOCRAFT),
  )
  assert.equal(findBundled(RENAME, root), path.join(root, 'Album Studio Quality.app/Contents/Resources/bin', RENAME))
  assert.equal(findBundled('no-such-binary', root), null)
})

test('only unset or missing variables are filled in; one naming a real file is left alone', (t) => {
  const root = dist(t, { 'Album Studio Latest.app': { has: [PHOTOCRAFT, RENAME] } })
  const bin = path.join(root, 'Album Studio Latest.app/Contents/Resources/bin')
  const mine = path.join(root, 'my-engine')
  fs.writeFileSync(mine, '')
  const env = { ALBUM_STUDIO_PHOTOCRAFT_CLI: mine }
  assert.deepEqual(useBundledEngine(env, root), { ALBUM_STUDIO_RENAME_CLI: path.join(bin, RENAME) })
  assert.equal(env.ALBUM_STUDIO_PHOTOCRAFT_CLI, mine, 'an engine the developer chose wins')
  const stale = { ALBUM_STUDIO_PHOTOCRAFT_CLI: '/gone/photocraft-cli', ALBUM_STUDIO_RENAME_CLI: '/gone/rename' }
  assert.deepEqual(useBundledEngine(stale, root), {
    ALBUM_STUDIO_PHOTOCRAFT_CLI: path.join(bin, PHOTOCRAFT),
    ALBUM_STUDIO_RENAME_CLI: path.join(bin, RENAME),
  })
  assert.deepEqual(useBundledEngine({}, path.join(root, 'nowhere')), {}, 'no engine anywhere sets nothing')
})

test('the skip reason says how to get an engine', () => {
  assert.match(NO_ENGINE, /native\/dist/)
  assert.match(NO_ENGINE, /ALBUM_STUDIO_PHOTOCRAFT_CLI/)
  assert.match(NO_ENGINE, /ALBUM_STUDIO_RENAME_CLI/)
})

test('a failure to start the engine or the helper is recognised, however deeply it is wrapped', () => {
  const spawnError = (file) =>
    Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT', syscall: `spawn ${file}`, path: file })
  assert.equal(isMissingEngine(spawnError('/x/photocraft-cli')), true)
  assert.equal(isMissingEngine(spawnError('/x/album-studio-rename-exclusive')), true)
  assert.equal(isMissingEngine(new Error('publish failed', { cause: spawnError('/x/photocraft-cli') })), true)
  assert.equal(
    isMissingEngine(spawnError('/usr/bin/pdftoppm')),
    false,
    'another program being absent is a real failure',
  )
  assert.equal(
    isMissingEngine(Object.assign(new Error('open /x/photocraft-cli ENOENT'), { code: 'ENOENT', syscall: 'open' })),
    false,
  )
  assert.equal(isMissingEngine(new Error('photocraft-cli crashed')), false)
  const said =
    'The atomic publication helper is missing (looked for /x/album-studio-rename-exclusive). Rebuild the engine.'
  assert.equal(isMissingEngine(new Error(said)), true, 'the backend’s own message for it')
  assert.equal(
    isMissingEngine(Object.assign(new Error('wrapped'), { code: 'PRIVATE_STAGE_PRESERVED', cause: new Error(said) })),
    true,
  )
  assert.equal(
    isMissingEngine(
      Object.assign(new Error('did not match /exists/'), { code: 'ERR_ASSERTION', actual: new Error(said) }),
    ),
    true,
    'an assertion that got that error instead of the one it expected',
  )
  assert.equal(
    isMissingEngine(Object.assign(new Error('mismatch'), { code: 'ERR_ASSERTION', actual: 'something else' })),
    false,
  )
  assert.equal(isMissingEngine(null), false)
})

/** Run a tiny test file under the preload with no engine anywhere, and read the runner's totals. */
function runWithoutEngine(t, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'no-engine-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'sample.test.js')
  fs.writeFileSync(
    file,
    `'use strict'\nconst test = require('node:test')\nconst assert = require('node:assert/strict')\n${body}`,
  )
  const env = { ...process.env, ALBUM_STUDIO_ENGINE_DIST: path.join(root, 'empty-dist') }
  delete env.ALBUM_STUDIO_PHOTOCRAFT_CLI
  delete env.ALBUM_STUDIO_RENAME_CLI
  delete env.NODE_TEST_CONTEXT // this runner must not think it is a child of ours
  const run = spawnSync(
    process.execPath,
    ['--test', '--require', path.join(__dirname, 'helpers/engine_env.js'), file],
    { env, encoding: 'utf8' },
  )
  const count = (name) => Number(new RegExp(`^# ${name} (\\d+)`, 'm').exec(run.stdout)?.[1])
  return { pass: count('pass'), fail: count('fail'), skipped: count('skipped'), out: run.stdout }
}

test('with no engine, a test that cannot start one, or fails for want of one, is skipped with the reason', (t) => {
  const run = runWithoutEngine(
    t,
    `const { execFileSync } = require('node:child_process')
test('needs the helper', () => { execFileSync('/definitely/missing/album-studio-rename-exclusive') })
test('needs the engine in a subtest', async (t) => {
  await t.test('inner', () => { execFileSync('/definitely/missing/photocraft-cli') })
})
test('is simply wrong', () => { assert.equal(1, 2) })
test('is fine', () => {})
`,
  )
  assert.deepEqual(
    [run.pass, run.fail, run.skipped],
    [2, 0, 3],
    'the helper test, the subtest and the failing one are skipped; the fine one and the parent pass',
  )
  assert.match(run.out, /failed without it: Expected values to be strictly equal/, 'what failed is still said')
  assert.match(run.out, /PhotoCraft engine not found/)
})
