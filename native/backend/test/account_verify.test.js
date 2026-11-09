'use strict'
// The licence check: what the online record decides, when the saved licence decides instead, what
// each outcome does to that licence, and that signing out at any step leaves nothing behind. Every
// collaborator is a fake that takes a turn; nothing here reaches a network or a real licence file.

const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('os')
const { tmpdir } = require('./fixtures')
const { loadPrivate } = require('./load_private')

Object.assign(process.env, {
  ALBUM_STUDIO_DATA_DIR: tmpdir(),
  FIREBASE_API_KEY: 'test-key',
  FIREBASE_PROJECT_ID: 'test-project',
  GOOGLE_CLIENT_ID: 'test-client',
  GOOGLE_CLIENT_SECRET: 'test-secret',
})
delete process.env.ALBUM_STUDIO_ACCOUNT

const turn = () => new Promise(setImmediate)
const EMAIL = 'ana@studio.in'
const MACHINE = 'machine-A'
const NOW = Date.UTC(2026, 10, 1)
const DAY = 24 * 3600 * 1000
const LATER = new Date(NOW + 30 * DAY).toISOString()
const UPDATED = '2026-01-01T00:00:00.000Z'
const HEADERS = { Authorization: 'Bearer id-token' }
const USER = '/users/ana@studio_in'

const field = (value) => ({ stringValue: value })
const record = (fields = {}) => ({
  activated: { booleanValue: true },
  expiresOn: { timestampValue: LATER },
  name: field('Ana Rao'),
  machineId: field(MACHINE),
  ...fields,
})
const doc = (fields) => ({ ok: true, body: { fields: record(fields), updateTime: UPDATED } })
const unbound = (fields) => doc({ machineId: undefined, ...fields })
const written = { ok: true, body: { fields: { machineId: field(MACHINE) } } }
const other = { machineId: field('machine-B'), machineName: field('Studio Mac') }

const blocked = (reason, extra = {}) => ({ state: 'blocked', reason, email: EMAIL, ...extra, configured: true })
const online = (name = 'Ana Rao') => ({
  state: 'allowed',
  email: EMAIL,
  name,
  daysLeft: 30,
  offline: false,
  configured: true,
})
const fromLicence = {
  state: 'allowed',
  email: 'saved@studio.in',
  name: '',
  daysLeft: 5,
  offline: true,
  configured: true,
}
const REFUSED = { state: 'signedOut', configured: true }

/** The account module with fakes for everything `verify` touches, and a log of those calls in order. */
function harness(t, given = {}) {
  const log = [],
    calls = [],
    saved = [],
    days = [],
    clock = { now: NOW },
    reads = [...(given.reads || [doc()])]
  let readsDone = 0
  const step = (name) => {
    log.push(name)
    if (given.interrupt === name) account[given.how || 'signOut']()
  }
  const answer = (value) => {
    if (value instanceof Error) throw value
    return value
  }
  const licence = {
    clearLicense: () => step('clear'),
    saveLicense(value) {
      step('save')
      saved.push(value)
      if (given.saveFails) throw new Error('disk full')
    },
    licenseFromRecord: (fields, email, machine) => ({ fields, email, machine }),
    getDaysRemaining(expiresOn) {
      days.push(expiresOn)
      return 30
    },
    validateOfflineLicense(machine, email) {
      step('offline')
      calls.push({ offline: [machine, email] })
      return given.offline || { allowed: true, email: 'saved@studio.in', daysLeft: 5 }
    },
    loadLicense() {
      step('stored')
      return 'stored' in given ? given.stored : { email: EMAIL, expiresOn: LATER }
    },
  }
  const rest = {
    apiKey: () => 'test-key',
    emailToUserKey: (email) => email.replace(/\./g, '_'),
    firestorePath: (suffix, mask = []) => `${suffix}?mask=${mask.join(',')}`,
    async firestoreAuthHeaders() {
      step('headers')
      await turn()
      return answer(given.headers || HEADERS)
    },
  }
  const account = loadPrivate('../lib/account', {
    stubs: {
      '../../../src/firebase_auth': { clearSession: () => {} },
      '../../../src/license': licence,
      '../../../src/main/firestore_rest': rest,
    },
  })
  account._setDeps({
    now() {
      if (given.interrupt === 'clock') account.signOut()
      return clock.now
    },
    async machineId() {
      step('machine')
      await turn()
      return answer('machine' in given ? given.machine : MACHINE)
    },
    async fetch(url, init = {}) {
      const method = init.method || 'GET',
        reading = method === 'GET'
      step(reading ? (readsDone++ ? 'reread' : 'read') : 'write')
      calls.push({ method, url, headers: init.headers, body: init.body })
      await turn()
      const reply = answer(reading ? reads.shift() : given.write || written)
      return {
        ok: reply.ok,
        async json() {
          await turn()
          if (reply.notJson) throw new SyntaxError('not JSON')
          return reply.body
        },
      }
    },
  })
  t.after(() => account._reset())
  return { account, log, calls, saved, days, clock, check: () => account.verify(EMAIL) }
}

