'use strict'
// How chosen folders become source identities: which saved root a physical folder belongs to, when
// the choice is the user's, and which file paths a photo or template can be found under afterwards.

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { tmpdir } = require('./fixtures')
const { prepareSourceAliases } = require('../lib/source_roots')

const registry = (roots = {}) => ({ version: 1, roots, assets: {} })
const newId = (kind, folder) =>
  'root_' +
  crypto
    .createHash('sha256')
    .update(JSON.stringify([kind, folder]))
    .digest('hex')

function folders(t) {
  const root = tmpdir(),
    real = path.join(root, 'real'),
    alias = path.join(root, 'alias'),
    other = path.join(root, 'other')
  fs.mkdirSync(real)
  fs.mkdirSync(other)
  fs.symlinkSync(real, alias)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return { root, real, alias, other }
}

const photo = (folder, name = 'a.jpg') => ({ folder, thumb: path.join(folder, '_Thumbnails', name) })
const template = (sourceRoot, name = 'a.psd') => ({ sourceRoot, file: path.join(sourceRoot, name) })
const conflict = (kind, ids) => ({
  kind,
  id: ids[0],
  reason: 'physical-source-alias',
  candidates: ids,
  field: 'sourceRoots',
})

test('no candidates and no saved roots look at nothing', async (t) => {
  const realpath = t.mock.method(fs.promises, 'realpath')
  assert.deepEqual(await prepareSourceAliases([], 'photo', registry()), { candidates: [], conflicts: [] })
  assert.equal(realpath.mock.callCount(), 0)
})

test('a candidate whose folder has gone is left out, and nothing is saved for it', async (t) => {
  const { root } = folders(t),
    saved = registry()
  const result = await prepareSourceAliases([photo(path.join(root, 'gone'))], 'photo', saved)
  assert.deepEqual(result, { candidates: [], conflicts: [] })
  assert.deepEqual(saved.roots, {})
})

test('a candidate that is left out isn’t looked at any further', async (t) => {
  const { root } = folders(t)
  const result = await prepareSourceAliases([{ folder: path.join(root, 'gone') }], 'photo', registry())
  assert.deepEqual(result, { candidates: [], conflicts: [] })
})

test('a candidate inside a file is left out too', async (t) => {
  const { root } = folders(t),
    file = path.join(root, 'file')
  fs.writeFileSync(file, 'x')
  const result = await prepareSourceAliases([photo(path.join(file, 'inner'))], 'photo', registry())
  assert.deepEqual(result, { candidates: [], conflicts: [] })
})

test('a folder the system refuses to read stops the album instead of hiding its photos', async (t) => {
  const { real } = folders(t)
  t.mock.method(fs.promises, 'realpath', async () => {
    throw Object.assign(new Error('denied'), { code: 'EACCES' })
  })
  await assert.rejects(prepareSourceAliases([photo(real)], 'photo', registry()), { code: 'EACCES', message: 'denied' })
})

test('a saved root that a read refuses stops the album too', async (t) => {
  const { real } = folders(t)
  t.mock.method(fs.promises, 'realpath', async () => {
    throw Object.assign(new Error('denied'), { code: 'EACCES' })
  })
  await assert.rejects(prepareSourceAliases([], 'photo', registry({ root_a: { kind: 'photo', path: real } })), {
    code: 'EACCES',
  })
})

test('a new folder gets a new root holding its real path and every alias, in order', async (t) => {
  const { real, alias } = folders(t),
    saved = registry(),
    id = newId('photo', real)
  const { candidates, conflicts } = await prepareSourceAliases([photo(alias), photo(real, 'b.jpg')], 'photo', saved)
  assert.deepEqual(conflicts, [])
  assert.deepEqual(saved.roots, {
    [id]: { kind: 'photo', path: real, canonicalPath: real, aliases: [real, alias] },
  })
  assert.deepEqual(
    candidates.map((c) => [c.identityRootId, c.canonicalRoot]),
    [
      [id, real],
      [id, real],
    ],
  )
})

test('a candidate keeps its own fields and lists its file under each alias, its own path first', async (t) => {
  const { real, alias } = folders(t),
    a = { ...photo(alias), name: 'a', extra: 1 }
  const { candidates } = await prepareSourceAliases([a], 'photo', registry())
  assert.deepEqual(candidates, [
    {
      ...a,
      identityRootId: newId('photo', real),
      canonicalRoot: real,
      locatorAliases: [path.join(alias, '_Thumbnails/a.jpg'), path.join(real, '_Thumbnails/a.jpg')],
    },
  ])
})

