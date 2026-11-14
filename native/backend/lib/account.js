// account.js — signing in with a Creative Hubb account, and the subscription check. The same
// accounts and rules as the Electron app:
//   - Google sign-in in the user's own browser (Google refuses sign-in inside an app's web view);
//     a page on 127.0.0.1:9842 receives the answer, which becomes a Firebase session;
//   - the user's record in Firestore: activated, an expiry date, one machine;
//   - the licence saved on this Mac (signed by Creative Hubb, or the older checksum), so the app
//     also opens offline until it expires.
// The saved licence and session are the Electron app's own files (~/.ch_toolkit_license,
// ~/.ch_toolkit_session), so signing in to either app signs in to both.
//
// Until the check passes, the helper answers account.* and system.* calls only (`permits`).

'use strict'

const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { dataDir } = require('./recent')

// Sign-in settings (Firebase project, Google OAuth client, the older licences' key): each from
// the environment or the first of these files that gives it a value: Album Studio's data folder,
// the app itself (built in on request; the repository root when run from source), the Album
// Toolkit's folder. A key left empty in one file is looked for in the next.
const SETTINGS = ['FIREBASE_API_KEY', 'FIREBASE_PROJECT_ID', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']
const settingsFiles = () => [
  path.join(dataDir(), '.env'),
  path.resolve(__dirname, '../../../.env'),
  path.join(os.homedir(), 'Library', 'Application Support', 'Creative Hubb Album Toolkit Pro', '.env'),
]
function loadSettings(files = settingsFiles()) {
  for (const file of files) {
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch (_) {
      continue
    }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      const eq = line.indexOf('=')
      if (!line || line.startsWith('#') || eq < 1) continue
      const key = line.slice(0, eq).trim()
      let value = line.slice(eq + 1).trim()
      if (value.length > 1 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]))
        value = value.slice(1, -1)
      if (SETTINGS.includes(key) && value && !process.env[key]) process.env[key] = value
    }
  }
}
loadSettings()

// After the settings: the licence module reads its key as it loads.
const fbAuth = require('../../../src/firebase_auth')
const licence = require('../../../src/license')
const { apiKey, emailToUserKey, firestoreAuthHeaders, firestorePath } = require('../../../src/main/firestore_rest')

/**
 * @typedef {import('../../contracts/types').Account} Account  the account's standing, as account.status answers it
 * @typedef {NonNullable<Account['reason']>} BlockReason
 * @typedef {{ machineName?: string, message?: string }} BlockDetail
 */
/**
 * A check's way to refuse, and the generation it began in: a later sign-out or cancel must void its result.
 * @typedef {{ deny: (reason: BlockReason, extra?: BlockDetail) => Account, expectedGeneration: number }} Check
 */
/**
 * A user's record as Firestore's REST API returns it; any part may be missing until recordProblem has passed it.
 * @typedef {{ stringValue?: string, timestampValue?: string, booleanValue?: boolean }} FirestoreValue
 * @typedef {{ updateTime?: string, fields?: Record<string, FirestoreValue | undefined> }} UserDoc
 */
/**
 * The fields of a record recordProblem found no problem with: activated, with an expiry date.
 * @typedef {Record<string, FirestoreValue | undefined> & { expiresOn: { timestampValue: string } }} ActiveFields
 */
/**
 * One sign-in in the browser, from the first request until it is answered, cancelled or timed out.
 * @typedef {{
 *   url: string | null,
 *   cancel: () => void,
 *   done: ReturnType<typeof run> | null,
 *   generation: number,
 * }} SignInFlow
 */

const FIRESTORE = 'https://firestore.googleapis.com'
const PORT = 9842 // the redirect address registered for the Google OAuth client
const SIGN_IN_TIMEOUT_MS = 3 * 60 * 1000