const SEEN = ['machine', 'headers', 'read']

for (const [name, machine] of [
  ['a number', 5],
  ['nothing', undefined],
  ['null', null],
  ['an empty id', ''],
])
  test(`a machine id of ${name} stops the check and clears the licence`, async (t) => {
    const h = harness(t, { machine })
    assert.deepEqual(await h.check(), blocked('error', { message: 'This device could not be identified.' }))
    assert.deepEqual(h.log, ['machine', 'clear'])
  })

test('a machine id that can’t be read is an error, and the licence stays', async (t) => {
  const h = harness(t, { machine: new Error('ioreg failed') })
  assert.deepEqual(await h.check(), blocked('error', { message: 'ioreg failed' }))
  assert.deepEqual(h.log, ['machine'])
})

test('a session that can’t be read is an error, and the licence stays', async (t) => {
  const h = harness(t, { headers: new Error('keychain locked') })
  assert.deepEqual(await h.check(), blocked('error', { message: 'keychain locked' }))
  assert.deepEqual(h.log, ['machine', 'headers'])
})

test('with no session nothing is read, and the saved licence decides', async (t) => {
  const h = harness(t, { headers: {} })
  assert.deepEqual(await h.check(), fromLicence)
  assert.deepEqual(h.log, ['machine', 'headers', 'offline', 'stored'])
})

test('the record is read for this user, with the session', async (t) => {
  const h = harness(t)
  await h.check()
  assert.deepEqual(h.calls, [
    {
      method: 'GET',
      url: `https://firestore.googleapis.com${USER}?mask=`,
      headers: HEADERS,
      body: undefined,
    },
  ])
})

for (const [name, read, result] of [
  ['a read the server refuses', { ok: false, body: {} }, blocked('not_activated')],
  ['a refused read that still carries a record', { ...doc(), ok: false }, blocked('not_activated')],
  ['a refused read with nothing in it', { ok: false, body: null }, blocked('not_activated')],
  ['a reply with no fields', { ok: true, body: {} }, blocked('not_activated')],
  ['a reply of 0', { ok: true, body: 0 }, blocked('not_activated')],
  ['empty fields', { ok: true, body: { fields: {} } }, blocked('not_activated')],
  ['a record that isn’t activated', doc({ activated: { booleanValue: false } }), blocked('not_activated')],
  ['a record with no activation', doc({ activated: undefined }), blocked('not_activated')],
  ['a record with no expiry', doc({ expiresOn: undefined }), blocked('not_activated')],
  ['an expiry with no time', doc({ expiresOn: {} }), blocked('not_activated')],
  ['an expiry that isn’t a date', doc({ expiresOn: { timestampValue: 'soon' } }), blocked('expired')],
  ['an expiry of right now', doc({ expiresOn: { timestampValue: new Date(NOW).toISOString() } }), blocked('expired')],
  ['another machine', doc(other), blocked('wrong_machine', { machineName: 'Studio Mac' })],
  [
    'another machine with no name',
    doc({ ...other, machineName: undefined }),
    blocked('wrong_machine', { machineName: '' }),
  ],
  [
    'not activated, before expired',
    doc({ activated: undefined, expiresOn: { timestampValue: 'soon' } }),
    blocked('not_activated'),
  ],
  ['expired, before another machine', doc({ ...other, expiresOn: { timestampValue: 'soon' } }), blocked('expired')],
])
  test(`the licence is cleared for ${name}`, async (t) => {
    const h = harness(t, { reads: [read] })
    assert.deepEqual(await h.check(), result)
    assert.deepEqual(h.log, [...SEEN, 'clear'])
    assert.deepEqual(h.saved, [])
  })

