'use strict'

// An album's delivery and project histories, sized for Settings and removed under its lease.

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { makeProject } = require('./fixtures')
const { deliverPaths } = require('../lib/deliver')
const { publishDelivery } = require('../lib/delivery_transaction')
const { saveProject } = require('../lib/project_transaction')
const { acquireProjectLease } = require('../lib/project_lock')
const { albumHistoryUsage, pruneAlbumHistory } = require('../lib/history_storage')

const revision = (/** @type {Buffer} */ bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const owned = { assertOwned: async () => {} }

/** A fixture album, saved `saves` times and delivered `deliveries` times. */
async function album(t, { saves = 0, deliveries = 0, rendered = true } = {}) {
  const made = makeProject()
  t.after(() => fs.rmSync(made.root, { recursive: true, force: true }))
  const file = path.join(made.proj, 'project.json')
  if (!rendered) fs.rmSync(path.join(made.root, 'out'), { recursive: true })
  /** Each history's name, oldest first. */
  const order = { saves: /** @type {string[]} */ ([]), deliveries: /** @type {string[]} */ ([]) }
  for (let round = 1; round <= saves; round++) {
    const data = { ...JSON.parse(fs.readFileSync(file, 'utf8')), savedAt: `2026-12-0${round}T00:00:00.000Z` }
    const saved = await saveProject(file, data, revision(fs.readFileSync(file)), owned)
    const seconds = 1_700_000_000 + round * 60
    fs.utimesSync(path.join(saved.historyPath, 'commit.json'), seconds, seconds)
    order.saves.push(path.basename(saved.historyPath))
  }
  const paths = deliverPaths({ name: 'Album' }, path.join(made.root, 'out'))
  const metadata = path.join(paths.sheets, '.album-studio')
  for (const folder of [metadata, paths.high, paths.low]) if (deliveries) fs.mkdirSync(folder, { recursive: true })
  const targets = [path.join(paths.high, 'Page_001.jpg'), path.join(paths.low, 'Page_001.jpg'), paths.pdf]
  let cache = { version: 2, albumFile: file, spreads: {} }
  for (let round = 0; round < deliveries; round++) {
    const stage = fs.mkdtempSync(path.join(metadata, 'delivery-'))
    const files = targets.map((target, i) => ({ target, source: path.join(stage, `prepared-${i}`) }))
    for (const f of files) fs.writeFileSync(f.source, crypto.randomBytes(4096))
    const makeCache = (/** @type {any[]} */ records) => ({
      version: 2,
      albumFile: file,
      generation: 'next',
      spreads: {
        first: {
          n: 1,
          high: { path: targets[0], stamp: records[0].stamp },
          low: { path: targets[1], stamp: records[1].stamp },
        },
      },
      pdf: { path: paths.pdf, stamp: records[2].stamp },
    })
    await publishDelivery(files, cache, stage, { paths, albumFile: file, makeCache })
    cache = JSON.parse(fs.readFileSync(paths.cache, 'utf8'))
    const seconds = 1_700_000_000 + round * 60
    fs.utimesSync(path.join(metadata, 'delivery-history', path.basename(stage), 'journal.json'), seconds, seconds)
    order.deliveries.push(path.basename(stage))
  }
  return {
    ...made,
    ...order,
    file,
    deliveryRoot: path.join(metadata, 'delivery-history'),
    projectRoot: path.join(
      made.proj,
      fs.readdirSync(made.proj).find((name) => /^\.album-studio-project-state-[a-f0-9]+$/.test(name)) ?? 'none',
      'history',
    ),
  }
}

/**
 * The one entry of `folder` whose name matches, such as the project's state folder or lock.
 * @param {string} folder
 * @param {RegExp} pattern
 */
const hidden = (folder, pattern) => {
  const found = fs.readdirSync(folder).filter((name) => pattern.test(name))
  assert.equal(found.length, 1, found.join())
  return found[0]
}

/** @param {string} root */
const names = (root) => (fs.existsSync(root) ? fs.readdirSync(root).sort() : [])

test('sizes: an album with neither history reports two empty entries', async (t) => {
  const a = await album(t, { rendered: false })
  assert.deepEqual(await albumHistoryUsage(a.proj), [
    { id: 'delivery-history', label: 'Delivery history', scope: 'album', bytes: 0, files: 0 },
    { id: 'project-history', label: 'Project save history', scope: 'album', bytes: 0, files: 0 },
  ])
})

test('sizes: each history reports its own bytes and files', async (t) => {
  const a = await album(t, { saves: 2, deliveries: 2 })
  const [deliveries, saves] = await albumHistoryUsage(a.proj)
  assert.equal(deliveries.id, 'delivery-history')
  assert.equal(saves.id, 'project-history')
  // Each delivery history holds the three 4 KiB files it replaced or published, and its records.
  assert.ok(deliveries.bytes > 2 * 3 * 4096, `${deliveries.bytes}`)
  assert.ok(deliveries.files >= 2 * 4, `${deliveries.files}`)
  assert.ok(saves.bytes > 0 && saves.files >= 2, `${saves.files}`)
  assert.equal(names(a.deliveryRoot).length, 2)
  assert.equal(names(a.projectRoot).length, 2)
})

test('removal: keeps the newest three of each history and reports both', async (t) => {
  const a = await album(t, { saves: 5, deliveries: 5 })
  assert.equal(names(a.deliveryRoot).length, 5)
  assert.equal(names(a.projectRoot).length, 5)
  const before = await albumHistoryUsage(a.proj)
  const result = await pruneAlbumHistory(a.proj)
  assert.deepEqual(result.project.removed.sort(), a.saves.slice(0, 2).sort())
  assert.deepEqual(result.delivery.removed.sort(), a.deliveries.slice(0, 2).sort())
  for (const [outcome, newest] of [
    [result.project, a.saves.slice(2)],
    [result.delivery, a.deliveries.slice(2)],
  ])
    assert.deepEqual(
      outcome.kept.map((/** @type {{ name: string, reason: string }} */ k) => [k.name, k.reason]).sort(),
      newest.map((name) => [name, 'one of the newest committed']).sort(),
    )
  assert.deepEqual(names(a.projectRoot), a.saves.slice(2).sort())
  assert.deepEqual(names(a.deliveryRoot), a.deliveries.slice(2).sort())
  const [deliveries, saves] = await albumHistoryUsage(a.proj)
  assert.ok(deliveries.bytes > 3 * 3 * 4096 && deliveries.bytes < before[0].bytes)
  assert.ok(saves.bytes > 0 && saves.bytes < before[1].bytes)
  const again = await pruneAlbumHistory(a.proj, { keep: 1 })
  assert.deepEqual([again.project.removed.length, again.delivery.removed.length], [2, 2])
})

test('removal: an album that was never rendered removes project saves only', async (t) => {
  const a = await album(t, { saves: 4, rendered: false })
  const result = await pruneAlbumHistory(a.proj)
  assert.deepEqual(result.project.removed, a.saves.slice(0, 1))
  assert.deepEqual(result.delivery, { removed: [], kept: [] })
  assert.equal(fs.existsSync(path.join(a.root, 'out')), false, 'no output folder is made')
})

test('removal: refused while another operation holds the album, and nothing is removed', async (t) => {
  const a = await album(t, { saves: 5, deliveries: 5 })
  const lease = await acquireProjectLease(a.proj, { kind: 'export' })
  try {
    await assert.rejects(pruneAlbumHistory(a.proj), /busy in another export operation/)
  } finally {
    await lease.release()
  }
  assert.equal(names(a.deliveryRoot).length, 5)
  assert.equal(names(a.projectRoot).length, 5)
})

test('removal: a lease lost after the project saves stops it before deliveries are touched', async (t) => {
  const a = await album(t, { saves: 5, deliveries: 5 })
  const transaction = require('../lib/project_transaction')
  const prune = transaction.pruneProjectHistory
  t.mock.method(transaction, 'pruneProjectHistory', async (/** @type {string} */ file, /** @type {any} */ options) => {
    const outcome = await prune(file, options)
    // Another Album Studio starts recovering the album's lock: this lease is no longer owned.
    fs.mkdirSync(path.join(a.proj, `${hidden(a.proj, /^\.album-studio-project-[a-f0-9]+\.lock$/)}.reclaim`))
    return outcome
  })
  await assert.rejects(pruneAlbumHistory(a.proj), (/** @type {any} */ error) => error.code === 'PROJECT_LOCK_LOST')
  fs.rmdirSync(path.join(a.proj, `${hidden(a.proj, /^\.album-studio-project-[a-f0-9]+\.lock$/)}.reclaim`))
  assert.equal(names(a.projectRoot).length, 3, 'the project saves were removed')
  assert.equal(names(a.deliveryRoot).length, 5, 'no delivery was touched')
})

test("an output folder that can't be reached: Settings sizes it as empty, and removal reports it", async (t) => {
  const a = await album(t, { saves: 4 })
  // The album's output folder sits under a plain file, as when a drive's folder was replaced.
  fs.writeFileSync(path.join(a.root, 'a file'), 'x')
  const data = JSON.parse(fs.readFileSync(a.file, 'utf8'))
  data.workspace.outputToken = path.join(a.root, 'a file', 'out')
  await saveProject(a.file, data, revision(fs.readFileSync(a.file)), owned)
  // Settings still sizes it, as empty; removal reports it.
  assert.deepEqual(
    (await albumHistoryUsage(a.proj)).map((entry) => entry.bytes > 0),
    [false, true],
  )
  await assert.rejects(pruneAlbumHistory(a.proj), { code: 'ENOTDIR' })
})

test('sizes: measuring only reads, and works through a linked or read-only output folder', async (t) => {
  const a = await album(t, { deliveries: 2 })
  const before = await albumHistoryUsage(a.proj)
  // The output folder moved to another drive and linked back, as some studios do.
  const moved = path.join(a.root, 'moved-out')
  fs.renameSync(path.join(a.root, 'out'), moved)
  fs.symlinkSync(moved, path.join(a.root, 'out'))
  assert.deepEqual(await albumHistoryUsage(a.proj), before)
  // An album rendered into a read-only folder with no metadata yet: nothing is made there.
  const fresh = await album(t, {})
  const listing = fs.readdirSync(path.join(fresh.root, 'out')).sort()
  fs.chmodSync(path.join(fresh.root, 'out'), 0o555)
  try {
    assert.equal((await albumHistoryUsage(fresh.proj))[0].bytes, 0)
  } finally {
    fs.chmodSync(path.join(fresh.root, 'out'), 0o755)
  }
  assert.deepEqual(fs.readdirSync(path.join(fresh.root, 'out')).sort(), listing)
  assert.equal(fs.existsSync(path.join(fresh.root, 'out', '.album-studio')), false)
})

test('removal: another operation meanwhile is told the album is busy removing history', async (t) => {
  const a = await album(t, { saves: 4 })
  const transaction = require('../lib/project_transaction')
  const prune = transaction.pruneProjectHistory
  /** @type {unknown} */
  let refusal
  t.mock.method(transaction, 'pruneProjectHistory', async (/** @type {string} */ file, /** @type {any} */ options) => {
    refusal = await acquireProjectLease(a.proj, { kind: 'edit' }).then(
      (lease) => lease.release(),
      (/** @type {Error} */ error) => error.message,
    )
    return prune(file, options)
  })
  await pruneAlbumHistory(a.proj)
  assert.match(String(refusal), /busy in another history removal operation/)
})

test('removal: a lease lost while deliveries are removed stops it, and the delivery keeps its name', async (t) => {
  const a = await album(t, { saves: 1, deliveries: 5 })
  const rename = fs.promises.rename
  let guard = ''
  t.mock.method(fs.promises, 'rename', async (/** @type {string} */ from, /** @type {string} */ to) => {
    await rename(from, to)
    // Another Album Studio starts recovering the album's lock as the first delivery is set aside.
    if (!guard && path.basename(to).startsWith('.removing-delivery-')) {
      guard = path.join(a.proj, `${hidden(a.proj, /^\.album-studio-project-[a-f0-9]+\.lock$/u)}.reclaim`)
      fs.mkdirSync(guard)
    }
  })
  await assert.rejects(pruneAlbumHistory(a.proj), (/** @type {any} */ error) => error.code === 'PROJECT_LOCK_LOST')
  t.mock.restoreAll()
  fs.rmdirSync(guard)
  assert.deepEqual(names(a.deliveryRoot), [...a.deliveries].sort())
})

test("removal: a copy of the album's project, sharing its output folder, can't remove its deliveries", async (t) => {
  const a = await album(t, { saves: 1, deliveries: 4 })
  // A backup copy of the project in a folder of the same name, still pointing at the same outputs.
  const copy = path.join(a.root, 'Backup', 'Album')
  fs.mkdirSync(copy, { recursive: true })
  fs.copyFileSync(a.file, path.join(copy, 'project.json'))
  const result = await pruneAlbumHistory(copy, { keep: 0 })
  assert.deepEqual(result.delivery.removed, [])
  assert.deepEqual(names(a.deliveryRoot), [...a.deliveries].sort())
  assert.deepEqual(
    result.delivery.kept.map((/** @type {{ reason: string }} */ k) => k.reason),
    a.deliveries.map(() => 'It belongs to another album.'),
  )
  // The album itself still can.
  assert.equal((await pruneAlbumHistory(a.proj, { keep: 0 })).delivery.removed.length, 4)
})

// ── The prune-history command ───────────────────────────────────────────────

const command = require('../../../scripts/prune-history')

test('command: reads an album folder, --keep and --dry-run, and refuses anything else', () => {
  assert.deepEqual(command.parse(['/a']), { album: '/a', keep: 3, dryRun: false })
  assert.deepEqual(command.parse(['--keep', '0', '/a', '--dry-run']), { album: '/a', keep: 0, dryRun: true })
  for (const [argv, reason] of [
    [[], /^Usage: npm run history:prune/],
    [['/a', '/b'], /^Give one album folder\. Usage/],
    [['/a', '--keep'], /^--keep needs a whole number\. Usage/],
    [['/a', '--keep', '-1'], /^--keep needs a whole number/],
    [['/a', '--keep', '2.5'], /^--keep needs a whole number/],
    [['-x', '/a'], /^Unknown option -x\. Usage/],
  ])
    assert.throws(() => command.parse(/** @type {string[]} */ (argv)), { message: reason }, String(argv))
})

test('command: --dry-run measures and removes nothing; a run removes and prints what stayed', async (t) => {
  const a = await album(t, { saves: 4, deliveries: 4 })
  fs.appendFileSync(path.join(a.deliveryRoot, a.deliveries[0], 'prepared-0'), 'edited by hand')
  /** @type {string[]} */
  let lines = []
  const print = (/** @type {string} */ line) => lines.push(line)
  assert.equal(await command.main([a.proj, '--dry-run'], print), 0)
  assert.deepEqual(lines.slice(0, 1), ['Before:'])
  assert.match(lines.join('\n'), /Delivery history: .* in \d+ files\n {2}Project save history: /)
  assert.equal(lines.length, 3)
  assert.deepEqual([names(a.projectRoot).length, names(a.deliveryRoot).length], [4, 4])
  lines = []
  assert.equal(await command.main([a.proj, '--keep', '2'], print), 0)
  const text = lines.join('\n')
  assert.match(text, /Project saves: removed 2, kept 2\n/)
  assert.match(text, /Deliveries: removed 1, kept 3\n/)
  assert.match(text, new RegExp(`kept ${a.deliveries[0]}: .*edited`))
  assert.deepEqual(lines.slice(-3, -2), ['After:'])
  assert.deepEqual(names(a.projectRoot), a.saves.slice(2).sort())
  assert.deepEqual(names(a.deliveryRoot), [a.deliveries[0], ...a.deliveries.slice(2)].sort())
})

test('command: run as a program, it exits 1 with the reason when the album is busy', async (t) => {
  const a = await album(t, { saves: 4 })
  const lease = await acquireProjectLease(a.proj, { kind: 'render' })
  try {
    const run = require('child_process').spawnSync(
      process.execPath,
      [path.join(__dirname, '../../../scripts/prune-history.js'), a.proj],
      { encoding: 'utf8' },
    )
    assert.equal(run.status, 1, run.stderr)
    assert.match(run.stderr, /busy in another render operation/)
    assert.match(run.stdout, /^Before:\n/)
  } finally {
    await lease.release()
  }
  assert.equal(names(a.projectRoot).length, 4)
})