test('a saved alias nobody chose this time still locates a file, after the chosen folders', async (t) => {
  const { real, alias, root } = folders(t),
    old = path.join(root, 'old-mount'),
    saved = registry({ root_a: { kind: 'photo', path: real, aliases: [old] } })
  const { candidates } = await prepareSourceAliases([photo(alias)], 'photo', saved)
  assert.deepEqual(candidates[0].locatorAliases, [
    path.join(alias, '_Thumbnails/a.jpg'),
    path.join(real, '_Thumbnails/a.jpg'),
    path.join(old, '_Thumbnails/a.jpg'),
  ])
  assert.deepEqual(saved.roots.root_a.aliases, [old, real, alias])
})

test('templates are found by their source root and file', async (t) => {
  const { real, alias } = folders(t),
    a = template(alias),
    id = newId('template', real)
  const { candidates } = await prepareSourceAliases([a], 'template', registry())
  assert.deepEqual(candidates, [
    {
      ...a,
      identityRootId: id,
      canonicalRoot: real,
      locatorAliases: [path.join(alias, 'a.psd'), path.join(real, 'a.psd')],
    },
  ])
})

test('a candidate naming two folders goes by its own folder, not its source root', async (t) => {
  const { real, other } = folders(t),
    a = { folder: real, sourceRoot: other, thumb: path.join(real, 'a.jpg') }
  const { candidates } = await prepareSourceAliases([a], 'photo', registry())
  assert.equal(candidates[0].canonicalRoot, real)
})

test('a photo folder named by its source root still counts', async (t) => {
  const { real } = folders(t),
    a = { sourceRoot: real, thumb: path.join(real, 'a.jpg') }
  const { candidates } = await prepareSourceAliases([a], 'photo', registry())
  assert.equal(candidates[0].canonicalRoot, real)
})

test('a root is saved with its fields in the same order, since it is written out as JSON', async (t) => {
  const { real } = folders(t),
    saved = registry()
  await prepareSourceAliases([photo(real)], 'photo', saved)
  assert.deepEqual(Object.keys(saved.roots[newId('photo', real)]), ['kind', 'path', 'canonicalPath', 'aliases'])
})

test('a saved root of the other kind is left alone', async (t) => {
  const { real } = folders(t),
    other = { kind: 'template', path: real, aliases: ['/kept'] },
    saved = registry({ root_t: other }),
    realpath = t.mock.method(fs.promises, 'realpath')
  const { candidates } = await prepareSourceAliases([photo(real)], 'photo', saved)
  assert.equal(candidates[0].identityRootId, newId('photo', real))
  assert.deepEqual(saved.roots.root_t, { kind: 'template', path: real, aliases: ['/kept'] })
  assert.equal(realpath.mock.callCount(), 1)
})

test('a saved real path is believed without touching the disk', async (t) => {
  const { real } = folders(t),
    saved = registry({ root_a: { kind: 'photo', path: '/nowhere/old', canonicalPath: real } }),
    realpath = t.mock.method(fs.promises, 'realpath')
  const { candidates } = await prepareSourceAliases([photo(real)], 'photo', saved)
  assert.equal(candidates[0].identityRootId, 'root_a')
  assert.deepEqual(
    realpath.mock.calls.map((call) => call.arguments[0]),
    [real],
  )
  assert.deepEqual(saved.roots.root_a.aliases, ['/nowhere/old', real])
})

test('a saved root whose folder has gone claims nothing', async (t) => {
  const { real, root } = folders(t),
    gone = { kind: 'photo', path: path.join(root, 'gone') },
    saved = registry({ root_a: gone })
  const { candidates, conflicts } = await prepareSourceAliases([photo(real)], 'photo', saved)
  assert.equal(candidates[0].identityRootId, newId('photo', real))
  assert.deepEqual(conflicts, [])
  assert.equal(saved.roots.root_a.canonicalPath, undefined)
})

for (const [name, entry] of [
  ['its path', (f) => ({ kind: 'photo', path: f.alias })],
  ['a saved alias', (f) => ({ kind: 'photo', path: f.real, aliases: [f.alias] })],
  ['neither, as the only root in that place', (f) => ({ kind: 'photo', path: f.real })],
])
  test(`one saved root is chosen by ${name}`, async (t) => {
    const f = folders(t),
      saved = registry({ root_a: entry(f) })
    const { candidates, conflicts } = await prepareSourceAliases([photo(f.alias)], 'photo', saved)
    assert.equal(candidates[0].identityRootId, 'root_a')
    assert.deepEqual(conflicts, [])
    assert.equal(saved.roots.root_a.canonicalPath, f.real)
  })

