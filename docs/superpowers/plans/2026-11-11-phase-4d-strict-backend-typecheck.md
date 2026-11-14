# Phase 4d: Strict type-checking for the backend, Implementation Plan

> **For agentic workers:** Carry out this plan task by task, inline. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every backend runtime file, and each shared module it imports, passes TypeScript's full strict check
(`noImplicitAny` and `useUnknownInCatchVariables` on), with no behaviour change, and `npm run typecheck`, which CI
runs, enforces it. Today the strict check reports 2,603 errors in 67 files (the spec's count of 2,123 predates the
4b splits, which added helpers with untyped parameters).

**Architecture:** The code is JavaScript checked through JSDoc, so the fixes are comments: `@param`, `@type` and
`@typedef` tags, and casts written as `/** @type {T} */ (value)`, which add only parentheses. TypeScript's own
"infer from usage" fix drafts the tags in a scratch copy; each draft is then reviewed by hand, and an `any` it wrote
is replaced by the real type wherever the code shows one. The phase's proof tool from 4c parses each file before and
after with comments dropped and requires the same syntax tree, so a typing commit can't change what runs. Strictness
is locked in batch by batch through a list of strict files that `npm run typecheck` checks, and the list is folded
into the backend's checked configuration at the end.

**Tech Stack:** Node 22, TypeScript 6 (`tsc` and its language service), `@typescript-eslint/typescript-estree` for
the proof, `node:test`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-28-quality-above-nine-design.md` (phase 4, item 4d).

## Global Constraints

- Repo `/Volumes/Harry/works/albumStudio-photocraft`, branch `codex/album-quality-improvement`. Push only when the
  user asks, with `git push origin codex/album-quality-improvement:main`, fast-forward only.
- `R` is the repo, `S=<this session's scratchpad>/phase4d` (boot volume; emptied by a restart), and
  `E=$R/.superpowers/evidence/phase-4d` holds scripts, logs and the ledger (`workspace/progress.md`), git-ignored.
- Node 22 is `$HOME/.local/node22/bin`. Commits set `GIT_AUTHOR_*` and `GIT_COMMITTER_*` to
  `harryrikkyy <49817064+harryrikkyy@users.noreply.github.com>`. The compiler is always
  `$R/node_modules/.bin/tsc`; `npx tsc` outside the repo fetches an unrelated package.
- Gate before every commit, through `$E/scripts/commit.sh` (seven `ok` lines; the backend's Poppler test is the one
  allowed failure). Repo files don't change while it runs.
- Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. No line over 120 characters,
  which lint now enforces.
- The user's albums under `/Volumes/Harry/ALBUM BOOKINGS` are never opened, no app bundle in `native/dist` is
  launched or replaced, `native/scripts/engine/pin.json` is never edited, and Firebase production is never touched.
  Scratch goes to the boot volume only.
- Spec 4d, verbatim: "Turn on strict checking file by file until all 53 backend runtime files pass strict `tsc`
  (2,123 errors today), and have CI check them."
- No behaviour change. A genuine bug the stricter check exposes is fixed in its own commit after the typing commit,
  with a test that fails first.

## Rulings

1. **The scope is what the backend's checked configuration checks:** the 55 backend runtime files and the shared
   `src/` modules they import (67 files have errors). Tests, tool scripts and the interface (already strict
   TypeScript) are outside 4d. Cost if wrong: none; it is the spec's scope plus the imported shared modules, which
   must pass for the backend to pass.
