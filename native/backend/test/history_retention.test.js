'use strict'

// Removing all but the newest committed delivery and project histories: what goes, what stays,
// and an interrupted removal finished by the next one.

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { tmpdir } = require('./fixtures')
const { publishDelivery, deliveryHistoryUsage, pruneDeliveryHistory } = require('../lib/delivery_transaction')
const { saveProject, projectHistoryUsage, pruneProjectHistory } = require('../lib/project_transaction')
const { pruneHistories, historyUsage, REMOVING, MARKER } = require('../lib/history_retention')

// ── Delivery ─────────────────────────────────────────────────────────────────

/** Real committed deliveries into one album's outputs, `count` of them, oldest first. */
async function delivered(t, count) {
  const root = fs.realpathSync(tmpdir())
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const sheets = path.join(root, 'exports'),
    metadata = path.join(sheets, '.album-studio')
  const paths = {
    sheets,
    high: path.join(root, 'JPEG-High-Res'),
    low: path.join(root, 'JPEG-Low-Res'),
    pdf: path.join(root, 'Example - Low Res.pdf'),
    cache: path.join(metadata, 'export-cache.json'),
  }
  for (const folder of [metadata, paths.high, paths.low]) fs.mkdirSync(folder, { recursive: true })
  const albumFile = path.join(root, 'project.json'),
    targets = [path.join(paths.high, 'Page_001.jpg'), path.join(paths.low, 'Page_001.jpg'), paths.pdf]
  const makeCache = (/** @type {any[]} */ records) => ({
    version: 2,
    albumFile,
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
  /** @type {string[]} */
  const histories = []
  let cache = { version: 2, albumFile, spreads: {} }
  for (let round = 0; round < count; round++) {
    const stage = fs.mkdtempSync(path.join(metadata, 'delivery-'))
    const files = targets.map((target, i) => ({ target, source: path.join(stage, `prepared-${i}`) }))
    for (const file of files) fs.writeFileSync(file.source, crypto.randomBytes(4096))
    await publishDelivery(files, cache, stage, { paths, albumFile, makeCache })
    cache = JSON.parse(fs.readFileSync(paths.cache, 'utf8'))
    const history = path.join(metadata, 'delivery-history', path.basename(stage)),
      seconds = 1_700_000_000 + round * 60
    fs.utimesSync(path.join(history, 'journal.json'), seconds, seconds)
    histories.push(history)
  }
  return { paths, albumFile, root: path.join(metadata, 'delivery-history'), histories }
}

/**
 * Eight deliveries: the first three then rolled back, edited by hand and given an extra file;
 * the other five committed and untouched.
 */
async function crowded(t) {
  const d = await delivered(t, 8)
  const [restored, modified, unknown] = d.histories
  const journal = JSON.parse(fs.readFileSync(path.join(restored, 'journal.json'), 'utf8'))
  fs.writeFileSync(path.join(restored, 'journal.json'), JSON.stringify({ ...journal, phase: 'rollingBack' }))
  fs.appendFileSync(path.join(modified, 'prepared-0'), 'edited by hand')
  fs.writeFileSync(path.join(unknown, 'notes.txt'), 'a customer file')
  const names = d.histories.slice(3).map((h) => path.basename(h))
  return {
    ...d,
    names,
    restored: path.basename(restored),
    modified: path.basename(modified),
    unknown: path.basename(unknown),
  }
}

test('delivery: removes all but the newest three committed histories, and keeps the rest', async (t) => {
  const d = await crowded(t)
  const before = await deliveryHistoryUsage(d.paths)
  assert.equal(before.histories, 8)
  const result = await pruneDeliveryHistory(d.paths, { albumFile: d.albumFile })
  assert.deepEqual(result.removed.sort(), d.names.slice(0, 2).sort())
  assert.deepEqual(fs.readdirSync(d.root).sort(), [...d.names.slice(2), d.modified, d.restored, d.unknown].sort())
  const reasons = Object.fromEntries(result.kept.map((k) => [k.name, k.reason]))
  assert.match(reasons[d.restored], /not committed/)
  assert.match(reasons[d.modified], /edited/)
  assert.match(reasons[d.unknown], /Unexpected files/)
  const after = await deliveryHistoryUsage(d.paths)
  assert.equal(after.histories, 6)
  assert.ok(after.bytes < before.bytes)
  // Run again: nothing more goes.
  assert.deepEqual((await pruneDeliveryHistory(d.paths, { albumFile: d.albumFile })).removed, [])
})

test('delivery: keep 0 removes every committed history and only those', async (t) => {
  const d = await crowded(t)
  const result = await pruneDeliveryHistory(d.paths, { albumFile: d.albumFile, keep: 0 })
  assert.deepEqual(result.removed.sort(), [...d.names].sort())
  assert.deepEqual(fs.readdirSync(d.root).sort(), [d.modified, d.restored, d.unknown].sort())
})

test('delivery: a history edited after its first check is checked again, renamed back and kept', async (t) => {
  const d = await crowded(t)
  const rename = fs.promises.rename
  let edited
  t.mock.method(fs.promises, 'rename', async (/** @type {string} */ from, /** @type {string} */ to) => {
    await rename(from, to)
    if (!edited && path.basename(to).startsWith(REMOVING)) {
      edited = path.basename(from)
      fs.appendFileSync(path.join(to, 'prepared-1'), 'edited between the checks')
    }
  })
  const result = await pruneDeliveryHistory(d.paths, { albumFile: d.albumFile })
  t.mock.restoreAll()
  assert.ok(edited)
  assert.ok(fs.existsSync(path.join(d.root, edited)), 'the edited history is back under its own name')
  assert.ok(!result.removed.includes(edited))
  assert.ok(result.kept.some((k) => k.name === edited && /edited/.test(k.reason)))
  assert.ok(!fs.readdirSync(d.root).some((name) => name.startsWith(REMOVING)))
})

test('delivery: an interrupted removal is finished by the next one', async (t) => {
  const d = await crowded(t)
  const unlink = fs.promises.unlink
  let calls = 0
  t.mock.method(fs.promises, 'unlink', async (/** @type {string} */ file) => {
    // From the third file on, nothing can be removed: the drive went away mid-removal.
    if (file.startsWith(d.root) && ++calls >= 3)
      throw Object.assign(new Error('the Mac went to sleep'), { code: 'EIO' })
    return unlink(file)
  })
  const first = await pruneDeliveryHistory(d.paths, { albumFile: d.albumFile })
  t.mock.restoreAll()
  assert.deepEqual(first.removed, [])
  const partial = fs.readdirSync(d.root).filter((name) => name.startsWith(REMOVING))
  assert.deepEqual(
    partial.sort(),
    d.names
      .slice(0, 2)
      .map((n) => REMOVING + n)
      .sort(),
  )
  for (const name of partial) assert.match(first.kept.find((k) => k.name === name)?.reason ?? '', /went to sleep/)
  assert.ok(fs.readdirSync(path.join(d.root, REMOVING + d.names[0])).length > 1, 'the removal stopped part way')
  const result = await pruneDeliveryHistory(d.paths, { albumFile: d.albumFile })
  assert.deepEqual(result.removed.sort(), d.names.slice(0, 2).sort())
  assert.ok(!result.kept.some((k) => k.name.startsWith(REMOVING)), 'a finished removal is not reported as kept')
  assert.ok(!fs.readdirSync(d.root).some((name) => name.startsWith(REMOVING)))
  assert.equal(fs.readdirSync(d.root).filter((name) => d.names.includes(name)).length, 3)
})

test('delivery: a forged journal and a hand copy of a history are kept, never counted', async (t) => {
  const d = await delivered(t, 1)
  const forged = path.join(d.root, 'delivery-forged')
  fs.mkdirSync(forged)
  fs.writeFileSync(path.join(forged, 'journal.json'), JSON.stringify({ phase: 'committed', entries: [] }))
  // Copied under a name no stage has, its journal edited to match.
  const renamed = path.join(d.root, 'renamed')
  fs.cpSync(d.histories[0], renamed, { recursive: true })
  const journal = JSON.parse(fs.readFileSync(path.join(renamed, 'journal.json'), 'utf8'))
  fs.writeFileSync(
    path.join(renamed, 'journal.json'),
    JSON.stringify({ ...journal, stage: path.join(path.dirname(d.root), 'renamed') }),
  )
  const copy = path.join(d.root, 'delivery-copyaa')
  fs.cpSync(d.histories[0], copy, { recursive: true, preserveTimestamps: true })
  const result = await pruneDeliveryHistory(d.paths, { albumFile: d.albumFile, keep: 0 })
  assert.deepEqual(result.removed, [path.basename(d.histories[0])])
  const reasons = Object.fromEntries(result.kept.map((k) => [k.name, k.reason]))
  assert.match(reasons['delivery-forged'], /Invalid delivery recovery journal/)
  assert.match(reasons['delivery-copyaa'], /Invalid delivery recovery journal/)
  assert.match(reasons.renamed, /not a delivery stage name/)
  assert.ok(fs.existsSync(copy) && fs.existsSync(forged))
})

test('delivery: removal names the album whose deliveries may go, and refuses without one', async (t) => {
  const d = await delivered(t, 2)
  for (const albumFile of [undefined, 'project.json'])
    await assert.rejects(
      pruneDeliveryHistory(d.paths, /** @type {any} */ ({ albumFile, keep: 0 })),
      /requires the album's project file/,
    )
  assert.equal(fs.readdirSync(d.root).length, 2)
})

test('delivery: removal waits for no one; it refuses while another process holds the album lock', async (t) => {
  const d = await crowded(t)
  const lock = path.join(path.dirname(d.root), '.delivery.lock')
  // A live holder: this process's parent, which outlives the test.
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, token: 'f'.repeat(32) }), { mode: 0o600 })
  await assert.rejects(pruneDeliveryHistory(d.paths, { albumFile: d.albumFile }), /in progress|lock/i)
  assert.equal(fs.readdirSync(d.root).length, 8, 'nothing was removed')
  fs.rmSync(lock)
})

