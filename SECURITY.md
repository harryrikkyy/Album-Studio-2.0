# Security

How Album Studio protects its licences, its customers' records and the photos it works on: the
threat model first, then sign-in, licensing, the Firestore rules and the interface's Content
Security Policy. Licences are shared with the earlier Album Toolkit Pro app. Keep this file in
sync with `firestore.rules`, `src/license.js` and `native/ui/index.html`.

## Threat model

### What is worth protecting

| Asset | Where it lives | Why it matters |
|---|---|---|
| Payment state: `activated`, `expiresOn`, `sig` and the `lic*` fields | Firestore `users/{userKey}` | Whoever can set them uses the app without paying |
| Customers' records: email, name, photo URL, machine name | Firestore `users/{userKey}` | Personal data; a list of every customer is a sales list for anyone |
| The licence signing key | The owner's Mac only (`server/license_signing_key.pem`, git-ignored) | Signs offline licences; with it anyone can mint one |
| The signer's admin token | The owner's Mac (`LICENSE_ADMIN_TOKEN`) | Lets a caller ask the signer for a licence |
| A customer's Firebase session (refresh token) | `~/.ch_toolkit_session`, mode 0600 | Acts as that customer against Firestore |
| A customer's photos, templates, projects and deliveries | The customer's own disks | The work itself; Album Studio must never lose, leak or corrupt it |

### Who might attack, and what they can do

- **Anyone on the internet.** Holds the public Firebase API key (it ships in every app) and can
  call Firestore's REST API directly, signed in with any Google account or none.
- **A customer** who wants more than they paid for: a longer licence, a second machine, someone
  else's licence.
- **Another customer** who wants to read, take over or block someone else's record.
- **A file.** A photo, PSD template or project file that is malformed or hostile, opened because
  it sits in an album folder.
- **Out of scope:** someone who already runs code as the customer on their Mac (they can read the
  session and licence files and change the app), and the owner's own machine, which holds the
  signing key and admin token.

### Trust boundaries and their controls

| Boundary | Control | Checked by |
|---|---|---|
| Internet → Firestore | `firestore.rules`: verified email for every rule, each customer reads and writes only their own record, only the owner lists, payment fields owner-only, a machine claimed only while unbound | `test/rules/firestore_rules.test.js`, an allow and deny matrix run against the emulator in CI |
| App → Google and Firebase | OAuth on `127.0.0.1:9842` with PKCE and a random `state`; the Google token is exchanged for a Firebase session | `test/firebase_auth.test.js`, `native/backend/test/account.test.js` |
| Licence file → app | Only an Ed25519 signature by the signing key opens the app offline; the old HMAC licences are refused | `test/license.test.js` |
| Interface → shell → helper | The page runs only its own bundled code (the Content Security Policy below); every request and reply is checked against the contracts in `native/contracts` on both sides; album work waits for a passing licence check | `native/ui/test/csp.test.ts`, the contract tests, `npm run check:architecture` |
| `as://` protocol → disk | `as://app` serves only the interface's own folder; `as://file` serves image files only, by extension | The shell's unit tests (`apps/album-studio/src/shell.rs`) |
| Files on disk → engine and helper | Decoding is done by the pinned PhotoCraft engine (Rust) and `sharp`; inputs are checked before work starts (`preflight`, `template_check`); output is published atomically into folders the app owns | The engine's corpus and panic-hunt tests, the backend's publication tests |
| Owner's tools → signer | The signer listens on `127.0.0.1` only and compares the admin token in constant time | `server/` tests |

### Known gaps

- **A record's id isn't tied to its email.** `create` checks that the record's `email` is the
  caller's, not that the record's id (`userKey`) is the one their email gives. A customer with a
  verified Google account can therefore create a record under the id of an address that hasn't
  signed in yet. That address's owner then can't create or read their own record until the owner
  deletes the squatter's. Nobody gains a licence this way. Fix: in `create`, also require
  `userId == request.auth.token.email.replace('\\.', '_')`. It needs a rules deploy, so it waits
  for the owner; the rule test for it is marked `todo` until then.
- **A customer may add fields of their own to their record**, and may change `machineName`
  while bound. Neither affects the licence: the app reads only the fields it knows.
- **`as://file` serves any image on the Mac** to the page. The page runs only Album Studio's own
  code, so this matters only if that code is compromised.
- **The policy keeps `as:` in `script-src`, `style-src` and `img-src`** rather than relying on
  `'self'` alone, because how WebKit matches `'self'` for a custom scheme hasn't been checked in
  the packaged app. `as://file` serves only images, and WebKit refuses to run a script served
  as an image.

## Authentication model

The desktop app **signs in to Firebase with Google**. The flow is:

1. Google OAuth (local loopback redirect on `127.0.0.1:9842`, with PKCE) reads
   the user's email + profile and returns a Google ID token.
2. The app exchanges that token for a Firebase session (Identity Toolkit
   `accounts:signInWithIdp`) and sends the Firebase ID token with every
   **Firestore REST API** call on the user's `/users/{userKey}` document.

So every request the app makes carries `request.auth`, with the user's
Google-verified email. The security rules scope each read and write to the
signed-in user's own record, and gate creates/updates on **data shape** as
well — see `firestore.rules`.

The **owner's activation tool** is the only thing that may flip `activated` or
set `expiresOn`. It must either:

- authenticate to Firebase Auth as `creativehubb2@gmail.com`, with a verified
  email (Google sign-in reports Gmail addresses as verified), or
- use the Firebase **Admin SDK** (which bypasses security rules entirely).

## What the app writes

The app performs exactly three Firestore writes; the rule tests make each of them as the app does:

| Operation              | Fields written                                       |
|------------------------|------------------------------------------------------|
| New-user first login   | email, name, photoURL, lastLogin, `activated:false`  |
| Returning-user login   | email, name, photoURL, lastLogin                     |
| Machine lock           | machineId, machineName (only when currently unbound) |

The document id (`userKey`) is the email with `.` replaced by `_`
(see `emailToUserKey()` in `src/main/firestore_rest.js`). **This transform must stay byte-for-byte
in sync with the activation tool.** Changing it would orphan every existing
activated account.

## Deploying the rules

The rules live in version control at [`firestore.rules`](./firestore.rules).

- Firebase Console → Firestore Database → **Rules** tab → paste → **Publish**, or
- `firebase deploy --only firestore:rules` (Firebase CLI).

Before a deploy, check that the file still has the `verified()` helper and `'licName'` in the
update rule's list of protected fields; the last rule test checks both.

## Testing the rules

`npm run test:rules` runs `test/rules/firestore_rules.test.js` against the Firestore emulator. It
needs Java 21 or later and `npm ci --prefix test/rules` once; the packages there are dev-only and
separate from the app's. The emulator runs the offline demo project `demo-album-studio`, so the
tests can't reach Creative Hubb's Firebase project. Without Java the emulator doesn't start; CI
installs it and fails if any rule test is skipped.

The tests are a matrix: `get`, `list`, `create`, `update` and `delete`, each tried by the owner,
the record's own customer with a verified email, the same address unverified, another customer
and an anonymous caller. Further tests cover the payment fields one by one, machine claiming,
the app's own writes and the owner with an unverified email.

The rules close three attacks that the naive ruleset left open:

1. **Self-activation bypass** — `create` now requires `activated:false` and no
   `expiresOn`, so nobody can craft a pre-activated doc and skip payment.
2. **License theft** — `update` may only set `machineId` when it is empty; an
   attacker can't repoint another user's license at their own machine. The
   owner can still move a machine via the owner-write rule.
3. **Email impersonation** — every rule that trusts the signed-in email,
   including the owner's, requires `email_verified`. A password account
   registered with someone else's address cannot read their record, claim
   their machine binding or act as the owner.

## Read access

A signed-in user can read only their own record, and only the owner can list
the collection. Earlier rules allowed `read: if true`, which exposed every user
doc (email, machine name, photo URL) to anyone holding the public API key; the
app's Firebase sign-in closed that, so do not reopen it.

## Local license (offline)

When offline, the app falls back to a local license file at
`~/.ch_toolkit_license`, validated by `validateOfflineLicense()` in
`src/license.js`. Only a license signed by the license server (`server/`,
Ed25519 over the canonical fields) is accepted. The app verifies it with the
bundled public key `src/license_public_key.pem`; the private key never ships.

A Firestore record without a signature opens the app online only. Licenses
saved by older builds carry an HMAC checksum whose secret shipped inside the
app, so they are no longer accepted. Those customers need one online check,
and offline access again needs a signed record: re-issue it with `server/`. The record's
`licName` keeps the exact name the licence was signed with, so a later Google rename doesn't
break verification; customers' own updates can't change `sig` or the `lic*` fields.

## Content Security Policy

`native/ui/index.html` sets the interface's policy:

```
default-src 'none'; script-src 'self' as:; style-src 'self' as:; img-src 'self' as:;
connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```

- **`default-src 'none'`**: anything not listed below (fonts, media, frames, workers) is refused.
- **`script-src` and `style-src`**: the bundled `dist/app.js` and `dist/app.css` only. No inline
  script or style, no `eval`. Preact sets `style` props through `element.style`, which the
  policy doesn't govern.
- **`img-src`**: the interface's own images and photos from `as://file`. No `data:` or `blob:`
  URLs; nothing in the interface makes them.
- **`connect-src 'none'`**: the page fetches nothing. Every call goes through `window.ipc` to the
  shell, which no directive governs.
- **`object-src`, `base-uri`, `form-action`**: no plug-ins, no `<base>`, and no form can
  navigate (both forms handle their own submit).

`native/ui/test/csp.test.ts` pins the policy, checks that no directive allows inline code,
`eval`, `data:`, `blob:` or another site, and scans the interface's source for anything that would
need one. The development servers (`native/ui/dev`) relax `script-src` and `connect-src` for
their own shims and never ship.

The policy was tightened on 2026-12-21: it had allowed inline styles and `data:` and `blob:`
images. Every place in the interface was opened in a browser under the new policy without a
violation; the packaged WebKit app is still to be checked by hand.

## Environment variables

See `.env.example`. The security-relevant ones:

- `FIREBASE_API_KEY` — public Firestore REST key.
- `FIREBASE_PROJECT_ID` — Firestore project (defaults to `creative-hubb-toolkit`).
- Google OAuth client id/secret — from the Google Cloud Console. The redirect
  URI `http://127.0.0.1:9842` must be registered there.