const deps = {
  /** @type {typeof fetch} */
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  // node-machine-id runs `ioreg` (in /usr/sbin) through the shell: make sure the system folders are
  // on the PATH, whatever the app was started with.
  machineId: () => {
    const dirs = (process.env.PATH || '').split(':').filter(Boolean)
    for (const d of ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) if (!dirs.includes(d)) dirs.push(d)
    process.env.PATH = dirs.join(':')
    return require('node-machine-id').machineId()
  },
  /** @param {string} url @returns {Promise<void>} */
  open: (url) => new Promise((resolve) => execFile('/usr/bin/open', [url], () => resolve())),
  port: PORT,
  signInTimeoutMs: SIGN_IN_TIMEOUT_MS,
}

/**
 * Tests replace the network, the machine id, the browser and the port.
 * @param {Partial<typeof deps>} d
 */
function _setDeps(d) {
  Object.assign(deps, d)
}

const configured = () =>
  !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.FIREBASE_API_KEY)
/** @returns {Account} */
const signedOut = () => ({ state: 'signedOut', configured: configured() })
// Keep the verified deadline internal, so the existing account response stays compatible.
const allowedUntil = new WeakMap()
/**
 * @param {string} email
 * @param {string | undefined} name
 * @param {number} daysLeft
 * @param {boolean} offline
 * @param {number} [deadline]
 */
function allowed(email, name, daysLeft, offline, deadline) {
  /** @type {Account} */
  const result = { state: 'allowed', email, name: name || '', daysLeft, offline: !!offline, configured: configured() }
  if (Number.isFinite(deadline)) allowedUntil.set(result, deadline)
  return result
}
/**
 * @param {BlockReason} reason
 * @param {string | undefined} email
 * @param {BlockDetail} [extra]
 * @returns {Account}
 */
const blocked = (reason, email, extra = {}) => ({
  state: 'blocked',
  reason,
  email: email || '',
  ...extra,
  configured: configured(),
})

/** Developers and tests may skip the check — never in the packaged app. */
const bypass = () => process.env.ALBUM_STUDIO_ACCOUNT === 'skip' && !__dirname.includes('.app/Contents/')

/** @type {Account | null} */
let current = null
/** @type {Promise<Account> | null} */
let checking = null
/** @type {SignInFlow | null} */
let flow = null
// Signing out or cancelling invalidates checks already waiting on the network. Their late
// results must not recreate the session, saved licence or permission that the user removed.
let generation = 0
/**
 * @param {number} expected
 */
function requireGeneration(expected) {
  if (generation !== expected) throw new Error('Sign-in cancelled.')
}
function expireCurrent() {
  if (current?.state === 'allowed' && allowedUntil.get(current) <= deps.now()) {
    const email = current.email
    generation += 1
    checking = null
    licence.clearLicense()
    current = blocked('expired', email)
  }
}

/**
 * Whether the helper may answer `method` now.
 * @param {string} method
 */
function permits(method) {
  expireCurrent()
  return /^(account|system)\./.test(method) || current?.state === 'allowed' || bypass()
}

// ── HTTP ────────────────────────────────────────────────────────────────────

/**
 * JSON from a response, or null when the request or the parse fails (offline, a proxy page).
 * @param {string} url
 */
async function responseJson(url, init = {}) {
  try {
    const r = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(20_000) })
    return { ok: r.ok, body: await r.json() }
  } catch (_) {
    return null
  }
}
/**
 * @param {string} url
 */
async function json(url, init = {}) {
  return (await responseJson(url, init))?.body ?? null
}
/**
 * @param {string} url
 * @param {unknown} body
 */
const postJson = (url, body, headers = {}) =>
  json(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
/**
 * @param {string} url
 * @param {Record<string, string>} params
 */
const postForm = (url, params) =>
  json(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  })
/**
 * @param {string} userKey @param {object} fields @param {string[]} mask
 * @param {{ updateTime?: string, headers?: { Authorization?: string } }} [options]
 */
const patchDoc = async (userKey, fields, mask, { updateTime, headers } = {}) =>
  responseJson(
    FIRESTORE +
      firestorePath(`/users/${userKey}`, mask) +
      (updateTime ? `&currentDocument.updateTime=${encodeURIComponent(updateTime)}` : ''),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(headers || (await firestoreAuthHeaders())) },
      body: JSON.stringify({ fields }),
    },
  )

// ── The subscription check ─────────────────────────────────────────────────