// ── Projects ─────────────────────────────────────────────────────────────────

const revision = (/** @type {Buffer} */ bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const owned = { assertOwned: async () => {} }

/** A project saved five times: five committed histories, oldest first. */
async function savedFiveTimes(t) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'as-history-')))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'project.json')
  fs.writeFileSync(file, JSON.stringify({ albumPages: {}, round: 0 }))
  /** @type {string[]} */
  const histories = []
  for (let round = 1; round <= 5; round++) {
    const saved = await saveProject(file, { albumPages: {}, round }, revision(fs.readFileSync(file)), owned)
    histories.push(saved.historyPath)
    // A save is as new as its commit marker; its journal's date, set backwards here, doesn't count.
    const seconds = 1_700_000_000 + round * 60,
      backwards = 1_600_000_000 - round * 60
    fs.utimesSync(path.join(saved.historyPath, 'commit.json'), seconds, seconds)
    fs.utimesSync(path.join(saved.historyPath, 'journal.json'), backwards, backwards)
  }
  return { file, histories, root: path.dirname(histories[0]) }
}

test('project: removes all but the newest three committed saves; a modified one stays', async (t) => {
  const p = await savedFiveTimes(t)
  fs.appendFileSync(path.join(p.histories[0], 'old-project.json'), ' ')
  assert.equal((await projectHistoryUsage(p.file)).histories, 5)
  const result = await pruneProjectHistory(p.file, owned)
  assert.deepEqual(result.removed, [path.basename(p.histories[1])])
  assert.deepEqual(
    fs.readdirSync(p.root).sort(),
    [p.histories[0], ...p.histories.slice(2)].map((h) => path.basename(h)).sort(),
  )
  assert.match(result.kept.find((k) => k.name === path.basename(p.histories[0]))?.reason ?? '', /changed/)
  assert.equal(JSON.parse(fs.readFileSync(p.file, 'utf8')).round, 5, 'the project itself is untouched')
})

