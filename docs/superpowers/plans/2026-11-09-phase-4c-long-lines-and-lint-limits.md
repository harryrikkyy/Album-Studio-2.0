# Phase 4c: No line over 120 characters, and the limits as lint errors, Implementation Plan

> **For agentic workers:** Carry out this plan task by task, inline. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split every line ESLint reports over 120 characters (304 today, in 117 files) with no behaviour change, then make `max-len` 120 and `complexity` 20 ESLint errors for every linted file and retire the readability ratchet, whose baseline is then empty. The 14 interface functions still above complexity 20 belong to phase 5 and are recorded in `eslint-suppressions.json` until then.

**Architecture:** Prettier already holds code to 120 columns. What it leaves is long strings, template literals, test names, JSX attribute values and class lists, comments and JSDoc, and the code inside template literals that a child process or a dev page runs. Strings are split at a space and joined with `+`, without changing a character. A proof tool parses each changed file before and after, folds joined string pieces back together, and requires the two syntax trees to be equal, so a formatting commit can't hide a change. Reflowed JSDoc is proved by the declaration files TypeScript emits and by the strict typecheck's errors. The limits then become ESLint errors, pinned by a test that reads the configuration the gate uses.

**Tech Stack:** Node 22, ESLint 10 (core `max-len` and `complexity`), `@typescript-eslint/typescript-estree` and TypeScript's compiler API (both already installed), Prettier, `node:test`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-28-quality-above-nine-design.md` (phase 4, item 4c).

## Global Constraints

- Repo `/Volumes/Harry/works/albumStudio-photocraft`, branch `codex/album-quality-improvement`, which maps onto the public repo's `main`. Push only when the user asks, with `git push origin codex/album-quality-improvement:main`, fast-forward only; never `git push origin HEAD`. Don't amend or rewrite anything already pushed.
- `R=/Volumes/Harry/works/albumStudio-photocraft`. `S=<this session's scratchpad>/phase4c` (on the boot volume; `/private/tmp` empties on restart). `E=$R/.superpowers/evidence/phase-4c` holds the scripts, logs and ledger (`workspace/progress.md`), git-ignored. `$E/scripts/rebuild-scratch.sh` remakes the copies in `$S` after a restart.
- After the 2026-11-07 reset: Node 22 is `$HOME/.local/node22/bin` (prefix `PATH`), and git has no global identity, so commits set `GIT_AUTHOR_*` and `GIT_COMMITTER_*` to `harryrikkyy <49817064+harryrikkyy@users.noreply.github.com>`, as in the history.
- This shell is zsh: `status` is read-only, `echo ======` fails, quote globs. Foreground `sleep` is blocked; `gh` and `timeout` aren't installed.
- Backend tests need the engine: `BIN="$R/native/dist/Album Studio Latest.app/Contents/Resources/bin"; export ALBUM_STUDIO_PHOTOCRAFT_CLI="$BIN/photocraft-cli" ALBUM_STUDIO_RENAME_CLI="$BIN/album-studio-rename-exclusive"` (only these command-line binaries run; no app bundle is launched or replaced).
- Gate before every commit, through `$E/scripts/commit.sh`, which runs Prettier on the files, then all seven checks, and commits only on seven `ok` lines. The backend Poppler test is the only allowed failure. Repo files don't change while it runs (about 5 minutes).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Prettier sets the layout. No new line over 120 characters.
- Never restore a file with uncommitted changes from git. Nothing is permanently deleted, and Firebase production is never touched.
- The user's albums under `/Volumes/Harry/ALBUM BOOKINGS` are never opened. `/Volumes/Harry` is nearly full: copies and scratch go to the boot volume only.
- `native/scripts/engine/pin.json` is never edited, and no engine is built.
- Spec 4c, verbatim: "Split the lines Prettier leaves over 120 characters (strings, regular expressions, comments). Make `max-len` 120 and `complexity` 20 ESLint errors, and retire the readability ratchet once its baseline is empty."
- Spec, phase 4's "Done when", verbatim: "no line exceeds 120 characters and no function exceeds complexity 20 in any JavaScript or TypeScript under `src/`, `test/`, `server/`, `native/backend`, `native/contracts`, `native/scripts` and `native/ui`, tests included, and the strict backend typecheck passes in CI. Generated files, such as `native/contracts/types.ts`, are still formatted but are exempt from both limits and listed as such in the ESLint config." (Complexity in `native/ui` is phase 5's; the strict typecheck is 4d's.)
- Spec, line 189, verbatim: "Each new test is mutation-checked: break the code it protects and confirm it fails."
- No behaviour change: every string a program builds keeps every character, including error messages, test names, CSS class lists, SVG and PDF text and the source a child process runs. Thrown errors, output, exit codes and written bytes stay the same. The stack text of an uncaught error in a child process (its line numbers) is outside "behaviour", as in 4b-5.
- A bug found while splitting is fixed only in its own commit after the split, with a test that fails first.