/**
 * Why this record can't open the app on this machine; null when it can.
 * @param {UserDoc | null | undefined} doc
 * @param {string} machine
 * @returns {{ reason: BlockReason, extra?: BlockDetail } | null}
 */
function recordProblem(doc, machine) {
  const f = doc?.fields
  if (!f?.activated?.booleanValue || !f.expiresOn?.timestampValue) return { reason: 'not_activated' }
  const expiresAt = Date.parse(f.expiresOn.timestampValue)
  if (!Number.isFinite(expiresAt) || expiresAt <= deps.now()) return { reason: 'expired' }
  const bound = f.machineId?.stringValue
  if (bound && bound !== machine)
    return { reason: 'wrong_machine', extra: { machineName: f.machineName?.stringValue || '' } }
  return null
}

// Neither an HTTP error nor a lost/unconfirmed write is a successful binding. The
// authoritative reread must still identify this device before saving offline access.
/**
 * @param {Awaited<ReturnType<typeof responseJson>>} written
 * @param {UserDoc | null | undefined} confirmed
 * @param {string} machine
 */
const confirmsMachine = (written, confirmed, machine) =>
  written?.ok &&
  written.body?.fields?.machineId?.stringValue === machine &&
  confirmed?.fields?.machineId?.stringValue === machine

/**
 * A machine is bound on first use. Returns the record as reread, or `denied` with the refusal.
 * @param {string} userKey
 * @param {UserDoc} doc
 * @param {string} machine
 * @param {{ Authorization?: string }} headers
 * @param {Check} param4
 * @returns {Promise<{ doc?: any, denied?: ReturnType<typeof blocked> }>}
 */
async function bindMachine(userKey, doc, machine, headers, { deny, expectedGeneration }) {
  // Compare the exact version read: two devices claiming an empty record cannot both
  // succeed, even if a deployed rule accidentally permits overwriting a machine id.
  if (!doc.updateTime) return { denied: deny('machine_binding_failed') }
  const written = await patchDoc(
    userKey,
    { machineId: { stringValue: machine }, machineName: { stringValue: os.hostname() } },
    ['machineId', 'machineName'],
    { updateTime: doc.updateTime, headers },
  )
  requireGeneration(expectedGeneration)
  const reread = await responseJson(FIRESTORE + firestorePath(`/users/${userKey}`), { headers })
  requireGeneration(expectedGeneration)
  if (!reread?.ok) return { denied: deny('machine_binding_failed') }
  const confirmed = reread.body
  const issue = confirmed ? recordProblem(confirmed, machine) : null
  if (issue) return { denied: deny(issue.reason, issue.extra) }
  if (!confirmsMachine(written, confirmed, machine)) return { denied: deny('machine_binding_failed') }
  return { doc: confirmed }
}

/**
 * The record decides: refused, or allowed with the licence saved for offline use.
 * @param {UserDoc} doc
 * @param {{ userKey: string, headers: { Authorization?: string }, machine: string, email: string }} param1
 * @param {Check} check
 */
async function allowedOnline(doc, { userKey, headers, machine, email }, check) {
  const issue = recordProblem(doc, machine)
  if (issue) return check.deny(issue.reason, issue.extra)
  let record = doc
  if (!(/** @type {ActiveFields} */ (doc.fields).machineId?.stringValue)) {
    const bound = await bindMachine(userKey, doc, machine, headers, check)
    if (bound.denied) return bound.denied
    record = bound.doc
  }
  const f = /** @type {ActiveFields} */ (record.fields)
  const expiresOn = f.expiresOn.timestampValue
  // A signed record carries the exact signed strings, which licenseFromRecord saves. An
  // unsigned record opens the app online only: saveLicense keeps no offline licence without
  // a signature.
  requireGeneration(check.expectedGeneration)
  licence.saveLicense(licence.licenseFromRecord(f, email, machine))
  return allowed(email, f.name?.stringValue, licence.getDaysRemaining(expiresOn), false, Date.parse(expiresOn))
}

/**
 * @param {string} machine
 * @param {string} email
 * @param {Check} param2
 */
