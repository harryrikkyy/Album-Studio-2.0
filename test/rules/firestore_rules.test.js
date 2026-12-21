'use strict'

// Firestore security rules (`firestore.rules`), checked against the local emulator: who may get,
// list, create, update and delete a customer's record. Run with `npm run test:rules` from the
// repository root; it starts the emulator (Java 25 or later) under the offline demo project
// `demo-album-studio`, so nothing here can reach Creative Hubb's Firebase project. Without a
// running emulator every test here skips.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const RULES = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8')
const PROJECT = 'demo-album-studio'
const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST
const skip = EMULATOR ? false : 'no Firestore emulator: run `npm run test:rules`, which starts one (needs Java 25+)'

// The owner's address is in the rules themselves; the customers are made up.
const OWNER = 'creativehubb2@gmail.com'
const ANA = 'ana.rao@example.com'
const BEN = 'ben.kay@example.com'
const CARA = 'cara.lim@example.com'
/** The record's id, as `emailToUserKey` in src/main/firestore_rest.js makes it. */
const key = (/** @type {string} */ email) => email.replace(/\./g, '_')

const at = (/** @type {string} */ iso) => new Date(iso)

/** Ana's record as the owner's admin panel leaves it: activated, signed, not yet on a machine. */
const ANA_RECORD = {
  email: ANA,
  name: 'Ana Rao',
  photoURL: '',
  lastLogin: at('2026-12-01T09:00:00Z'),
  activated: true,
  expiresOn: at('2027-12-01T00:00:00Z'),
  sig: 'c2lnbmF0dXJl',
  licName: 'Ana Rao',
  licExpiresOn: '2027-12-01',
  licActivatedOn: '2026-12-01',
  machineId: '',
  machineName: '',
}

/** What the app writes for a customer's first sign-in (`signIn` in native/backend/lib/account.js). */
const firstSignIn = (/** @type {string} */ email) => ({
  email,
  name: 'Ben Kay',
  photoURL: '',
  lastLogin: at('2026-12-21T10:00:00Z'),
  activated: false,
})

/** @type {any} */
let env
/** @type {any} */
let rut
/** @type {any} */
let fsdk

test.before(async () => {
  if (skip) return
  rut = require('@firebase/rules-unit-testing')
  fsdk = require('firebase/firestore')
  const [host, port] = /** @type {string} */ (EMULATOR).split(':')
  env = await rut.initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: RULES, host, port: Number(port) },
  })
})

test.after(async () => {
  await env?.cleanup()
})

/** Starts every test from the same data: Ana's record and nothing else. */
async function reset(records = { [key(ANA)]: ANA_RECORD }) {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (/** @type {any} */ admin) => {
    for (const [id, data] of Object.entries(records)) await fsdk.setDoc(fsdk.doc(admin.firestore(), 'users', id), data)
  })
}

/**
 * The callers in the matrix, named by how they relate to the record an operation touches.
 * @param {string} who @param {string} email the record's email
 */
function db(who, email) {
  const signedIn = (/** @type {string} */ uid, /** @type {object} */ token) => env.authenticatedContext(uid, token)
  const contexts = {
    owner: () => signedIn('owner', { email: OWNER, email_verified: true }),
    user: () => signedIn('user', { email, email_verified: true }),
    unverified: () => signedIn('user', { email, email_verified: false }),
    other: () => signedIn('other', { email: CARA, email_verified: true }),
    anonymous: () => env.unauthenticatedContext(),
  }
  return /** @type {Record<string, () => any>} */ (contexts)[who]().firestore()
}

const CALLERS = ['owner', 'user', 'unverified', 'other', 'anonymous']

/**
 * Each operation, the record it touches and the callers who may do it. `user` is the record's own
 * customer with a verified email, `unverified` the same address unverified, `other` another
 * customer with a verified email.
 */
const MATRIX = [
  {
    op: 'get',
    email: ANA,
    allowed: ['owner', 'user'],
    run: (/** @type {any} */ d) => fsdk.getDoc(fsdk.doc(d, 'users', key(ANA))),
  },
  {
    op: 'list',
    email: ANA,
    allowed: ['owner'],
    run: (/** @type {any} */ d) => fsdk.getDocs(fsdk.collection(d, 'users')),
  },
  {
    op: 'create',
    email: BEN,
    allowed: ['owner', 'user'],
    run: (/** @type {any} */ d) => fsdk.setDoc(fsdk.doc(d, 'users', key(BEN)), firstSignIn(BEN)),
  },
  {
    op: 'update',
    email: ANA,
    allowed: ['owner', 'user'],
    run: (/** @type {any} */ d) =>
      fsdk.updateDoc(fsdk.doc(d, 'users', key(ANA)), { name: 'Ana R.', lastLogin: at('2026-12-21T10:00:00Z') }),
  },
  {
    op: 'delete',
    email: ANA,
    allowed: ['owner'],
    run: (/** @type {any} */ d) => fsdk.deleteDoc(fsdk.doc(d, 'users', key(ANA))),
  },
]