test('project: an interrupted removal is finished by the next one', async (t) => {
  const p = await savedFiveTimes(t)
  const unlink = fs.promises.unlink
  let calls = 0
  t.mock.method(fs.promises, 'unlink', async (/** @type {string} */ file) => {
    if (++calls >= 2) throw Object.assign(new Error('the drive was unplugged'), { code: 'EIO' })
    return unlink(file)
  })
  assert.deepEqual((await pruneProjectHistory(p.file, owned)).removed, [])
  t.mock.restoreAll()
  assert.ok(fs.readdirSync(p.root).some((name) => name.startsWith(REMOVING)))
  const result = await pruneProjectHistory(p.file, owned)
  assert.deepEqual(
    result.removed.sort(),
    p.histories
      .slice(0, 2)
      .map((h) => path.basename(h))
      .sort(),
  )
  assert.deepEqual(
    fs.readdirSync(p.root).sort(),
    p.histories
      .slice(2)
      .map((h) => path.basename(h))
      .sort(),
  )
})

test('project: removal needs the album lease, and checks it', async (t) => {
  const p = await savedFiveTimes(t)
  await assert.rejects(pruneProjectHistory(p.file), /lease/)
  const lost = { assertOwned: async () => Promise.reject(new Error('the album is open elsewhere')) }
  await assert.rejects(pruneProjectHistory(p.file, lost), /open elsewhere/)
  assert.equal(fs.readdirSync(p.root).length, 5)
  // The lease is lost after removal starts: it is checked again for each history.
  let checks = 0
  const lostLater = { assertOwned: async () => (++checks > 1 ? Promise.reject(new Error('lease lost')) : undefined) }
  await assert.rejects(pruneProjectHistory(p.file, lostLater), /lease lost/)
  assert.equal(fs.readdirSync(p.root).length, 5)
})