function allowedOffline(machine, email, { deny }) {
  const saved = licence.validateOfflineLicense(machine, email)
  // Match the existing offline policy, which requires at least one whole day remaining.
  const deadline = saved.allowed ? Date.parse(licence.loadLicense()?.expiresOn) - 24 * 3600 * 1000 : NaN
  if (saved.allowed && (!Number.isFinite(deadline) || deadline <= deps.now())) return deny('expired')
  return saved.allowed
    ? allowed(saved.email, '', /** @type {number} */ (saved.daysLeft), true, deadline)
    : blocked(/** @type {BlockReason} */ (saved.reason), email)
}

/**
 * Online first: the Firestore record decides (activated, not expired, this machine; a machine is
 * bound on first use) and the licence is saved for offline use. Only when the record can't be
 * reached does the saved licence decide. The same rules as the Electron app's verifyLicense.
 * @param {string} email
 */
async function verify(email, expectedGeneration = generation) {
  /**
   * @param {BlockReason} reason
   * @param {BlockDetail} [extra]
   */
  const deny = (reason, extra = {}) => {
    requireGeneration(expectedGeneration)
    licence.clearLicense()
    return blocked(reason, email, extra)
  }
  const check = { deny, expectedGeneration }
  try {
    const machine = await deps.machineId()
    requireGeneration(expectedGeneration)
    if (typeof machine !== 'string' || !machine)
      return deny('error', { message: 'This device could not be identified.' })
    const userKey = emailToUserKey(email)
    const headers = await firestoreAuthHeaders()
    requireGeneration(expectedGeneration)
    // No session (signed out elsewhere, or offline): an unauthenticated read would be refused and
    // misread as "not activated", so go straight to the saved licence.
    const read = headers.Authorization
      ? await responseJson(FIRESTORE + firestorePath(`/users/${userKey}`), { headers })
      : null
    requireGeneration(expectedGeneration)
    if (read && !read.ok) return deny('not_activated')
    const doc = read?.body ?? null
    if (doc === null) return allowedOffline(machine, email, check)
    // The read worked, so a reply with no record means not activated, not offline.
    return await allowedOnline(doc, { userKey, headers, machine, email }, check)
  } catch (e) {
    if (generation !== expectedGeneration) return current || signedOut()
    return blocked('error', email, { message: /** @type {Error} */ (e).message })
  }
}

/**
 * All account checks share one in-flight operation, including an explicit retry.
 * @param {string | null | undefined} email
 */
function checkedStatus(email) {
  if (!checking) {
    const expectedGeneration = generation
    const pending = (async () => {
      const result = email ? await verify(email, expectedGeneration) : signedOut()
      if (generation === expectedGeneration) current = result
      return current || signedOut()
    })().finally(() => {
      if (checking === pending) checking = null
    })
    checking = pending
  }
  return checking
}

/**
 * Who is signed in and whether the app may open; checked once, then on request.
 * @param {{ refresh?: boolean }} [options]
 */
async function status({ refresh } = {}) {
  if (bypass()) return { ...allowed('developer', 'Developer', 999, true), bypass: true }
  expireCurrent()
  if (current && !refresh) return current
  const saved = licence.loadLicense()
  return checkedStatus(saved?.email && saved.expiresOn ? saved.email : null)
}

/** Check again for the account last seen (e.g. "I've been activated"). */
async function retry() {
  const email = current?.email
  if (!email) throw new Error('Sign in first.')
  return checkedStatus(email)
}

async function signOut() {
  generation += 1
  checking = null
  cancelSignIn()
  licence.clearLicense()
  fbAuth.clearSession()
  current = signedOut()
  return current
}

// ── Google sign-in ─────────────────────────────────────────────────────────

const PAGE_STYLE =
  'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111;color:#eee;' +
  'font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif}main{max-width:420px;padding:32px;' +
  'text-align:center}h1{font-size:20px;font-weight:600;margin:0 0 8px}p{margin:0;color:#aaa}'
/**
 * @param {unknown} s
 */
const escapeHtml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  )
/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {string} title
 * @param {string} text
 */
function page(res, status, title, text) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" ' +
      `content="width=device-width"><title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style><main><h1>` +
      `${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main>`,
  )
}