for (const row of MATRIX) {
  for (const who of CALLERS) {
    const allowed = row.allowed.includes(who)
    test(`${row.op}: ${allowed ? 'allowed' : 'denied'} for ${who}`, { skip }, async () => {
      await reset()
      const attempt = row.run(db(who, row.email))
      await (allowed ? rut.assertSucceeds(attempt) : rut.assertFails(attempt))
    })
  }
}

// ── The owner ────────────────────────────────────────────────────────────────

test('the owner’s address without a verified email can neither read nor write', { skip }, async () => {
  await reset()
  const d = env.authenticatedContext('owner', { email: OWNER, email_verified: false }).firestore()
  await rut.assertFails(fsdk.getDoc(fsdk.doc(d, 'users', key(ANA))))
  await rut.assertFails(fsdk.getDocs(fsdk.collection(d, 'users')))
  await rut.assertFails(fsdk.updateDoc(fsdk.doc(d, 'users', key(ANA)), { activated: false }))
  await rut.assertFails(fsdk.deleteDoc(fsdk.doc(d, 'users', key(ANA))))
})

test('the owner can activate, sign, extend and move a machine', { skip }, async () => {
  await reset({ [key(ANA)]: { ...ANA_RECORD, machineId: 'mac-1', machineName: 'Studio' } })
  const d = db('owner', ANA)
  await rut.assertSucceeds(
    fsdk.updateDoc(fsdk.doc(d, 'users', key(ANA)), {
      expiresOn: at('2028-12-01T00:00:00Z'),
      sig: 'bmV3',
      licExpiresOn: '2028-12-01',
      licName: 'Ana Rao',
      machineId: 'mac-2',
      machineName: 'Laptop',
    }),
  )
})

// ── A customer's own record ──────────────────────────────────────────────────

test('a customer can’t list the collection, even filtered to their own address', { skip }, async () => {
  await reset()
  const d = db('user', ANA)
  await rut.assertFails(fsdk.getDocs(fsdk.query(fsdk.collection(d, 'users'), fsdk.where('email', '==', ANA))))
})

test('a first sign-in can’t create a record that is already activated', { skip }, async () => {
  await reset()
  const d = db('user', BEN)
  const ref = fsdk.doc(d, 'users', key(BEN))
  await rut.assertFails(fsdk.setDoc(ref, { ...firstSignIn(BEN), activated: true }))
  const { activated: _missing, ...noFlag } = firstSignIn(BEN)
  await rut.assertFails(fsdk.setDoc(ref, noFlag))
  await rut.assertFails(fsdk.setDoc(ref, { ...firstSignIn(BEN), expiresOn: at('2030-01-01T00:00:00Z') }))
  await rut.assertSucceeds(fsdk.setDoc(ref, firstSignIn(BEN)))
})

test('a first sign-in can’t create a record under another customer’s address', { skip }, async () => {
  await reset()
  const d = db('user', BEN)
  await rut.assertFails(fsdk.setDoc(fsdk.doc(d, 'users', key(CARA)), firstSignIn(CARA)))
})

test('a returning sign-in may rewrite its login details as the app does', { skip }, async () => {
  await reset()
  const d = db('user', ANA)
  // The app's update names email in its field mask, unchanged; an unchanged key isn't affected.
  await rut.assertSucceeds(
    fsdk.setDoc(
      fsdk.doc(d, 'users', key(ANA)),
      { email: ANA, name: 'Ana Rao', photoURL: 'https://example.com/a.jpg', lastLogin: at('2026-12-21T10:00:00Z') },
      { merge: true },
    ),
  )
})

const PROTECTED = {
  activated: false,
  expiresOn: at('2030-01-01T00:00:00Z'),
  email: 'ana.rao@example.org',
  sig: 'Zm9yZ2Vk',
  licExpiresOn: '2030-01-01',
  licActivatedOn: '2020-01-01',
  licName: 'Someone Else',
}

for (const [field, value] of Object.entries(PROTECTED)) {
  test(`a customer can’t change their own ${field}`, { skip }, async () => {
    await reset()
    await rut.assertFails(fsdk.updateDoc(fsdk.doc(db('user', ANA), 'users', key(ANA)), { [field]: value }))
  })
  test(`a customer can’t delete their own ${field}`, { skip }, async () => {
    await reset()
    const ref = fsdk.doc(db('user', ANA), 'users', key(ANA))
    await rut.assertFails(fsdk.updateDoc(ref, { [field]: fsdk.deleteField() }))
  })
}