// ── The shared rules ─────────────────────────────────────────────────────────

test('a missing history folder is empty, and keep must be a whole number', async (t) => {
  const root = path.join(fs.realpathSync(tmpdir()), 'none')
  t.after(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }))
  assert.deepEqual(await historyUsage(root), { bytes: 0, files: 0, histories: 0 })
  fs.mkdirSync(path.join(root, 'save-x', 'nested'), { recursive: true })
  fs.writeFileSync(path.join(root, 'save-x', 'nested', 'a'), 'abc')
  fs.writeFileSync(path.join(root, 'save-x', 'b'), 'de')
  assert.deepEqual(await historyUsage(root), { bytes: 5, files: 2, histories: 1 })
  fs.rmSync(root, { recursive: true })
  assert.deepEqual(await pruneHistories(root, async () => ({ committed: true, time: 0 })), { removed: [], kept: [] })
  for (const keep of [-1, 1.5, NaN])
    await assert.rejects(
      pruneHistories(root, async () => ({ committed: true, time: 0 }), { keep }),
      /whole number/,
    )
})

const reasons0 = (/** @type {{ kept: { name: string, reason: string }[] }} */ r) =>
  Object.fromEntries(r.kept.map((k) => [k.name, k.reason]))

/** Writes a decision marker naming each file in `dir` as it is now, as a removal does. */
function markDecided(dir) {
  const files = {}
  for (const name of fs.readdirSync(dir)) {
    const info = fs.lstatSync(path.join(dir, name), { bigint: true })
    files[name] = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String).join(':')
  }
  fs.writeFileSync(path.join(dir, MARKER), JSON.stringify({ version: 1, files }))
}