test('an expiry a moment from now still lets the app open', async (t) => {
  const h = harness(t, { reads: [doc({ expiresOn: { timestampValue: new Date(NOW + 1).toISOString() } })] })
  assert.equal((await h.check()).state, 'allowed')
})

for (const [name, read] of [
  ['a read that fails', new Error('offline')],
  ['a reply that isn’t JSON', { ok: true, notJson: true }],
  ['an error page that isn’t JSON', { ok: false, notJson: true }],
  ['a null body', { ok: true, body: null }],
  ['no body', { ok: true }],
])
  test(`${name} leaves the saved licence to decide`, async (t) => {
    const h = harness(t, { reads: [read] })
    assert.deepEqual(await h.check(), fromLicence)
    assert.deepEqual(h.log, [...SEEN, 'offline', 'stored'])
    assert.deepEqual(h.calls.at(-1), { offline: [MACHINE, EMAIL] })
  })

test('a saved licence that says no is reported as it is, and stays', async (t) => {
  const h = harness(t, { headers: {}, offline: { allowed: false, reason: 'wrong_machine' } })
  assert.deepEqual(await h.check(), blocked('wrong_machine'))
  assert.deepEqual(h.log, ['machine', 'headers', 'offline'])
})

for (const [name, stored] of [
  ['that has vanished', null],
  ['with no expiry', { email: EMAIL }],
  ['with an expiry that isn’t a date', { expiresOn: 'soon' }],
  ['with exactly one day left', { expiresOn: new Date(NOW + DAY).toISOString() }],
])
  test(`a saved licence ${name} has expired, and is cleared`, async (t) => {
    const h = harness(t, { headers: {}, stored })
    assert.deepEqual(await h.check(), blocked('expired'))
    assert.deepEqual(h.log, ['machine', 'headers', 'offline', 'stored', 'clear'])
  })

test('a saved licence with a moment more than a day left still opens the app', async (t) => {
  const h = harness(t, { headers: {}, stored: { expiresOn: new Date(NOW + DAY + 1).toISOString() } })
  assert.deepEqual(await h.check(), fromLicence)
})

test('a record bound to this Mac saves the licence and opens the app', async (t) => {
  const h = harness(t)
  assert.deepEqual(await h.check(), online())
  assert.deepEqual(h.log, [...SEEN, 'save'])
  assert.deepEqual(h.saved, [{ fields: record(), email: EMAIL, machine: MACHINE }])
  assert.deepEqual(h.days, [LATER])
})

test('a record with no name opens the app with none', async (t) => {
  const h = harness(t, { reads: [doc({ name: undefined })] })
  assert.deepEqual(await h.check(), online(''))
})

test('a record with no version can’t be bound, and nothing is written', async (t) => {
  const h = harness(t, { reads: [{ ok: true, body: { fields: record({ machineId: undefined }) } }] })
  assert.deepEqual(await h.check(), blocked('machine_binding_failed'))
  assert.deepEqual(h.log, [...SEEN, 'clear'])
})

test('a record with no machine is bound to this Mac, and the reread record is the one saved', async (t) => {
  const reread = doc({ name: field('Ana R') }),
    h = harness(t, { reads: [unbound(), reread] })
  assert.deepEqual(await h.check(), online('Ana R'))
  assert.deepEqual(h.log, [...SEEN, 'write', 'reread', 'save'])
  assert.deepEqual(h.saved, [{ fields: reread.body.fields, email: EMAIL, machine: MACHINE }])
  assert.deepEqual(h.days, [LATER])
  assert.deepEqual(h.calls[1], {
    method: 'PATCH',
    url:
      `https://firestore.googleapis.com${USER}?mask=machineId,` +
      `machineName&currentDocument.updateTime=${encodeURIComponent(UPDATED)}`,
    headers: { 'Content-Type': 'application/json', ...HEADERS },
    body: JSON.stringify({ fields: { machineId: field(MACHINE), machineName: field(os.hostname()) } }),
  })
  assert.deepEqual(h.calls[2], {
    method: 'GET',
    url: `https://firestore.googleapis.com${USER}?mask=`,
    headers: HEADERS,
    body: undefined,
  })
})

