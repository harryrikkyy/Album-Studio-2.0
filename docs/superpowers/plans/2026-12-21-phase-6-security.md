# Phase 6: Security, Implementation Plan

> **For agentic workers:** Carry out this plan task by task, inline. Steps use checkbox (`- [ ]`) syntax.

**Goal:** An allow and deny matrix for `firestore.rules` that CI runs against the emulator; the Google-rename fix
confirmed merged and tested; the interface's Content Security Policy tightened or each allowance documented; a
threat model in `SECURITY.md`.

**Spec:** `docs/superpowers/specs/2026-10-28-quality-above-nine-design.md`, phase 6.

## Global Constraints

Same standing rules as phase 5. Firebase production is never touched: the rule tests run only against the
emulator, under the offline demo project `demo-album-studio`, and the deployed rules don't change. This Mac has no
Java, so the emulator can't run here; the rule tests skip locally and CI runs them. Evidence in
`.superpowers/evidence/phase-6/` (git-ignored).

## Baseline (2026-12-21)

No rule tests. CSP: `default-src 'self' as:`, inline styles and `data:`/`blob:` images allowed. `SECURITY.md`
covers sign-in, licensing and deployment, with no threat model. The licence signer (`server/index.js`) has no
behaviour test. The rename fix is `97b4c96`, with tests in `test/license.test.js` and
`native/backend/test/account.test.js`.

## Tasks

- [ ] **1. Rule tests.** `test/rules/` holds its own `package.json` and lockfile (`@firebase/rules-unit-testing`,
  `firebase`, `firebase-tools`, all exact versions), so the 450 MB of emulator tooling stays out of the app's
  install. `firestore_rules.test.js`: `get`, `list`, `create`, `update`, `delete` × owner, the record's customer
  (verified), the same address unverified, another customer, anonymous; plus each protected field, machine
  claiming, the app's own writes and the unverified owner. Root script `test:rules`; a CI job on Ubuntu with
  Temurin 21 that fails on any skip.
- [ ] **2. Rename fix.** Confirm `97b4c96` is in the branch and its tests pass; the rule tests cover `licName`.
- [ ] **3. CSP.** Tighten to `default-src 'none'` with only what the interface uses; a test pins the policy and
  scans the source for anything that would need an allowance; check every place in a browser.
- [ ] **4. Threat model** in `SECURITY.md`: assets, actors, trust boundaries with their controls and tests, known
  gaps. Any claim of a test must name one that exists.
- [ ] **5. Record, review, fix pass.** Log paragraph, scorecard, docs; one fresh Opus review; one fix pass; report.

## Rulings (to confirm in the report, each with its cost if wrong)

1. Rule tests live in their own package. Cost if wrong: two lockfiles to keep up to date.
2. The CSP keeps `as:` beside `'self'`: WebKit's handling of `'self'` for a custom scheme can't be checked
   without running the packaged app, which is the user's to run. Cost if wrong: a slightly looser policy.
3. The rule gap found here (create doesn't tie a record's id to its email) is documented and left as a `todo`
   test, not fixed: fixing it means a rules deploy, which is the owner's call. Cost if wrong: the gap stays open
   until then.