test('a customer claims a machine only while the record has none', { skip }, async () => {
  await reset()
  const ref = fsdk.doc(db('user', ANA), 'users', key(ANA))
  await rut.assertSucceeds(fsdk.updateDoc(ref, { machineId: 'mac-1', machineName: 'Studio' }))
  await rut.assertFails(fsdk.updateDoc(ref, { machineId: 'mac-2', machineName: 'Laptop' }))
  await rut.assertFails(fsdk.updateDoc(ref, { machineId: '' }))
  // The bound machine may sign in again: its login details change, the binding doesn't.
  await rut.assertSucceeds(fsdk.updateDoc(ref, { lastLogin: at('2026-12-22T10:00:00Z') }))
})

test('a record with no machineId field at all can be claimed, and then only by that machine', { skip }, async () => {
  const { machineId: _none, machineName: _name, ...unbound } = ANA_RECORD
  await reset({ [key(ANA)]: unbound })
  const ref = fsdk.doc(db('user', ANA), 'users', key(ANA))
  await rut.assertSucceeds(fsdk.updateDoc(ref, { lastLogin: at('2026-12-22T10:00:00Z') }))
  await rut.assertSucceeds(fsdk.updateDoc(ref, { machineId: 'mac-1', machineName: 'Studio' }))
  await rut.assertFails(fsdk.updateDoc(ref, { machineId: 'mac-2' }))
})

test('a record whose machineId is null can be claimed', { skip }, async () => {
  await reset({ [key(ANA)]: { ...ANA_RECORD, machineId: null } })
  const ref = fsdk.doc(db('user', ANA), 'users', key(ANA))
  await rut.assertSucceeds(fsdk.updateDoc(ref, { machineId: 'mac-1', machineName: 'Studio' }))
})

test('the app’s own sequence: first sign-in, a second sign-in, activation, then the machine', { skip }, async () => {
  await reset({})
  const ref = fsdk.doc(db('user', BEN), 'users', key(BEN))
  await rut.assertSucceeds(fsdk.setDoc(ref, firstSignIn(BEN)))
  // The second sign-in rewrites the login details of a record that has no machineId field yet.
  const login = { email: BEN, name: 'Ben Kay', photoURL: '', lastLogin: at('2026-12-22T10:00:00Z') }
  await rut.assertSucceeds(fsdk.setDoc(ref, login, { merge: true }))
  const owner = fsdk.doc(db('owner', BEN), 'users', key(BEN))
  await rut.assertSucceeds(fsdk.updateDoc(owner, { activated: true, expiresOn: at('2027-12-22T00:00:00Z') }))
  await rut.assertSucceeds(fsdk.updateDoc(ref, { machineId: 'mac-1', machineName: 'Studio' }))
  await rut.assertSucceeds(fsdk.setDoc(ref, { ...login, lastLogin: at('2026-12-23T10:00:00Z') }, { merge: true }))
})

test('another customer can’t claim, read or rewrite someone else’s record', { skip }, async () => {
  await reset()
  const ref = fsdk.doc(db('other', ANA), 'users', key(ANA))
  await rut.assertFails(fsdk.updateDoc(ref, { machineId: 'mac-cara' }))
  await rut.assertFails(fsdk.setDoc(ref, { ...ANA_RECORD, email: CARA }))
  await rut.assertFails(fsdk.getDoc(ref))
})

test('a customer can’t create a record under another address’s id', { skip }, async () => {
  await reset()
  // Cara's own email in the record, but Ben's id: Ben could then neither create nor read his record.
  await rut.assertFails(fsdk.setDoc(fsdk.doc(db('other', BEN), 'users', key(BEN)), firstSignIn(CARA)))
  // Every '.' becomes '_' in the id, not only the first.
  await rut.assertFails(fsdk.setDoc(fsdk.doc(db('user', BEN), 'users', 'ben_kay@example.com'), firstSignIn(BEN)))
})

// A record created with anything beyond a first sign-in's fields could carry a machine or a licence
// name that the owner's activation then leaves in place.
const PLANTED = {
  sig: 'Zm9yZ2Vk',
  licName: 'Someone Else',
  licExpiresOn: '2030-01-01',
  licActivatedOn: '2020-01-01',
  machineId: 'mac-planted',
  machineName: 'Planted',
  isAdmin: true,
}
for (const [field, value] of Object.entries(PLANTED)) {
  test(`a first sign-in can’t create a record holding ${field}`, { skip }, async () => {
    await reset()
    const ref = fsdk.doc(db('user', BEN), 'users', key(BEN))
    await rut.assertFails(fsdk.setDoc(ref, { ...firstSignIn(BEN), [field]: value }))
  })
}

test('the rules file still holds the protections a deploy must not drop', () => {
  assert.match(RULES, /function verified\(\)/)
  assert.match(RULES, /email_verified == true/)
  assert.match(RULES, /hasOnly\(\['email', 'name', 'photoURL', 'lastLogin', 'activated'\]\)/)
  assert.match(RULES, /userId == request\.auth\.token\.email\.replace\('\[\.\]', '_'\)/)
  assert.match(RULES, /allow list: if isOwner\(\);/)
  for (const field of Object.keys(PROTECTED)) assert.match(RULES, new RegExp(`'${field}'`))
})