/**
 * The answer from Google → a Firebase session, the user's record, and the subscription check.
 * @param {string} code
 * @param {string} redirectUri
 * @param {string} verifier
 * @param {number} expectedGeneration
 */
async function complete(code, redirectUri, verifier, expectedGeneration) {
  const token = await postForm('https://oauth2.googleapis.com/token', {
    code,
    code_verifier: verifier,
    client_id: /** @type {string} */ (process.env.GOOGLE_CLIENT_ID), // signIn checked configured()
    client_secret: /** @type {string} */ (process.env.GOOGLE_CLIENT_SECRET),
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  })
  requireGeneration(expectedGeneration)
  if (!token?.access_token || !token.id_token) throw new Error('Google didn’t finish the sign-in. Try again.')
  const user = await json('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${token.access_token}` },
  })
  requireGeneration(expectedGeneration)
  if (!user?.email) throw new Error('Google didn’t share your email address. Try again, and allow it.')

  // A Firebase session, so Firestore's rules let this user read their own record.
  const fb = await postJson(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${apiKey()}`, {
    postBody: `id_token=${token.id_token}&providerId=google.com`,
    requestUri: 'http://localhost',
    returnSecureToken: true,
  })
  requireGeneration(expectedGeneration)
  try {
    fbAuth.setSession(fbAuth.mapSignInResponse(fb))
  } catch (_) {
    throw new Error('Album Studio couldn’t open a secure session with Creative Hubb. Try again in a moment.')
  }

  // The user's record: login details always; `activated: false` only for a new record, so a
  // returning user is never deactivated by signing in.
  const userKey = emailToUserKey(user.email)
  const existing = await json(FIRESTORE + firestorePath(`/users/${userKey}`), { headers: await firestoreAuthHeaders() })
  requireGeneration(expectedGeneration)
  /** @type {Record<string, FirestoreValue>} */
  const fields = {
    email: { stringValue: user.email },
    name: { stringValue: user.name || '' },
    photoURL: { stringValue: user.picture || '' },
    lastLogin: { timestampValue: new Date().toISOString() },
  }
  const mask = ['email', 'name', 'photoURL', 'lastLogin']
  if (!existing?.fields) {
    fields.activated = { booleanValue: false }
    mask.push('activated')
  }
  await patchDoc(userKey, fields, mask)
  requireGeneration(expectedGeneration)

  const result = await verify(user.email, expectedGeneration)
  requireGeneration(expectedGeneration)
  current = result
  if (!current.name && user.name) current.name = user.name
  return current
}

/**
 * Sign in with Google in the browser; answers when it's done (the account's status) or failed.
 * Asked again while waiting, it shows the browser page again and waits for the same sign-in.
 * @param {object} [_p]
 * @param {{ emit?: (event: string, data: object) => void }} [options]
 */
async function signIn(_p = {}, { emit } = {}) {
  if (flow) {
    const existing = flow
    if (existing.url) await Promise.race([deps.open(existing.url), existing.done])
    return existing.done
  }
  if (!configured()) {
    throw new Error(
      'Sign-in isn’t set up in this copy of Album Studio: its Google and Firebase settings are missing. ' +
        'Ask Creative Hubb for the settings file.',
    )
  }
  /** @type {SignInFlow} */
  const me = { url: null, cancel: () => {}, done: null, generation: ++generation }
  checking = null
  flow = me
  me.done = run(me, emit).finally(() => {
    if (flow === me) flow = null
  })
  me.done.catch(() => {}) // a cancelled sign-in nobody waits for is not an error
  return me.done
}

/**
 * @param {SignInFlow} me
 * @param {((event: string, data: object) => void) | undefined} emit
 */
async function run(me, emit) {
  const state = crypto.randomBytes(16).toString('hex')
  // PKCE (RFC 7636): Google redeems the code only with this verifier, so another app on this Mac
  // that catches the loopback redirect cannot use the code it sees.
  const verifier = crypto.randomBytes(32).toString('base64url')
  const server = http.createServer()
  /** @type {Promise<void>} */
  const listening = new Promise((resolve, reject) => {
    server.once('error', (/** @type {NodeJS.ErrnoException} */ e) =>
      reject(
        e.code === 'EADDRINUSE'
          ? new Error(
              'Something else on this Mac is using the sign-in address (port 9842), ' +
                'perhaps the Album Toolkit’s sign-in window. Close it, then try again.',
            )
          : e,
      ),
    )
    server.listen(deps.port, '127.0.0.1', () => resolve())
  })
  await listening
  if (generation !== me.generation) {
    server.close()
    throw new Error('Sign-in cancelled.')
  }
  // Listening on 127.0.0.1, so the address is an IP socket address.
  const redirectUri = `http://127.0.0.1:${/** @type {import('net').AddressInfo} */ (server.address()).port}`
  me.url =
    'https://accounts.google.com/o/oauth2/v2/auth?' +
    new URLSearchParams({
      client_id: String(process.env.GOOGLE_CLIENT_ID), // configured() checked the settings
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      prompt: 'select_account',
      state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })

  /** @type {((error: Error | null, value?: unknown) => void) | undefined} */
  let finishFlow
  const answer = new Promise((resolve, reject) => {
    let finished = false
    let processing = false
    /**
     * @param {Error | null} err
     * @param {unknown} [value]
     */
    const finish = (err, value) => {
      if (finished) return
      finished = true
      if (err && generation === me.generation) {
        generation += 1
        checking = null
      }
      clearTimeout(timer)
      server.close()
      if (err) reject(err)
      else resolve(value)
    }
    finishFlow = finish
    const timer = setTimeout(
      () => finish(new Error('Sign-in timed out. Try again when you’re ready.')),
      deps.signInTimeoutMs,
    )
    me.cancel = () => finish(new Error('Sign-in cancelled.'))

    server.on('request', async (req, res) => {
      const u = new URL(String(req.url), redirectUri) // a server request always has its URL
      if (u.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      // An answer to another sign-in (an old tab): say so and keep waiting for this one.
      if (u.searchParams.get('state') !== state) {
        page(
          res,
          400,
          'This sign-in page is out of date',
          'Go back to Album Studio and choose Sign in with Google again.',
        )
        return
      }
      if (finished || generation !== me.generation) {
        page(res, 410, 'This sign-in has finished', 'Return to Album Studio and start a new sign-in if needed.')
        return
      }
      if (processing) {
        page(
          res,
          409,
          'Sign-in is already being processed',
          'Return to Album Studio and wait for the sign-in to finish.',
        )
        return
      }
      if (u.searchParams.get('error')) {
        page(res, 200, 'Sign-in cancelled', 'You can close this tab.')
        finish(new Error('Sign-in cancelled.'))
        return
      }
      const code = u.searchParams.get('code')
      if (!code) {
        page(res, 400, 'Sign-in didn’t finish', 'Go back to Album Studio and try again.')
        return
      }
      processing = true
      try {
        const result = await complete(code, redirectUri, verifier, me.generation)
        page(res, 200, 'You’re signed in', 'Return to Album Studio. You can close this tab.')
        finish(null, result)
      } catch (e) {
        page(res, 200, 'Sign-in didn’t finish', /** @type {Error} */ (e).message)
        finish(/** @type {Error} */ (e))
      }
    })
  })

  emit?.('account.signIn', { stage: 'browser' })
  // The overall deadline must settle even when the OS browser-launch command stalls.
  // Racing the answer also installs its rejection handler before opening the browser.
  try {
    await Promise.race([deps.open(me.url), answer])
  } catch (e) {
    // Set synchronously by the answer's executor, before anything below can reject.
    ;/** @type {(error: Error) => void} */ (finishFlow)(/** @type {Error} */ (e))
    throw e
  }
  return answer
}

function cancelSignIn() {
  if (flow) {
    generation += 1
    checking = null
    flow.cancel?.()
  }
  return null
}

/** Tests: forget the session state (not the files). */
function _reset() {
  generation += 1
  current = null
  checking = null
  cancelSignIn()
}

module.exports = { status, signIn, cancelSignIn, retry, signOut, permits, verify, loadSettings, _setDeps, _reset }