test('two saved roots that both fit are the user’s choice', async (t) => {
  const { real, alias } = folders(t),
    first = { kind: 'photo', path: alias },
    second = { kind: 'photo', path: real, aliases: [alias] },
    saved = registry({ root_a: first, root_b: second }),
    before = JSON.stringify(saved)
  const { candidates, conflicts } = await prepareSourceAliases([photo(alias)], 'photo', saved)
  assert.deepEqual(candidates, [])
  assert.deepEqual(conflicts, [conflict('photo', ['root_a', 'root_b'])])
  assert.equal(JSON.stringify(saved), before)
})

test('two saved roots where neither fits are the user’s choice too', async (t) => {
  const { real, alias, root } = folders(t),
    saved = registry({
      root_a: { kind: 'photo', path: path.join(root, 'x'), canonicalPath: real },
      root_b: { kind: 'photo', path: path.join(root, 'y'), canonicalPath: real },
    })
  const { candidates, conflicts } = await prepareSourceAliases([photo(alias)], 'photo', saved)
  assert.deepEqual(candidates, [])
  assert.deepEqual(conflicts, [conflict('photo', ['root_a', 'root_b'])])
})

test('two saved roots each keep their own folder, and the conflict is still reported once', async (t) => {
  const { real, alias } = folders(t),
    saved = registry({ root_a: { kind: 'template', path: real }, root_b: { kind: 'template', path: alias } }),
    before = JSON.stringify(saved)
  const { candidates, conflicts } = await prepareSourceAliases([template(real), template(alias)], 'template', saved)
  assert.deepEqual(
    candidates.map((c) => c.identityRootId),
    ['root_a', 'root_b'],
  )
  assert.deepEqual(conflicts, [conflict('template', ['root_a', 'root_b'])])
  assert.equal(JSON.stringify(saved), before)
})

test('one chosen folder and one undecided folder in the same place report a conflict', async (t) => {
  const { real, alias, root } = folders(t),
    third = path.join(root, 'third')
  fs.symlinkSync(real, third)
  const saved = registry({ root_a: { kind: 'photo', path: real }, root_b: { kind: 'photo', path: alias } })
  const { candidates, conflicts } = await prepareSourceAliases([photo(real), photo(third)], 'photo', saved)
  assert.deepEqual(
    candidates.map((c) => c.folder),
    [real],
  )
  assert.deepEqual(conflicts, [conflict('photo', ['root_a', 'root_b'])])
})

test('two physical places are decided separately, in the order they were seen', async (t) => {
  const { real, other } = folders(t),
    saved = registry()
  const { candidates } = await prepareSourceAliases([photo(other), photo(real), photo(other, 'b.jpg')], 'photo', saved)
  assert.deepEqual(
    candidates.map((c) => c.canonicalRoot),
    [other, real, other],
  )
  assert.deepEqual(Object.keys(saved.roots), [newId('photo', other), newId('photo', real)])
})

test('a repeated candidate folder is only resolved once', async (t) => {
  const { real } = folders(t),
    realpath = t.mock.method(fs.promises, 'realpath')
  await prepareSourceAliases([photo(real), photo(real, 'b.jpg'), photo(`${real}/.`, 'c.jpg')], 'photo', registry())
  assert.equal(realpath.mock.callCount(), 1)
})

test('a candidate in an undecided place is dropped while another place goes on', async (t) => {
  const { real, alias, other } = folders(t),
    saved = registry({ root_a: { kind: 'photo', path: real }, root_b: { kind: 'photo', path: alias, aliases: [real] } })
  const { candidates, conflicts } = await prepareSourceAliases([photo(real), photo(other)], 'photo', saved)
  assert.deepEqual(
    candidates.map((c) => c.folder),
    [other],
  )
  assert.equal(conflicts.length, 1)
})

test('a file reached the same way twice is listed once', async (t) => {
  const { real } = folders(t)
  const { candidates } = await prepareSourceAliases([photo(real)], 'photo', registry())
  assert.deepEqual(candidates[0].locatorAliases, [path.join(real, '_Thumbnails/a.jpg')])
})
