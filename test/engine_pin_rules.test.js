'use strict'
// Pins every check readPin makes on an engine pin, one broken rule per row, and which check speaks first when two
// rules are broken. Each row writes a fresh pin and bundle to a temporary folder; nothing here touches the real pin.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const BUNDLE = Buffer.from('a stand-in for the engine bundle\n')
const INVALID = 'The engine pin manifest is invalid.'
const URL_RULE = 'Engine source must use a credential-free HTTPS URL.'
const BESIDE = 'Engine bundle must be beside its manifest.'
const BRANCH = 'Engine bundle ref must name a fully qualified branch.'
const CONTRACTS = 'The native contracts version is unsupported.'
const CHECKSUM = 'The pinned engine bundle checksum does not match. Restore the tracked bundle before setup.'

const valid = () => ({
  schema: 1,
  upstreamRepository: 'https://example.invalid/public-engine.git',
  commit: 'a'.repeat(40),
  baseCommit: 'b'.repeat(40),
  bundle: 'fork.bundle',
  bundleSha256: crypto.createHash('sha256').update(BUNDLE).digest('hex'),
  cargoLockSha256: 'c'.repeat(64),
  rustToolchain: '1.99.0',
  sourceDate: '2026-10-12',
  features: ['heif'],
})

/** Writes valid() changed by `change` beside a bundle, and reads it with readPin: the result, or what it threw. */
async function read(t, change = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-pin-rules-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'fork.bundle'), BUNDLE)
  const pin = valid()
  change(pin, dir)
  fs.writeFileSync(path.join(dir, 'pin.json'), JSON.stringify(pin))
  const { readPin } = await import('../native/scripts/engine.mjs')
  try {
    return { dir, pin, result: readPin(path.join(dir, 'pin.json')) }
  } catch (error) {
    return { dir, pin, error: { name: error.name, message: error.message } }
  }
}

const refused = async (t, change) => (await read(t, change)).error
const fails = (message) => ({ name: 'Error', message })

test('a valid pin comes back with the bundle’s full path and the default branch', async (t) => {
  const { dir, pin, result } = await read(t)
  assert.deepEqual(result, { ...pin, bundle: path.join(dir, 'fork.bundle'), bundleRef: 'refs/heads/album-studio' })
  const nulled = await read(t, (p) => (p.bundleRef = null))
  assert.equal(nulled.result.bundleRef, 'refs/heads/album-studio')
  const named = await read(t, (p) => (p.bundleRef = 'refs/heads/architecture'))
  assert.equal(named.result.bundleRef, 'refs/heads/architecture')
})

test('the schema must be the number 1', async (t) => {
  assert.deepEqual(await refused(t, (p) => (p.schema = 2)), fails(INVALID))
  assert.deepEqual(await refused(t, (p) => (p.schema = '1')), fails(INVALID))
  assert.deepEqual(await refused(t, (p) => delete p.schema), fails(INVALID))
})

for (const [field, length] of [
  ['commit', 40],
  ['baseCommit', 40],
  ['bundleSha256', 64],
  ['cargoLockSha256', 64],
]) {
  test(`${field} must be ${length} lower-case hex characters`, async (t) => {
    assert.deepEqual(await refused(t, (p) => delete p[field]), fails(INVALID))
    assert.deepEqual(await refused(t, (p) => (p[field] = 1)), fails(INVALID))
    assert.deepEqual(await refused(t, (p) => (p[field] = 'A'.repeat(length))), fails(INVALID))
    assert.deepEqual(await refused(t, (p) => (p[field] = 'a'.repeat(length - 1))), fails(INVALID))
    assert.deepEqual(await refused(t, (p) => (p[field] = 'a'.repeat(length + 1))), fails(INVALID))
  })
}

test('the toolchain needs three numbers and the date a full year, month and day', async (t) => {
  assert.deepEqual(await refused(t, (p) => (p.rustToolchain = '1.2')), fails(INVALID))
  assert.deepEqual(await refused(t, (p) => delete p.rustToolchain), fails(INVALID))
  assert.deepEqual(await refused(t, (p) => (p.sourceDate = '2026-1-1')), fails(INVALID))
  assert.deepEqual(await refused(t, (p) => delete p.sourceDate), fails(INVALID))
})

test('features are a list of lower-case names; a number passes, as today', async (t) => {
  assert.deepEqual(await refused(t, (p) => (p.features = 'heif')), fails(INVALID))
  assert.deepEqual(await refused(t, (p) => delete p.features), fails(INVALID))
  assert.deepEqual(await refused(t, (p) => (p.features = ['heif', 'Raw'])), fails(INVALID))
  assert.deepEqual(await refused(t, (p) => (p.features = ['heif', 'two words'])), fails(INVALID))
  assert.deepEqual((await read(t, (p) => (p.features = [5, 'a_b-c']))).result.features, [5, 'a_b-c'])
  assert.deepEqual((await read(t, (p) => (p.features = []))).result.features, [])
})

