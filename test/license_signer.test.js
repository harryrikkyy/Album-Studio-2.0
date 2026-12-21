'use strict'

// The licence signer (server/index.js) as the owner's admin panel calls it: a real process on a free
// loopback port, with a throwaway key pair and admin token made for this test.

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { verifyLicenseSignature } = require('../src/license_signing')

const SIGNER = path.join(__dirname, '../server/index.js')
const TOKEN = crypto.randomBytes(16).toString('hex')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signer-'))
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
const keyPath = path.join(dir, 'key.pem')
fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()

/** @type {import('node:child_process').ChildProcess | undefined} */
let child
let port = 0

/** @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const address = /** @type {net.AddressInfo} */ (probe.address())
      probe.close(() => resolve(address.port))
    })
    probe.on('error', reject)
  })

test.before(async () => {
  port = await freePort()
  const env = { ...process.env, PORT: String(port), LICENSE_SIGNING_KEY_PATH: keyPath, LICENSE_ADMIN_TOKEN: TOKEN }
  const started = spawn(process.execPath, [SIGNER], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  child = started
  await new Promise((resolve, reject) => {
    started.stdout?.on('data', (chunk) => String(chunk).includes('listening') && resolve(undefined))
    started.on('exit', (code) => reject(new Error(`the signer exited with ${code}`)))
  })
})

test.after(() => {
  child?.kill()
  fs.rmSync(dir, { recursive: true, force: true })
})

/**
 * @param {{ method?: string, path?: string, token?: string | null, body?: string }} options
 * @returns {Promise<{ status: number, body: any, headers: http.IncomingHttpHeaders }>}
 */
function call({ method = 'POST', path: route = '/sign', token = TOKEN, body = '' }) {
  return new Promise((resolve, reject) => {
    /** @type {http.OutgoingHttpHeaders} */
    const headers = { 'content-type': 'application/json' }
    if (token !== null) headers['x-admin-token'] = token
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null, headers: res.headers }),
      )
    })
    req.on('error', reject)
    req.end(body)
  })
}

const LICENCE = { email: 'ana.rao@example.com', name: 'Ana Rao', expiresOn: '2027-12-01', activatedOn: '2026-12-01' }

test('signs the canonical fields with the key, and the app’s public key verifies them', async () => {
  const { status, body } = await call({ body: JSON.stringify({ ...LICENCE, activated: true, machineId: 'mac-1' }) })
  assert.equal(status, 200)
  const { sig, ...signed } = body
  // Anything beyond the four signed fields is dropped, not signed.
  assert.deepEqual(signed, LICENCE)
  assert.equal(verifyLicenseSignature(signed, sig, publicPem), true)
  assert.equal(verifyLicenseSignature({ ...signed, expiresOn: '2099-01-01' }, sig, publicPem), false)
})

test('refuses a caller without the admin token, or with a wrong one', async () => {
  assert.equal((await call({ token: null, body: JSON.stringify(LICENCE) })).status, 401)
  assert.equal((await call({ token: `${TOKEN}x`, body: JSON.stringify(LICENCE) })).status, 401)
  assert.equal((await call({ token: '', body: JSON.stringify(LICENCE) })).status, 401)
})

test('refuses malformed requests', async () => {
  assert.equal((await call({ body: '{' })).status, 400)
  assert.equal((await call({ body: '[1]' })).status, 400)
  assert.equal((await call({ body: 'null' })).status, 400)
  assert.equal((await call({ body: JSON.stringify({ ...LICENCE, email: '' }) })).status, 400)
  assert.equal((await call({ body: JSON.stringify({ email: LICENCE.email }) })).status, 400)
  assert.equal((await call({ method: 'GET' })).status, 404)
  assert.equal((await call({ path: '/sign/extra', body: JSON.stringify(LICENCE) })).status, 404)
})

test('answers the admin panel’s preflight without signing anything', async () => {
  const { status, body, headers } = await call({ method: 'OPTIONS', token: null })
  assert.equal(status, 204)
  assert.equal(body, null)
  assert.match(String(headers['access-control-allow-headers']), /x-admin-token/)
})

test('listens on the loopback interface only', async () => {
  const outward = Object.values(os.networkInterfaces())
    .flat()
    .find((address) => address && address.family === 'IPv4' && !address.internal)
  if (!outward) return
  await assert.rejects(
    new Promise((resolve, reject) => {
      const socket = net.connect({ host: outward.address, port }, () => {
        socket.destroy()
        resolve(undefined)
      })
      socket.on('error', reject)
    }),
  )
})

test('won’t start without an admin token', () => {
  const env = { ...process.env, PORT: '0', LICENSE_SIGNING_KEY_PATH: keyPath, LICENSE_ADMIN_TOKEN: '' }
  const run = spawnSync(process.execPath, [SIGNER], { env, encoding: 'utf8', timeout: 10_000 })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /LICENSE_ADMIN_TOKEN is required/)
})