for (const [name, write, reread, result] of [
  ['the reread being refused', written, { ok: false, body: {} }, blocked('machine_binding_failed')],
  ['the reread failing', written, new Error('offline'), blocked('machine_binding_failed')],
  ['a null reread', written, { ok: true, body: null }, blocked('machine_binding_failed')],
  ['a reread with no record', written, { ok: true, body: {} }, blocked('not_activated')],
  [
    'the reread naming another machine, even though the write failed',
    { ok: false, body: {} },
    doc(other),
    blocked('wrong_machine', { machineName: 'Studio Mac' }),
  ],
  ['the reread being expired', written, doc({ expiresOn: { timestampValue: 'soon' } }), blocked('expired')],
  ['the write being refused', { ok: false, body: {} }, doc(), blocked('machine_binding_failed')],
  ['the write failing', new Error('offline'), doc(), blocked('machine_binding_failed')],
  ['a write that returns no record', { ok: true }, doc(), blocked('machine_binding_failed')],
  [
    'the write naming another machine',
    { ok: true, body: { fields: { machineId: field('machine-B') } } },
    doc(),
    blocked('machine_binding_failed'),
  ],
  ['a reread with no machine', written, unbound(), blocked('machine_binding_failed')],
])
  test(`binding fails on ${name}, and the licence is cleared`, async (t) => {
    const h = harness(t, { write, reads: [unbound(), reread] })
    assert.deepEqual(await h.check(), result)
    assert.deepEqual(h.log, [...SEEN, 'write', 'reread', 'clear'])
    assert.deepEqual(h.saved, [])
  })

const STEPS = ['machine', 'headers', 'read', 'write', 'reread']
for (const [i, interrupt] of STEPS.entries()) {
  test(`signing out during ${interrupt} stops the check, and it saves and clears nothing`, async (t) => {
    const h = harness(t, { interrupt, reads: [unbound(), doc()] })
    const result = await h.check()
    assert.deepEqual(h.log, [...STEPS.slice(0, i + 1), 'clear'])
    assert.deepEqual(h.saved, [])
    assert.deepEqual(result, REFUSED)
    assert.equal(result, await h.account.status())
  })

  test(`a reset during ${interrupt} answers signed out, with nothing kept to return`, async (t) => {
    const h = harness(t, { interrupt, how: '_reset', reads: [unbound(), doc()] })
    assert.deepEqual(await h.check(), REFUSED)
    assert.deepEqual(h.log, STEPS.slice(0, i + 1))
    assert.deepEqual(h.saved, [])
  })
}

test('signing out as the record is checked saves nothing', async (t) => {
  const h = harness(t, { interrupt: 'clock' })
  assert.deepEqual(await h.check(), REFUSED)
  assert.deepEqual(h.log, [...SEEN, 'clear'])
  assert.deepEqual(h.saved, [])
})

test('signing out as an expired record is checked doesn’t clear twice', async (t) => {
  const h = harness(t, {
    interrupt: 'clock',
    reads: [doc({ expiresOn: { timestampValue: LATER.replace('2026', '2020') } })],
  })
  assert.deepEqual(await h.check(), REFUSED)
  assert.deepEqual(h.log, [...SEEN, 'clear'])
})

test('a check that began before a sign-out stops once it hears the machine', async (t) => {
  const h = harness(t)
  assert.deepEqual(await h.account.verify(EMAIL, -1), REFUSED)
  assert.deepEqual(h.log, ['machine'])
})

test('a licence that can’t be saved is an error, and isn’t cleared', async (t) => {
  const h = harness(t, { saveFails: true })
  assert.deepEqual(await h.check(), blocked('error', { message: 'disk full' }))
  assert.deepEqual(h.log, [...SEEN, 'save'])
})

test('an online check holds until the record’s expiry', async (t) => {
  const h = harness(t)
  assert.equal((await h.account.status({ refresh: true })).state, 'allowed')
  h.clock.now = Date.parse(LATER) - 1
  assert.equal(h.account.permits('album.open'), true)
  h.clock.now = Date.parse(LATER)
  assert.equal(h.account.permits('album.open'), false)
})

test('an offline check holds until a day before the licence’s expiry', async (t) => {
  const h = harness(t, { headers: {} })
  assert.equal((await h.account.status({ refresh: true })).offline, true)
  h.clock.now = Date.parse(LATER) - DAY - 1
  assert.equal(h.account.permits('album.open'), true)
  h.clock.now = Date.parse(LATER) - DAY
  assert.equal(h.account.permits('album.open'), false)
})