test('the source must be a credential-free HTTPS URL', async (t) => {
  assert.deepEqual(await refused(t, (p) => (p.upstreamRepository = 'not a url')), {
    name: 'TypeError',
    message: 'Invalid URL',
  })
  assert.deepEqual(await refused(t, (p) => delete p.upstreamRepository), { name: 'TypeError', message: 'Invalid URL' })
  for (const url of [
    'http://example.invalid/engine.git',
    'https://someone@example.invalid/engine.git',
    'https://:secret@example.invalid/engine.git',
    'https://example.invalid/engine.git?token=1',
    'https://example.invalid/engine.git#main',
  ])
    assert.deepEqual(await refused(t, (p) => (p.upstreamRepository = url)), fails(URL_RULE), url)
})

test('the bundle must be a plain file name beside the pin', async (t) => {
  for (const bundle of [5, '.', '..', '/tmp/fork.bundle', 'sub/fork.bundle', 'sub\\fork.bundle'])
    assert.deepEqual(await refused(t, (p) => (p.bundle = bundle)), fails(BESIDE), String(bundle))
  assert.deepEqual(await refused(t, (p) => delete p.bundle), fails(BESIDE))
})

test('the bundle ref must be a branch git accepts', async (t) => {
  assert.deepEqual(await refused(t, (p) => (p.bundleRef = 5)), fails(BRANCH))
  assert.deepEqual(await refused(t, (p) => (p.bundleRef = 'refs/tags/v1')), fails(BRANCH))
  assert.deepEqual(await refused(t, (p) => (p.bundleRef = 'album-studio')), fails(BRANCH))
  assert.deepEqual(await refused(t, (p) => (p.bundleRef = '')), fails(BRANCH))
  assert.deepEqual(await refused(t, (p) => (p.bundleRef = false)), fails(BRANCH))
  assert.deepEqual(await refused(t, (p) => (p.bundleRef = 'refs/heads/a..b')), fails('git failed (1): '))
})

test('the contracts version may be absent or 1', async (t) => {
  assert.deepEqual(await refused(t, (p) => (p.contractsVersion = 2)), fails(CONTRACTS))
  assert.deepEqual(await refused(t, (p) => (p.contractsVersion = null)), fails(CONTRACTS))
  assert.deepEqual(await refused(t, (p) => (p.contractsVersion = '1')), fails(CONTRACTS))
  assert.equal((await read(t, (p) => (p.contractsVersion = 1))).result.contractsVersion, 1)
})

test('a changed or missing bundle is caught by its checksum', async (t) => {
  assert.deepEqual(await refused(t, (p, dir) => fs.appendFileSync(path.join(dir, 'fork.bundle'), 'x')), fails(CHECKSUM))
  const gone = await refused(t, (p, dir) => fs.rmSync(path.join(dir, 'fork.bundle')))
  assert.equal(gone.name, 'Error')
  assert.match(gone.message, /^ENOENT: no such file or directory, open '.*fork\.bundle'$/)
})

test('a pin that is not JSON fails as JSON', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-pin-rules-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'pin.json'), '{ schema: 1 }')
  const { readPin } = await import('../native/scripts/engine.mjs')
  assert.throws(() => readPin(path.join(dir, 'pin.json')), SyntaxError)
})

test('first failure wins: each check speaks before the next one', async (t) => {
  const pairs = [
    [INVALID, (p) => ((p.schema = 2), (p.upstreamRepository = 'http://example.invalid/engine.git'))],
    [INVALID, (p) => ((p.schema = 2), (p.upstreamRepository = 'not a url'))],
    [URL_RULE, (p) => ((p.upstreamRepository = 'http://example.invalid/engine.git'), (p.bundle = '..'))],
    [BESIDE, (p) => ((p.bundle = '..'), (p.bundleRef = 'refs/tags/v1'))],
    [BRANCH, (p) => (p.bundleRef = 'refs/tags/a..b')],
    ['git failed (1): ', (p) => ((p.bundleRef = 'refs/heads/a..b'), (p.contractsVersion = 2))],
    [CONTRACTS, (p, dir) => ((p.contractsVersion = 2), fs.appendFileSync(path.join(dir, 'fork.bundle'), 'x'))],
  ]
  for (const [message, change] of pairs) assert.deepEqual(await refused(t, change), fails(message), message)
})