2. **Fixes are comments and casts only.** Tags, typedefs and `/** @type {T} */ (x)` casts. A file passes
   `same-ast.mjs` against the base (comments dropped; parentheses aren't in the tree) or it isn't committed. Where
   only a code change would satisfy the checker, the line gets a cast, not a rewrite. Cost if wrong: a few casts
   where a small refactor would read better; those can follow later with tests.
3. **Types say what the code handles.** A parameter gets the type its callers pass and its body uses: an existing
   typedef, a contract type from `native/contracts/types.ts`, a Node or library type, or a new local typedef for
   a shape used more than once. `any` is allowed only where the value really is unconstrained (parsed JSON before
   validation, a third-party object with no types) and is counted: the phase reports how many explicit `any` it
   added, by file. Cost if wrong: an `any` hides a later mistake at that spot; the count shows where.
4. **A caught error is cast where it is read.** `catch (error)` stays `unknown`; reads such as `error.code` become
   `/** @type {NodeJS.ErrnoException} */ (error).code`, or use the file's own error typedef. Where one catch block
   reads the error many times, the catch variable is annotated instead (`catch (/** @type {any} */ error)`), and
   those are counted with Ruling 3's. Cost if wrong: a cast claims a shape the thrown value may not have, exactly
   as the unchecked code already assumed.
5. **Strictness is locked in per batch.** `native/backend/tsconfig.strict.json` extends the checked configuration
   with both options on and lists the files that pass; `npm run typecheck` runs it, so a batch can't regress. The
   last task turns both options on in `tsconfig.checked.json` itself and removes the list. Cost if wrong: one
   more config file for the length of the phase.
6. **Batches go from leaves to roots**, by error count and imports: small modules first, then the publication,
   locking and transaction modules, then rendering and delivery, then `project.js`, `methods.js` and `server.js`.
   Typing a leaf first lets its callers infer from it. Cost if wrong: none.
7. **A test pins the configuration** (`test/typecheck_strict.test.js`): the backend's checked configuration
   resolves to `strict` with neither option relaxed, covers every backend runtime file, and `npm run typecheck`
   runs it. Its mutants: each option relaxed, a file excluded, the command dropped. Cost if wrong: one more test.
8. **Readability is re-scored from the measurements.** Its third criterion is this phase; the second still waits
   for phase 5's 14 interface functions. Cost if wrong: the scorecard is off by half a point.

## Measuring

- **Strict errors.** `$E/scripts/strict.sh [root]` prints the count, and per file with `--files`.
- **Proof.** `node $E/scripts/same-ast.mjs $S/base-4d <root> <files…>`: `same` for every changed file.
- **Explicit any.** `node $E/scripts/count-any.mjs <root>`: explicit `any` in JSDoc, by file, against the base.

## Review Focus

1. **Nothing that runs changed.** Every changed runtime file proves `same` against the base, and the full suites
   pass. Test: `same-ast.mjs` over the whole range.
2. **The types are true.** A tag that claims a narrower type than a caller passes hides a real path from the
   checker. Test: the checker itself (callers are checked against each tag), and a reviewer's sample of tags read
   against their callers.
3. **`any` is the exception.** Each explicit `any` or annotated catch variable is where the value is really
   unconstrained. Test: `count-any.mjs` and the ledger's reasons by kind.
4. **The gate enforces it.** Both options on for every backend runtime file, in the command CI runs. Test:
   `test/typecheck_strict.test.js` and its mutants.

---

### Task 1: The tools

- [ ] `$E/scripts/strict.sh`, `infer.mjs` (TypeScript's infer-from-usage fix applied in a scratch copy),
  `count-any.mjs`, `same-ast.mjs` from 4c with its paths changed, `rebuild-scratch.sh`, `gate.sh`, `commit.sh`.
- [ ] `native/backend/tsconfig.strict.json` with an empty file list, and `npm run typecheck` running it. Commit with
  the first batch.

### Tasks 2–6: The batches

Each batch: draft in `$S/work` with `infer.mjs`; review every draft and replace `any` by real types; Prettier;
strict errors for the batch's files at 0 and the whole project not above its previous count; `same-ast` `same`
for each file; add the files to the strict list; commit through the gate.

- [ ] **Task 2: Leaves** (files with up to about 30 errors, about 35 files, about 450 errors).
- [ ] **Task 3: Publication and locking** (`verified_file` users: `file_publication`, `publication_broker`,
  `private_stage`, `namespace_lock`, `output_lock`, `project_lock`, `cache`, `jobs`, `protocol_writer`).
- [ ] **Task 4: Transactions** (`project_transaction`, `render_transaction`, `delivery_transaction`, `labnaming`).
- [ ] **Task 5: Pixels and pages** (`color`, `preflight`, `proofs`, `proof_renderer`, `psd_template`, `parity`,
  `raw`, `pdf`, `deliver`, `render`).
- [ ] **Task 6: The top** (`project_domain`, `project`, `album`, `account`, `firebase_auth`, `methods`, `server`).

### Task 7: Strict in the checked configuration

- [ ] Write `test/typecheck_strict.test.js` (Ruling 7); it fails while the options are relaxed.
- [ ] Turn both options on in `tsconfig.checked.json`, remove `tsconfig.strict.json` and its command, update
  `docs/DEVELOPMENT.md`. Mutation-check the test. Commit through the gate.

### Task 8: Re-score, record

- [ ] Measure (strict errors 0; `same-ast` over the range; explicit `any` by file; test counts), write the log's 4d
  paragraph, phase table and open items, re-score Readability, commit `docs: record phase 4d`.

### Task 9: Review and report

- [ ] One fresh reviewer on the range with this plan, the spec, the Review Focus verbatim and the ledger's rulings;
  one fix pass; the report with "Rulings I made" and "Deferred minors". Ask before any push.