## Rulings

1. **The scope is every file ESLint lints**, which `npm run lint:eslint` names: `src test server scripts bench native`, minus the config's global ignores. That is the spec's list plus `scripts/` (3 lines), `bench/` (3) and the interface's `dev/` and build files, because an ESLint error applies to every file ESLint lints. Cost if wrong: 13 extra lines split.
2. **A string is split, never reworded; a test name is shortened instead.** A string is cut at a space, the space stays at the end of the first piece, and the pieces are joined with `+`; a template literal splits into templates, and a piece with no substitution becomes a plain quoted string. Messages and data keep every character, so the proof tool can show nothing changed. Test names are the exception (60 of the 304 lines): split, one makes Prettier break the whole call and re-indent the test body (the trial re-indented 1,398 lines of backend tests), so a test name is reworded to fit on its line, keeping its meaning and its `${…}` substitutions in order. The proof tool allows a difference only in the first argument of `test`, `it`, `describe`, `suite` or their `.skip`, `.only`, `.todo` and `t.test` forms, and logs every old and new name in `$E/logs/renamed-tests.tsv` for review. Comments and JSDoc may be reworded and reflowed. Cost if wrong: a shortened name loses a detail a reader wanted, which the renamed list shows; nothing outside the tests reads their names (only old plan documents mention a few).
3. **Proof of no change, per file (`same-ast.mjs`).** Old and new are parsed with typescript-estree (JS, TS and TSX alike). Locations, comments and raw text are dropped. A `+` chain of string literals and templates is folded into one string with its substitutions, and `(x + 'a') + 'b'` is re-associated to `x + 'ab'`, which is the same for any `x` once one side is a string. A quoted string equals a template with the same text. A JSX attribute `d="…"` equals `d={'…' + '…'}` when the text has no `&`. JSX text is compared after JSX's own whitespace rules (lines trimmed, blank lines dropped, the rest joined by one space). An empty `{/* comment */}` child is dropped. Tagged templates and regular expressions are compared as written. A file passes only if the trees are equal. Cost if wrong: a fold the tool allows that the language doesn't would hide a change; Task 1's planted differences test each fold.
4. **Code inside a template literal is compared as code.** Child-process scripts in the backend tests and the dev page's script in `native/ui/dev/fixtures.mjs` are run by Node or the browser, so their lines may be broken at safe points. The tool takes each untagged template that differs, puts a placeholder identifier in each `${…}`, parses old and new content as JavaScript (or TypeScript for `test/contract_types.test.js`), and requires equal trees. Each such template is named in the ledger with where it runs. Cost if wrong: a template that is data, not code, would pass a whitespace change; the ledger line names what runs it.
5. **JSDoc types are proved by TypeScript itself.** For backend and shared files, `types-same.sh` compares, on old and new copies: the declaration files `tsc` emits (to a temporary folder, with an explicit `rootDir`; it refuses if any `.d.ts` lands beside a source), the type TypeScript gives every declaration in both projects, exported or not (`decl-types.mjs`, 17,579 today), and the strict check's error messages without positions (2,603 errors today with `noImplicitAny` and `useUnknownInCatchVariables` on). All must be identical. Cost if wrong: a JSDoc tag that types nothing could change unseen, which changes nothing either.
6. **ESLint directive comments keep their reach.** A `// eslint-disable-next-line rule -- reason` too long for one line keeps the directive on the line above its target and moves the reason to a plain comment above it. Lint still passes with the suppressions file unchanged, which shows each directive still covers its line. Cost if wrong: none; lint fails if a directive stops covering.
7. **The rules.** `max-len: ['error', { code: 120, tabWidth: 2 }]` with no ignore options, because the spec says strings, regular expressions and comments are split; and `complexity: ['error', 20]`. Both are in the block for all JavaScript and in the TypeScript block. `native/contracts/types.ts` turns both off in its own block, commented as generated. ESLint 10 keeps the core `max-len` rule, though frozen since 8.53; the ratchet already relies on it, so no new dependency. Cost if wrong: a later ESLint major that drops `max-len` fails lint loudly, and `@stylistic/max-len` replaces it.
8. **The 14 interface functions above 20 go into `eslint-suppressions.json`** with `eslint --suppress-rule complexity`, so lint passes and the file records them; ESLint fails when a suppression is no longer needed, so phase 5 can only shrink it. Cost if wrong: none; the same 14 are already listed in the log for phase 5.
9. **The ratchet retires in the same commit as the rules.** `native/scripts/check-readability.mjs` and `readability-baseline.json` are removed with `git rm` (history keeps them), `npm run lint` becomes `npm run lint:eslint`, and `docs/DEVELOPMENT.md` says what lint enforces. The ratchet checked 160 characters and complexity 20 in four folders; the rules check 120 and 20 everywhere, so nothing gets weaker. Cost if wrong: none.
10. **A test pins the limits as the gate applies them** (`test/lint_limits.test.js`), after 4b-5's lesson that a default nothing pins can slip: ESLint's `calculateConfigForFile` for one file in each area gives both rules as errors with 120 and 20, the generated types file has both off, a 121-character line and a function of complexity 21 fail while 120 and 20 pass, the suppressions file holds `complexity` only for `native/ui/src` files, and `npm run lint` runs ESLint with `--max-warnings 0` over every linted folder. Cost if wrong: one more test file. (It was wrong in part: the final review showed one file per area can't see a per-file override, a global ignore or a blanket directive, so `fc52df2` and `f0ebcee` check every tracked file and lint with inline configuration off.)
11. **Commits go by area, lowest risk first:** shared code and scripts; backend runtime; backend tests; shared tests; the interface; then the rules. Each is proved file by file before its gate. The split commits change layout only and are added to `.git-blame-ignore-revs` in the record commit (a commit can't name its own hash). Cost if wrong: none.
12. **No mutation runs on the split commits**, since the proof shows their trees are unchanged; the proof tool is itself checked against planted differences (Task 1), and Task 7's new test is mutation-checked. Cost if wrong: a fault the tool misses goes unseen, which is why its planted-difference check covers every fold it makes.
13. **Readability is re-scored from the measurements** in Task 8. It stays at 7 unless they justify more: 4c removes the long lines, but the 14 interface functions (phase 5) and the strict typecheck (4d) remain. Cost if wrong: the scorecard is off by half a point.

## Measuring

- **Long lines and complexity.** `node $E/scripts/measure.mjs $R > $E/logs/measure-<when>.tsv` lists every `max-len` 120 and `complexity` 20 finding over the lint scope, one per line.
- **Proof.** `node $E/scripts/same-ast.mjs <old root> <new root> <files…>` prints `same` or the first difference for each file, and `embedded` for each template proved as code. Old is `$S/base-4c`, a `git archive` of the commit in `$E/logs/base.sha`.
- **Types.** `$E/scripts/types-same.sh <old root> <new root>` compares emitted declarations and strict error messages.
- **Splitter.** `node $E/scripts/split.mjs <file…>` splits the string or template that crosses column 120 on each long line, then Prettier runs, until nothing more splits; what's left is done by hand.

## Review Focus

1. **No behaviour hides in a formatting commit.** Every changed file proves `same`, every rewritten template that runs as code proves `embedded`, and anything proved by hand has a ledger line. Test: the proof tool's run over every changed file against the base, and its planted differences.
2. **The text people and programs see is unchanged.** Error messages, test names, CSS class lists, SVG path data, PDF objects and visible interface text (including the spaces around JSX expressions) keep every character. Test: the proof tool's folds and JSX rules, and the full suites.
3. **The gate enforces both limits on every linted file.** 120 and 20 as errors, the generated file exempt, only the 14 known interface functions suppressed, and the ratchet's removal weakens nothing. Test: `test/lint_limits.test.js` and its mutants.
4. **Types don't move.** Reflowed JSDoc in the checked backend files gives the same declarations and the same strict errors. Test: `types-same.sh` on each backend and shared commit.
5. **Directive comments still cover their lines.** Test: lint passes with `eslint-suppressions.json` unchanged until Task 7.

---

### Task 1: The tools

**Files (git-ignored):** create `$E/scripts/measure.mjs`, `same-ast.mjs`, `types-same.sh`, `split.mjs`, `selfcheck-same-ast.mjs`, `rebuild-scratch.sh`; copy `gate.sh` and `commit.sh` from phase 4b-5 with paths changed; `$E/.gitignore` is covered by `.superpowers/evidence/.gitignore`.

- [ ] **Step 1:** `measure.mjs` as in Measuring; record `$E/logs/measure-base.tsv` (expected 304 `max-len`, 14 `complexity`, all complexity in `native/ui/src`).
- [ ] **Step 2:** `same-ast.mjs` with Ruling 3's folds and Ruling 4's embedded-code check.
- [ ] **Step 3:** `selfcheck-same-ast.mjs`: every file in the lint scope compared with itself is `same`; each allowed edit is `same` (a string split at a space, a template split, a split on the right of `x +`, quote to template, `d="…"` to `d={'…' + '…'}`, JSX text rewrapped, a comment moved or added, `{/* … */}` added, embedded code broken after a comma); each planted difference is reported (a character changed or dropped at a split, pieces swapped, a space moved across a split, `'a' + x` against `` `a${x}` ``, a JSX space lost, a regex changed, a tagged template's text changed, a number changed, an operand reordered, embedded code changed). Expected: all as stated, written to `$E/logs/selfcheck.txt`.
- [ ] **Step 4:** `types-same.sh`: emit declarations for `native/backend` (checked config) and `src`, and the strict error messages, for two roots; prove base against base is identical.
- [ ] **Step 5:** `split.mjs` (TypeScript's parser, so one tool reads JS, TS and TSX): for each long line, the innermost string literal or template text that crosses column 120 is cut at the last space that leaves room for ` +`, never after a backslash, never inside `${…}`; a piece on the right of `+` or in a call argument, array, property, initializer, return, conditional branch or JSX container is joined bare, anything else in parentheses. Then Prettier. Expected on a scratch copy of the whole scope: the proof tool says `same` for every file it touched.
- [ ] **Step 6:** `rebuild-scratch.sh` makes `$S/base-4c` from `$E/logs/base.sha` (`fde18e0`, the last commit before 4c; this plan is committed with the record, as in 4b-5) and links `node_modules`.

### Task 2: Shared code and scripts

**Files:** the long lines in `src/` (3), `scripts/` (3), `bench/` (3), `native/scripts/` (15).

- [ ] **Step 1:** `split.mjs` on the files, then by hand: JSDoc and comments reflowed.
- [ ] **Step 2:** `measure.mjs` shows none left in these folders; `same-ast.mjs` against the base says `same` for each file; `types-same.sh` identical.
- [ ] **Step 3:** Commit `style: split long lines in the shared code and scripts`, through the gate.

### Task 3: The backend runtime

**Files:** the long lines in `native/backend/*.js` and `native/backend/lib/` (76 in 34 files; error messages, PDF objects, JSDoc).

- [ ] **Step 1:** `split.mjs`, then the JSDoc (`publication_io.js`, `verified_file.js`, `deliver.js`, `picks.js`) by hand, one tag per line.
- [ ] **Step 2:** As Task 2 Step 2, for `native/backend`.
- [ ] **Step 3:** Commit `style: split long lines in the backend`, through the gate.

### Task 4: The backend tests

**Files:** the long lines in `native/backend/test/` (122 in 46 files; test names, expected messages, child-process scripts).

- [ ] **Step 1:** `split.mjs` for strings and test names; child-process scripts in templates broken at safe points by hand (after `,`, `;`, `{`, `&&`, `||`), each listed in the ledger with what runs it.
- [ ] **Step 2:** As Task 2 Step 2; every rewritten template proves `embedded`.
- [ ] **Step 3:** Commit `style: split long lines in the backend tests`, through the gate.

### Task 5: The shared tests

**Files:** the long lines in `test/` (38 in 6 files; the architecture rows' miniature sources, TypeScript in `contract_types.test.js`).

- [ ] **Steps 1–3:** As Task 4, committing `style: split long lines in the shared tests`.

### Task 6: The interface

**Files:** the long lines in `native/ui` (44: 33 in `src/`, 3 in `test/`, 8 in `dev/`).

- [ ] **Step 1:** `split.mjs`; then by hand: the SVG paths in `SignIn.tsx` as `d={'…' + '…'}`, class lists as joined templates, JSX text rewrapped, the two long directive comments as in Ruling 6, and the dev page's script broken at safe points.
- [ ] **Step 2:** As Task 2 Step 2 (no `types-same.sh`; the interface's own typecheck is in the gate).
- [ ] **Step 3:** Commit `style: split long lines in the interface`, through the gate.

### Task 7: The limits as errors, the ratchet retired

**Files:**

- Modify: `eslint.config.mjs`, `eslint-suppressions.json` (by ESLint), `package.json`, `docs/DEVELOPMENT.md`
- Delete (git rm): `native/scripts/check-readability.mjs`, `native/scripts/readability-baseline.json`
- Create: `test/lint_limits.test.js`

- [ ] **Step 1:** Write `test/lint_limits.test.js` (Ruling 10). Expected: fails on today's config (the rules aren't there).
- [ ] **Step 2:** Add the rules (Ruling 7), run `npx eslint --suppress-rule complexity <lint scope>` (Ruling 8), retire the ratchet (Ruling 9). Expected: the new test passes, `npm run lint` passes, `measure.mjs` shows 0 `max-len` and the 14 known `complexity`.
- [ ] **Step 3:** Mutation-check the test: weaken each rule (`121`, `'warn'`, `21`, rule removed from one block), exempt one more file, drop a folder from the lint script, add a suppression outside `native/ui`. Expected: each fails the test; results in `$E/logs/lint-mutants.txt`.
- [ ] **Step 4:** Commit `build: make 120 columns and complexity 20 lint errors`, through the gate.

### Task 8: Re-score, record

**Files:** Modify `QUALITY_IMPROVEMENT_LOG.md`, `.git-blame-ignore-revs`, this plan.

- [ ] **Step 1: Measure.** `measure.mjs` (0 `max-len`, 14 suppressed `complexity`); the proof over the whole range against the base; shared and backend test counts.
- [ ] **Step 2: Log.** A 4c paragraph: lines before and after by area, how they were split, the proof and what it covered, templates proved as code, the rules and the test, what was retired. Phase table: 4c done, the last row `4d, 5–7`. Re-score Readability (Ruling 13). Open items: anything found.
- [ ] **Step 3:** Add the five split commits to `.git-blame-ignore-revs`, then commit `docs: record phase 4c` through the gate.

### Task 9: Review and report

- [ ] **Step 1: One fresh reviewer.** One fresh Opus reviewer on the phase's range, with this plan, the spec, the Review Focus verbatim and the ledger's `Ruling:` lines. Ask it to plant its own differences against the proof tool and its own mutants against `test/lint_limits.test.js`.
- [ ] **Step 2: One fix pass.** Sort the findings by what a person gets. Critical and Important are fixed, each with a test that fails first, the whole gate, and a commit of its own. Minors go to the ledger as `Final: minor (deferred): …`; every item the reviewer declined to judge gets a `Final: Ruling:` line.
- [ ] **Step 3: Report.** List "Rulings I made", each with its cost if wrong, and "Deferred minors". Ask before any push.