test('a leftover removal deletes only the files its marker names, unchanged, and never follows a link', async (t) => {
  const root = fs.realpathSync(tmpdir())
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const history = path.join(root, 'history')
  fs.mkdirSync(history)
  const folder = (/** @type {string} */ name, /** @type {Record<string, string>} */ files) => {
    fs.mkdirSync(path.join(history, name))
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(history, name, file), text)
    return path.join(history, name)
  }
  // A link to a folder elsewhere, named as a leftover removal.
  fs.mkdirSync(path.join(root, 'victim'))
  fs.writeFileSync(path.join(root, 'victim', 'precious.txt'), 'keep me')
  fs.symlinkSync(path.join(root, 'victim'), path.join(history, `${REMOVING}linked`))
  // A plain file named as one.
  fs.writeFileSync(path.join(history, `${REMOVING}file`), 'x')
  // Decided, then a file replaced (a new inode, as an editor's save makes) and one added.
  const replaced = folder(`${REMOVING}replaced`, { a: 'a', b: 'b' })
  markDecided(replaced)
  fs.rmSync(path.join(replaced, 'b'))
  fs.writeFileSync(path.join(replaced, 'b'), 'b')
  const added = folder(`${REMOVING}added`, { a: 'a' })
  markDecided(added)
  fs.writeFileSync(path.join(added, 'notes.txt'), 'a customer file')
  // Decided and untouched: finished.
  markDecided(folder(`${REMOVING}done`, { a: 'a', b: 'b' }))
  // Renamed but never marked: renamed back and examined afresh, unless its name is taken.
  folder(`${REMOVING}unmarked`, { a: 'a' })
  folder(`${REMOVING}taken`, { a: 'a' })
  folder('taken', { b: 'b' })
  const examined = []
  const result = await pruneHistories(
    history,
    async (_dir, name) => {
      examined.push(name)
      return { committed: true, time: 0 }
    },
    { keep: 5 },
  )
  assert.deepEqual(result.removed, ['done'])
  assert.deepEqual(examined.sort(), ['taken', 'unmarked'])
  assert.match(reasons0(result)[`${REMOVING}taken`], /original name is taken/)
  assert.deepEqual(fs.readdirSync(path.join(history, `${REMOVING}taken`)), ['a'])
  assert.equal(fs.readFileSync(path.join(root, 'victim', 'precious.txt'), 'utf8'), 'keep me')
  const reasons = Object.fromEntries(result.kept.map((k) => [k.name, k.reason]))
  assert.equal(reasons[`${REMOVING}linked`], 'not a history folder')
  assert.equal(reasons[`${REMOVING}file`], 'not a history folder')
  assert.match(reasons[`${REMOVING}replaced`], /changed or was added/)
  assert.match(reasons[`${REMOVING}added`], /changed or was added/)
  assert.ok(fs.existsSync(path.join(added, 'notes.txt')))
  assert.deepEqual(fs.readdirSync(path.join(history, 'unmarked')), ['a'])
})

test('a removal keeps a history holding a file with another link', async (t) => {
  const root = fs.realpathSync(tmpdir())
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'h1'))
  fs.writeFileSync(path.join(root, 'h1', 'a'), 'a')
  fs.linkSync(path.join(root, 'h1', 'a'), path.join(root, 'linked-elsewhere'))
  const result = await pruneHistories(path.join(root), async () => ({ committed: true, time: 0 }), { keep: 0 })
  assert.deepEqual(result.removed, [])
  assert.match(result.kept.find((k) => k.name === 'h1')?.reason ?? '', /not a plain file/)
  assert.ok(fs.existsSync(path.join(root, 'h1', 'a')), 'renamed back under its own name')
})

test('the check runs before each history is examined and before each removal, a leftover one included', async (t) => {
  const root = fs.realpathSync(tmpdir())
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const name of ['h1', 'h2', 'h3', `${REMOVING}h0`]) {
    fs.mkdirSync(path.join(root, name))
    fs.writeFileSync(path.join(root, name, 'f'), name)
  }
  markDecided(path.join(root, `${REMOVING}h0`))
  /** @type {string[]} */
  const events = []
  const result = await pruneHistories(
    root,
    async (_dir, name) => {
      events.push(`examine ${name}`)
      return { committed: true, time: Number(name.slice(1)) }
    },
    { keep: 2, check: () => events.push('check') },
  )
  assert.deepEqual(result.removed, ['h0', 'h1'])
  assert.deepEqual(events, [
    'check', // before finishing the leftover removal of h0
    'check',
    'examine h1',
    'check',
    'examine h2',
    'check',
    'examine h3',
    'check', // before renaming h1
    'examine h1', // checked again once renamed
    'check', // before emptying it
  ])
  assert.deepEqual(fs.readdirSync(root).sort(), ['h2', 'h3'])
})

test('a lease lost after the second check leaves the history under its own name', async (t) => {
  const root = fs.realpathSync(tmpdir())
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'h1'))
  fs.writeFileSync(path.join(root, 'h1', 'f'), 'f')
  let checks = 0
  await assert.rejects(
    pruneHistories(root, async () => ({ committed: true, time: 0 }), {
      keep: 0,
      check: () => {
        if (++checks === 3) throw new Error('lease lost')
      },
    }),
    /lease lost/,
  )
  assert.deepEqual(fs.readdirSync(root), ['h1'])
  assert.deepEqual(fs.readdirSync(path.join(root, 'h1')), ['f'])
})
