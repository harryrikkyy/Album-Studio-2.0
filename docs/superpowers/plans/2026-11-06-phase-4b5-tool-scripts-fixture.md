# Phase 4b-5: Simplify the tool scripts and the test fixture, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the 10 functions above complexity 20 in the tool scripts and the colour test fixture down to 20 or less, with no behaviour change, and fix the three bugs found while planning. This is the last of phase 4b's five batches; the 14 functions left above 20 are all in the interface, for phase 5.

**Architecture:** As in 4b-4: each function is pinned from exact branch marks, the pins are proved with both kinds of mutant, then the function is split into named helpers in its own module, and old and new are compared. Two of the scripts run `main()` when loaded, so they are pinned and compared as child processes. The architecture checker, which gates every commit, goes last.

**Tech Stack:** Node 22, `node:test`, the repository's ESLint 10 complexity rule, espree and TypeScript's parser, ag-psd 31.0.2 and sharp for the audit tools' inputs, and the 4b-4 tools. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-28-quality-above-nine-design.md` (phase 4, item 4b).

## Global Constraints

- Repo `/Volumes/Harry/works/albumStudio-photocraft`, branch `codex/album-quality-improvement`, which maps onto the public repo's `main`. Push only when the user asks, with `git push` or `git push origin codex/album-quality-improvement:main`, fast-forward only; never `git push origin HEAD`. Don't amend or rewrite anything already pushed.
- `R=/Volumes/Harry/works/albumStudio-photocraft`. `S=/private/tmp/claude-501/-Volumes-Harry-works-albumStudio-photocraft/2821a411-2a3f-4a06-90c0-a3e281d60cf7/scratchpad/phase4b5`. `E=$R/.superpowers/evidence/phase-4b5` holds the scripts, logs and ledger (git-ignored). Copies of the code live in `$S`, and `$E/scripts/rebuild-scratch.sh` remakes them after a reboot.
- This shell is zsh: `status` is read-only, `echo ======` fails, quote globs, use `/usr/bin/grep`, and `setopt null_glob` before a glob that may match nothing. `gh` and `timeout` aren't installed. Foreground `sleep` is blocked. An `rm` on a variable path is written `"${M:?}"`. Commands start with `cd $R`.
- Backend tests need the engine: `BIN="$R/native/dist/Album Studio Latest.app/Contents/Resources/bin"; export ALBUM_STUDIO_PHOTOCRAFT_CLI="$BIN/photocraft-cli" ALBUM_STUDIO_RENAME_CLI="$BIN/album-studio-rename-exclusive"`.
- Gate before every commit, through `$E/scripts/commit.sh`, which commits only on seven `ok` lines. The backend Poppler test is the only allowed failure. Repo files don't change while it runs.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Prettier sets the layout. New lines stay within 120 characters.
- Never restore a file with uncommitted changes from git. Mutation and fault checks run on separate copies.
- Nothing is permanently deleted, and Firebase production is never touched.
- The user's albums under `/Volumes/Harry/ALBUM BOOKINGS` are never opened, and no app bundle in `native/dist` is launched or replaced. `/Volumes/Harry` is nearly full and the user needs the space for a re-render: tests and copies write only to the boot volume (`os.tmpdir()` and `$S`).
- The engine pin stays as it is: `native/scripts/engine/pin.json` is never edited, and no engine is built or run. `readPin`'s tests use pins they write to a temporary folder.
- Mutation runs use at most 3 workers, so a render the user starts isn't starved.
- Spec 4b, verbatim: "Refactor every runtime function above complexity 20 (48 today) to 20 or less by extracting named helpers and predicates. Each extracted pure predicate is compared with the original on random inputs; every refactored file runs the full backend suite."
- Spec, line 189, verbatim: "Each new test is mutation-checked: break the code it protects and confirm it fails."
- No behaviour change: identical return values, thrown errors (name, message, code), violation and issue order, written files byte for byte, standard output and standard error line for line, exit codes, and child processes run in the same order with the same arguments. The null-checked typecheck stays at zero errors. Extra microtask ticks and the stack text of an uncaught error are outside "behaviour".
- A bug found while pinning or splitting is fixed only in its own commit after the unchanged refactor, with a test that fails first.

### Rulings

Each ruling has its cost if wrong.

1. **The batch is these 10 functions** (measured 2026-11-06 on `423e99c`; 24 functions above 20 remain repo-wide, so 14 should remain after this batch, all in `native/ui`). "Marks" counts branch outcomes in the base code, from `$E/logs/marks-base.txt`, reached by today's tests.

   | Module:line | Function | Complexity | Lines | Marks hit |
   | --- | --- | --: | --: | --: |
   | `native/scripts/check-architecture.mjs:349` | `checkArchitecture` | 135 | 316 | 181/254 |
   | `native/backend/test/color_edge_fixtures.js:229` | `rawPsd` | 40 | 113 | 58/59 |
   | `scripts/audit_templates.js:104` | `walk` (inside `auditFile`) | 29 | 42 | 0/70 |
   | `native/scripts/generate-native-contracts.mjs:43` | `inspect` (inside `nativeContracts`) | 29 | 26 | 57/64 |
   | `native/scripts/engine.mjs:42` | `readPin` | 27 | 37 | 47/64 |
   | `native/scripts/check-architecture.mjs:173` | `staticStrings` | 26 | 38 | 30/60 |
   | `scripts/colormatch.js:96` | `main` | 25 | 159 | 0/55 |
   | `native/scripts/check-architecture.mjs:254` | `usesValidator` | 25 | 42 | 35/58 |
   | `native/scripts/generate-contract-types.mjs:30` | `type` (inside `generateContractTypes`) | 23 | 24 | 52/56 |
   | `scripts/audit_templates.js:178` | `main` | 22 | 82 | 0/61 |

   460 of 801 outcomes are reached today. The two audit scripts have no tests at all. Cost if wrong: none; the list is measured.

2. **This plan runs straight after phase 4b-4's fix pass.** On 2026-11-06 the user said "now continue with plan", so there is no separate approval step before Task 1. Nothing is pushed without asking. Cost if wrong: the user can stop after any task and keep or drop what's committed.
3. **One method for every function, as in 4b-4:**
   - (a) Pin: table-driven tests until the marks report shows no unhit outcome, apart from Ruling 5's list.
   - (b) Prove the pins with `mutate.mjs` and `rmut.mjs` (`await,swap,delete,order,tryless`), on the pin file first. Each survivor gets a new row, or a run on the whole suite and a stated reason in `$E/logs/survivors.md`. A timed-out mutant counts only if it's a real hang (120-second limit, each named and rerun). Every chain of checks gets rows that break neighbouring pairs, so the order is pinned.
   - (c) Commit the pins, separately and first.
   - (d) Split into named helpers in the same module, keeping every exported name and signature.
   - (e) Compare old and new with the task's tool, and prove the comparison with sampled mutants of both kinds.
   - (f) Check that the function and every new helper are at 20 or less.
   - (g) Re-record the readability baseline, run the gate, commit.

   Cost if wrong: none; each step is a check.

4. **The tools need three changes, all in Task 1.** The batch is in ES modules with a `#!` first line, the pins run from the repository root rather than `native/backend`, and two of the functions are private to their module. So: the parsers read `.mjs` as modules and skip a `#!` line; `mutate.mjs` and `rmut.mjs` take `MUT_CWD`; and `private-copy.mjs` writes a scratch copy of a module that also exports named private functions, for the comparisons only. Cost if wrong: a tool that reads the wrong file shows 0 marks or 0 mutants, which Task 1's checks catch.
5. **These outcomes can't be reached, and are the only ones a function may leave unhit:**
   - `walk:132` (`n.smartObject` true): ag-psd 31.0.2 reads a smart object into `placedLayer` and never sets `smartObject` (no file in `node_modules/ag-psd/dist` names it).

   Added while pinning, each with its reason in the ledger (line numbers in 423e99c):

   - `walk:109` and `walk:119` (`n.blendMode` false): ag-psd sets a blend mode on every layer and group ('normal', 'pass through').
   - `walk:124` (`n.text.style` false, and `.font` false) and `walk:125` (`if (f)` false): ag-psd gives every text layer a style and a font, AdobeInvisFont when none was written.
   - `walk:130` (`n.adjustment.type` false, and its 'unknown'): every adjustment ag-psd parses has a type.
   - `walk:138` (`e` false): an effect list never holds an empty entry.
   - `walk:139` (`list` false): ag-psd sets an effect's key only with a value, and `disabled` only when true.
   - `main:220` (`r[k]` false) and `main:249` (`r.fonts` false, and its `[]`): every readable file's entry has every list, made by the script itself.
   - `usesValidator:265` (`ts.isNamespaceImport(named)` false): an import's named bindings are always named imports or a namespace.

   Another outcome joins this list only with a stated reason in the ledger. Cost if wrong: a dead branch goes unpinned, which can't change behaviour.

6. **Three real bugs were found while planning, and are fixed in their own tasks after the unchanged split:**
   - `audit_templates.js` never counts a bevel. Its hard-effect list names `bevelEmboss`, but ag-psd calls the effect `bevel` (`LayerEffectsInfo` in `node_modules/ag-psd/dist/psd.d.ts`), so a template whose only hard effect is a bevel is reported as needing nothing beyond what already works, although the report's own label says "hard (bevel, gradient, glow)". A probe PSD with an enabled bevel gave `effectsHard: []` and "0/1". Fixed in Task 3.
   - `colormatch.js` turns `--threshold 0` into 10, because `parseInt(…) || 10` treats 0 as missing. Someone asking for every changed pixel gets only those more than 10 apart. Fixed in Task 5; a threshold that isn't a number still falls back to 10.
   - `audit_templates.js` counts the effects of a layer whose effects are all switched off. ag-psd reports that switch as `effects.disabled`, and the audit never reads it, so a template whose effects are hidden in Photoshop is reported as needing them. A probe PSD with `disabled: true`, an enabled outer glow and an enabled drop shadow gave one hard effect and one effect. Fixed in Task 3, in its own commit.

   - Not fixed here: ag-psd 31.0.2 refuses to read CMYK and Lab files ('Color mode not supported: CMYK'), so such a template is listed as a failed file naming its mode, and never reaches the report's 'Not RGB (CMYK/Lab …)' row. Counting it there needs a decision about what to say for layers that can't be read, so it goes to the log's open items.

   Cost if wrong: a small behaviour change in a tool a person runs by hand, each with its own test and commit.

7. **The two audit scripts are pinned and compared as child processes.** Both run `main()` when loaded, and adding a `require.main` guard would change what they do when required, so they are run as a person runs them, with their output, exit code and written files compared. Cost if wrong: slower tests (each row starts Node), about 15 seconds in all.
8. **`rawPsd`'s behaviour is the bytes it writes.** The colour tests use it to test the engine's PSD reader, so a different but valid encoding would quietly test different reader paths. The pins read each file back with a small reader in the test, and spell out the exact PackBits bytes for runs; the comparison is byte for byte. Cost if wrong: none beyond the extra reader.
9. **Report lines that carry sharp's numbers are pinned exactly.** CI runs on `macos-15` (Apple silicon), as this Mac does, with the same locked sharp, and the inputs are uniform blocks wherever possible, so a blur or resize has nothing to round. Cost if wrong: a CI failure on a different runner, fixed by giving those rows a tolerance.
10. **Comparison tools, by the kind of function:**
    - Pure predicates (`verdictOf`, `readPin`'s checks, `staticStrings`, `usesValidator`): `compare.mjs` on random inputs, seeded, with a tally showing every message occurred.
    - Code that reads files (`readPin`, the two generators): a temporary root per input, comparing the result or the thrown error.
    - The audit scripts: random inputs run through old and new scripts, comparing output, exit code and written files.
    - `rawPsd`: every option combination, byte for byte.
    - `checkArchitecture`: the real repository, plus random miniature repositories with random policies, comparing the whole result.

    Each must catch sampled mutants of the new code. Cost if wrong: a scenario that never reaches a branch hides a difference; a run on a marked copy shows what each tool reached.

11. **Tasks go in order of risk, lowest first:** the two hand-run scripts, the test fixture, the generators (whose output the gate checks), the engine pin, and last the architecture checker, which gates every commit. Cost if wrong: none; each task commits on its own.
12. **This plan lists each pin's input and expected result, and each helper's signature, rather than the full source**, as in 4b-4. Cost if wrong: a later reader has the commits, not this plan, for the exact code.
13. **The readability baseline is re-recorded once per task**, after its complexity findings fall. Cost if wrong: none.

## Measuring

- **Marks.** `$E/scripts/marks.sh <test files>` copies today's tests into `$S/marked-4b5` (base code, marked), runs shared tests from the root and backend tests from `native/backend`, and writes `$E/logs/marks-now.txt`. `MARKS_FRESH=1` clears earlier hits first.
- **Mutants.** `$E/scripts/mutants.sh <name> <file> <line> <function names> <test files>`, every path from the repository root, writes `$E/logs/mutants-<name>.txt` and `$E/logs/rmut-<name>.txt`, choosing `MUT_CWD` from the test files' folder.
- **Whole suite.** `$E/scripts/full.mjs <list.json> <workers> <copies>` runs chosen survivors on the whole suite of the pin file's side (`node --test test/*.test.js` from the root, or the backend suite).
- **Complexity.** `node $E/scripts/complexity.mjs > $E/logs/complexity.tsv`, and `node $E/scripts/fn-complexity.mjs <file>`.
- **Old against new.** The old version is `$S/base-4b5`, a `git archive` of the commit in `$E/logs/base.sha`, with `node_modules` symlinked.

## Review Focus

1. **The architecture gate still refuses what it refused.** A split that skips a section, stops early after a thrown error, or reorders the contract checks would let a forbidden import, an unpackaged runtime file, an undeclared protocol method or stale generated types through every later commit, silently. Test: Task 10's rows for each violation code, its all-sections order row, and the comparison over random repositories.
2. **An unsafe engine pin is still refused before anything uses it.** A credentialed or plain-HTTP source, a bundle outside the manifest's folder, a ref that isn't a branch, an unsupported contracts version or a checksum mismatch must each stop `readPin`, in today's order, before setup clones or builds anything. Test: Task 8's rows and first-failure pairs.
3. **Generated code doesn't move.** `native/contracts/types.ts` and the generated Rust contracts must stay byte-identical for every schema, including shapes the repository doesn't use yet; the gate's `--check` covers only today's schema. Test: Task 7's comparison over random schemas.
4. **The colour tests keep testing the same files.** `rawPsd` must write byte-identical PSDs for every option set, or the engine's PSD reader is tested against different bytes without anyone noticing. Test: Task 6's byte-for-byte sweep.
5. **The audit scripts keep their answers.** A person or script reading `colormatch`'s exit code (0 match, 1 differences, 2 error) or `audit_templates`' JSON report gets the same answers, apart from the three fixes. Test: Tasks 2 and 4's child-process rows and comparisons.

---

### Task 1: The tools

**Files:**

- Modify (git-ignored): `$E/scripts/mark.mjs`, `mark-report.mjs`, `mutate.mjs`, `rmut.mjs`, `mutants.sh`, `full.mjs`, `marks.sh`, `rebuild-scratch.sh`
- Create (git-ignored): `$E/scripts/private-copy.mjs`

**Interfaces:**

- Produces: `marks.sh` and `mutants.sh` as in Measuring; `private-copy.mjs <module> <names…>` writing `<module minus .mjs>.private.mjs` beside it, the same code plus `export { names }`.

- [ ] **Step 1:** Write `git rev-parse HEAD` (after 4b-4's fix pass) to `$E/logs/base.sha`. If it differs from `423e99c` in any of the seven batch files, rebuild `$S` with `rebuild-scratch.sh` and re-measure `marks-base.txt`; otherwise keep today's.
- [ ] **Step 2:** `mark.mjs`, `mark-report.mjs`, `mutate.mjs` and `rmut.mjs` parse `.mjs` files as modules, and treat a `#!` first line as a comment (`mark.mjs` puts its preamble after it). `mutate.mjs` and `rmut.mjs` run tests with `cwd` set to `MUT_CWD`, defaulting to `native/backend`. `mutants.sh` takes test paths from the repository root: for `native/backend/test/…` it sets `MUT_CWD` to `native/backend` and passes the paths without that prefix, otherwise `MUT_CWD` is `.`. It refreshes `test/`, `scripts/`, `native/scripts/` and `native/backend/test/` in each copy. `rmut.mjs` takes `name@line` where a name repeats in a file (`walk@104`, since `findPsds` has its own `walk`). `full.mjs` takes the suite command from the list.
- [ ] **Step 3:** Prove each tool on one small known case: a deliberately broken comparison in `readPin` must show as a mutant caught by `test/engine_pin.test.js` from the root; a `private-copy.mjs` of `check-architecture.mjs` must import and expose `staticStrings`.
- [ ] **Step 4:** Ledger: the base commit, tools ready. No commit; these are evidence tools.

### Task 2: `audit_templates.js`: `walk` and `main`

**Files:**

- Create: `test/audit_templates.test.js`
- Modify: `scripts/audit_templates.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/sweep-audit.mjs`

**Interfaces:**

- Consumes: `node scripts/audit_templates.js <folders|files…> [--json <file>]`, run with `spawnSync` from the repository root.
- Produces: the script's output, exit codes and JSON report unchanged; new module-level helpers below.

- [ ] **Step 1: Pin `walk`.** Each row writes small PSDs with ag-psd's `writePsd` (the script's own canvas shim) into a temporary folder, runs the script with `--json`, and asserts the file's whole report entry:
  - An empty document: every count 0, every list empty, `fonts` `[]`.
  - Groups: a group counts in `groups`, not `layers`, and its children are walked, nested twice. A group's `hue`, `saturation`, `color` and `luminosity` are listed as `name:mode`; `pass through` and `normal` aren't.
  - Layers: `hidden`, `clipping`; frame names `ToolkitHFrame`, `toolkitvframe 2` and `TOOLKITHFRAME` count, `Toolkit frame` doesn't; each unsupported blend mode on a layer, and `multiply`, which isn't listed.
  - Text: a font is listed once however many layers use it, and two fonts in the order first met.
  - An adjustment layer is listed with its type.
  - A placed layer counts as a smart object.
  - Effects: each name in both lists, enabled and disabled; an array with one enabled entry among disabled ones counts once; `scale` is skipped. Today an enabled `bevel` is counted nowhere, the row named for that.
  - Effects all switched off (`disabled: true` on the layer's effects): today each enabled effect is still counted, the row named for that.
  - A file that isn't a PSD: `ok: false`, 'not a PSD (bad signature)'. A truncated PSD: `ok: false` with ag-psd's message and the header fields.
- [ ] **Step 2: Pin `main`,** asserting standard output, standard error and the exit code:
  - No arguments, and `--json out.json` with no folder: the usage line on standard error, exit 1. `--json` as the last argument: no report written.
  - A folder with no PSDs: 'no .psd files found', exit 1. A folder that doesn't exist: exit 1 with `ENOENT` in standard error (the stack text isn't compared).
  - Discovery: a `.PSD` name is found; dot-files and dot-folders are skipped; a folder 7 levels down is skipped and 6 isn't; a file named directly is audited whatever its name.
  - 'Auditing 1 template…' and '2 templates…'.
  - Each flag: Greyscale mode, 16-bit, hard effects, effects, adjustment layers, blends, smart objects, each alone and all together; a name longer than 34 characters; 100 layers.
  - The blockers table with no successful file (`0/0`, no percentage), with some, and the clean count. Fonts: none (no fonts section), and several across files, sorted.
  - `--json`: the written array, failed files included, and its line.
  - Greyscale and 16-bit files patch the header of an ag-psd file (offsets 24 and 22). CMYK, Lab, mode 5 and mode 12 files, patched the same way, fail to read: their failed-file lines, with the mode ag-psd names, are pinned. A 4-byte `8BPS` file fails with ag-psd's bounds message and a zeroed header.
- [ ] **Step 3:** `marks.sh test/audit_templates.test.js`. Expected: `walk` 69/70 with Ruling 5's outcome, `main` 61/61. `mutants.sh audit-walk scripts/audit_templates.js 104 walk@104 test/audit_templates.test.js` and `mutants.sh audit-main scripts/audit_templates.js 178 main test/audit_templates.test.js`; rows or reasons. Commit `test: pin the template audit`.
- [ ] **Step 4: Split, at module level:** `walkLayers(nodes, r)`; `countGroup(node, r)`; `countLayer(node, r)`; `countEffects(node, r)` with `effectEnabled(list) → boolean`; `auditArgs(argv) → { roots, jsonOut }`; `fileFlags(r) → string[]`; `printFileLine(r, file)`; `printBlockers(ok)`; `isClean(r) → boolean`; `printFonts(ok)`. `main` keeps the order: arguments, discovery, the per-file lines, blockers, clean count, fonts, JSON.
- [ ] **Step 5:** `sweep-audit.mjs`: 300 random libraries (random layer trees mixing every feature above, bad and truncated files, hidden and deep folders) and random arguments, run through the old and the new script, comparing standard output, standard error without stack lines, the exit code and the JSON file. Expected: 0 differences, and 40 sampled mutants of each kind caught.
- [ ] **Step 6:** Complexity 20 or less, baseline, commit `refactor: split the template audit`.

### Task 3: The template audit counts a bevel

**Files:**

- Modify: `scripts/audit_templates.js`, `test/audit_templates.test.js`

- [ ] **Step 1: Write the failing test.** An enabled `bevel` is listed in `effectsHard` as `name:bevel`, the file's line shows `1 hard-effect`, and the hard-effects row reads `1/1 (100%)`. The Task 2 row that pinned today's answer becomes this row.
- [ ] **Step 2:** Run it. Expected: FAIL, `effectsHard` is `[]`.
- [ ] **Step 3: Fix.** `EFFECTS_HARD` names `bevel`, as ag-psd does.
- [ ] **Step 4:** The test passes, then the shared suite. Commit `fix: count a bevel as a hard effect in the template audit`.
- [ ] **Step 5: Switched-off effects, in their own commit, the same way.** The failing row: a layer with `disabled: true` and enabled effects lists none, and its line shows no effect flags; it fails today with one hard effect and one effect. The fix: `countEffects` returns before the loop when `effects.disabled` is true. Commit `fix: skip switched-off effects in the template audit`.

### Task 4: `colormatch.js`: `main`

**Files:**

- Create: `test/colormatch.test.js`
- Modify: `scripts/colormatch.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/sweep-colormatch.mjs`, `$E/scripts/cmp-verdict.mjs`

**Interfaces:**

- Consumes: `node scripts/colormatch.js <reference> <candidate> [--out <dir>] [--threshold N]`.
- Produces: the same output, exit codes and files; helpers below.

- [ ] **Step 1: Pin**, with PNGs made by sharp in a temporary folder, asserting every output line, standard error and the exit code:
  - Fewer than two paths: the usage line, exit 2. A missing reference, then a missing candidate: 'Not found: <path>', exit 2, the reference checked first. A file that isn't an image: 'colormatch failed: <message>', exit 2.
  - Identical images: '✅ STRONG MATCH', exit 0.
  - Size: a larger reference is compared at the candidate's size, a larger candidate at the reference's, and equal pixel counts in different shapes at the reference's.
  - The four verdicts: a uniform shift of 2 (strong, exit 0); a ±6 checkerboard, whose blur collapses (match, exit 0); halves at +8 and −8, which survive the blur (close, exit 1); a uniform shift of 10, and halves at ±20 (divergent, exit 1).
  - Diagnosis lines: a greyscale image against a colour one (colourspace); one image with an embedded profile and a shift of 3 (ICC line only), and of 5 (ICC and systematic shift); a shift of 5 with no profiles (systematic shift only).
  - `--threshold 25` changes the `pixels Δ>25` line; `--threshold abc` falls back to 10; today `--threshold 0` gives 10, the row named for that.
  - `--out`: both files written, with their sizes (W×H and (2W+8)×H) and pixel values at a few points, and the two 'wrote:' lines. Without it, the tip line. `--out` as the last argument: no files and the tip line.
  - Density: an image with 300 dpi metadata and one without ('?dpi').
- [ ] **Step 2:** `marks.sh test/colormatch.test.js`, expected 55/55; `mutants.sh colormatch scripts/colormatch.js 96 main test/colormatch.test.js`; rows or reasons. Commit `test: pin the colour match report`.
- [ ] **Step 3: Split, at module level:** `inputPaths(args) → [reference, candidate]`, exiting as today; `comparisonSize(refInfo, candInfo) → { width, height }`; `pixelStats(ref, cand, threshold) → { mae, signed, rmse, maxDelta, overThreshold, heat }`; `printReport(refInfo, candInfo, size, stats, threshold, blurMae)`; `printDiagnosis(refInfo, candInfo, maxSignedBias)`; `verdictOf(overallMAE, maxSignedBias, blurMae) → { verdict, code }`; `writeArtifacts(out, heat, refPath, candPath, size)`. `main` keeps the order of reads, prints, writes and the exit.
- [ ] **Step 4:** `cmp-verdict.mjs`: `verdictOf` old (lifted from the base `main` as a pure function in the tool) against new on 1,000,000 random triples, with 4, 3, 6 and 12 and their neighbours weighted in. `sweep-colormatch.mjs`: 500 random image pairs (sizes 1 to 40, shifts, noise, halves, checkerboards, greyscale, profiles, density, alpha) and random arguments, comparing standard output, standard error, the exit code and the written files byte for byte. Expected: 0 differences, and 40 sampled mutants of each kind caught.
- [ ] **Step 5:** Complexity, baseline, commit `refactor: split the colour match report`.

### Task 5: `--threshold 0` means 0

**Files:**

- Modify: `scripts/colormatch.js`, `test/colormatch.test.js`

- [ ] **Step 1: Write the failing test.** Images differing by 1 on every pixel with `--threshold 0`: `pixels Δ>0` reads `100.00%`. The Task 4 row that pinned today's answer becomes this row; `--threshold abc` and a missing value still give 10.
- [ ] **Step 2:** Run it. Expected: FAIL, the line reads `pixels Δ>10` and `0.00%`.
- [ ] **Step 3: Fix.** `parseArgs` keeps a parsed threshold when it is a finite number, 0 included, and uses 10 otherwise.
- [ ] **Step 4:** The test passes, then the shared suite. Commit `fix: let colormatch take a threshold of 0`.

### Task 6: `rawPsd`

**Files:**

- Create: `native/backend/test/color_edge_fixtures.test.js`
- Modify: `native/backend/test/color_edge_fixtures.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/sweep-psd.mjs`

**Interfaces:**

- Consumes: `rawPsd(file, options)` as the colour tests call it.
- Produces: `rawPsd` unchanged; helpers below, private to the fixture module.

- [ ] **Step 1: Pin,** reading each written file back with a small reader in the test (header fields, the resource ids in order, the layer section, the compression field, and the image data decoded from raw, PackBits, zip and zip with prediction) and checking it holds the given samples:
  - Depth 8 and 16; modes 1, 3, 4 and 9 with their channel counts; CMYK written inverted, and with a fifth channel premultiplied into the four inks.
  - Version 1 and 2: the PackBits row counts in 2 or 4 bytes, and the layer section's lengths in 4 or 8.
  - A profile (resource 1039) and `realMerged` of `null`, `true` and `false` (resource 1057, flag byte).
  - `alphaDeclared`: the negative layer count and the empty layer record, in both versions.
  - Compression 0 to 3, each at depth 8 and 16.
  - Exact PackBits bytes for a run of 2 (literal), 3, 127, 128, 129 and 300 identical bytes, and for a literal run longer than 128.
- [ ] **Step 2:** `marks.sh native/backend/test/color_edge_fixtures.test.js`, expected 59/59; `mutants.sh rawpsd native/backend/test/color_edge_fixtures.js 229 rawPsd native/backend/test/color_edge_fixtures.test.js`; rows or reasons. Commit `test: pin the raw PSD fixture`.
- [ ] **Step 3: Split:** `psdHeader(version, channels, height, width, depth, mode)`; `psdResources(profile, realMerged)`, with its length prefix; `planarSamples(values, { channels, mode, depth, width, height })`; `packBitsRows(planar, { channels, height, rowBytes, version })`; `deflatePlanes(planar, { compression, channels, height, width, depth })`; `alphaLayerSection(version, alphaDeclared)`. `rawPsd` keeps its defaults and the order of the parts.
- [ ] **Step 4:** `sweep-psd.mjs`: every combination of depth, mode, channels (1 to 5), version, compression, profile, `realMerged` and `alphaDeclared`, at widths 1, 3, 127, 128, 129 and 300, with random, uniform and long-run samples, comparing the files byte for byte. Expected: 0 differences, and 40 sampled mutants of each kind caught.
- [ ] **Step 5:** The whole backend suite, complexity, baseline, commit `refactor: split the raw PSD fixture`.

### Task 7: The two contract generators: `type` and `inspect`

**Files:**

- Create: `test/contract_schema_rules.test.js`
- Modify: `native/scripts/generate-contract-types.mjs`, `native/scripts/generate-native-contracts.mjs`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/cmp-schema.mjs`

**Interfaces:**

- Consumes: `generateContractTypes(root)` and `nativeContracts(root)` on a temporary root holding `native/contracts/album-studio.schema.json` and `contract-manifest.json`, with the node under test in `$defs`.
- Produces: both exports unchanged; helpers below.

- [ ] **Step 1: Pin `type`,** asserting the generated `Definitions` line or the thrown message:
  - `false` gives `never`; `true` throws 'Unchecked open schemas…'.
  - `$ref`: a definition gives `Definitions["X"]`, `JsonValue` gives `JsonValue`, `#/definitions/X` and a missing definition throw, and `~1` and `~0` in a name are decoded.
  - `const` of a string, a number, `null` and an object; `enum` of mixed values, and empty (`never`).
  - `anyOf` and `oneOf`, each item in brackets; `anyOf` wins when both are present.
  - `null`, `boolean`, `number`, `integer`, `string`; an array, and an array with no `items` (today a `TypeError`, pinned by its message).
  - Objects: properties sorted, required and optional; `additionalProperties` as a schema (index signature), `true` (throws), `false` (nothing); no fields (`Record<string, never>`); an unknown shape throws with its JSON.
  - **`first match wins`:** a row for each neighbouring pair in the chain: `$ref` then `const`, `const` then `enum`, `enum` then `anyOf`, `anyOf` then `type`.
- [ ] **Step 2: Pin `inspect`,** asserting success or the thrown message:
  - `true` and `false` pass; `null`, an array, a number and a string give 'must be an object or boolean'.
  - An unknown keyword is named. Each allowed type passes; `float` gives 'Unsupported native schema type.'
  - `const` of `null` passes and of an object fails; an `enum` holding an object fails.
  - `$ref`: `#/definitions/X`, `#/$defs/a/b` and a missing definition each give 'Unresolved native schema reference: …'.
  - `uniqueItems` with primitive `items.type` passes, with a primitive `items.enum` passes, with object items fails, and `false` is not checked.
  - Recursion into `items`, `additionalProperties`, `propertyNames`, `properties`, and `anyOf`, or `oneOf` only when there's no `anyOf`.
  - **`first failure wins`:** keyword then type, type then discriminator, discriminator then reference, reference then `uniqueItems`, `uniqueItems` then a child, and children in their order.
- [ ] **Step 3:** `marks.sh test/contract_schema_rules.test.js`, expected `type` 56/56 and `inspect` 64/64; `mutants.sh types native/scripts/generate-contract-types.mjs 30 type test/contract_schema_rules.test.js` and `mutants.sh native native/scripts/generate-native-contracts.mjs 43 inspect test/contract_schema_rules.test.js`; rows or reasons. Commit `test: pin how schemas become types`.
- [ ] **Step 4: Split.** In `generate-contract-types.mjs`: `scalarType(value) → string | undefined` for `null`, `boolean`, numbers and strings, and `objectType(value, type)` for objects; `type` keeps the chain's order. In `generate-native-contracts.mjs`: `NATIVE_KEYWORDS` at module level; `inspectNative(node, document)` with `checkNativeKeywords(node)`, `checkNativeType(node)`, `checkDiscriminators(node)`, `checkNativeReference(node, document)`, `checkUniqueItems(node)` and `nativeChildren(node) → node[]`, in today's order.
- [ ] **Step 5:** `cmp-schema.mjs`: 20,000 random schema nodes (depth up to 4, mixing valid and invalid keywords and values), each in a fresh temporary root, comparing `generateContractTypes` and `nativeContracts` output or error, old against new. Also both generators on the real repository: the same bytes. Expected: 0 differences, and sampled mutants caught.
- [ ] **Step 6:** Complexity, baseline, commit `refactor: split how schemas become types`.

### Task 8: `readPin`

**Files:**

- Create: `test/engine_pin_rules.test.js`
- Modify: `native/scripts/engine.mjs`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/cmp-pin.mjs`

**Interfaces:**

- Consumes: `readPin(file)` on a pin and bundle written to a temporary folder.
- Produces: `readPin` unchanged; helpers below.

- [ ] **Step 1: Pin**, each row one change to a valid pin, asserting the exact message or the result:
  - Valid: the result has the bundle's absolute path and `bundleRef` `refs/heads/album-studio` when it's absent or `null`.
  - 'The engine pin manifest is invalid.' for: `schema` of `2` and `'1'`; each hash field missing, a number, upper case, one character short; `rustToolchain` of `1.2`; `sourceDate` of `2026-1-1`; `features` not an array; a feature with a capital or a space. A numeric feature passes, as today.
  - The URL: not a URL (`TypeError`, 'Invalid URL'); `http:`; a user name; a password; a query; a fragment: 'Engine source must use a credential-free HTTPS URL.'
  - The bundle: not a string, `.`, `..`, absolute, with `/`, with `\`: 'Engine bundle must be beside its manifest.'
  - `bundleRef`: a number, `refs/tags/x`: 'must name a fully qualified branch'; `refs/heads/a..b`: git's refusal.
  - `contractsVersion` of `2`: 'The native contracts version is unsupported.'; `1` and absent pass.
  - A changed bundle: the checksum message.
  - **`first failure wins`:** fields then URL, URL then bundle, bundle then `bundleRef`, `bundleRef` then git's check, git's check then `contractsVersion`, `contractsVersion` then the checksum.
- [ ] **Step 2:** `marks.sh test/engine_pin_rules.test.js`, expected 64/64; `mutants.sh pin native/scripts/engine.mjs 42 readPin test/engine_pin_rules.test.js`; rows or reasons. Commit `test: pin the engine pin's checks`.
- [ ] **Step 3: Split:** `pinFieldsValid(pin) → boolean`, `credentialFree(remote) → boolean`, `bundleBesideManifest(bundle) → boolean`, `branchRef(pin) → string`, which throws as today. `readPin` keeps the order: read, fields, URL, bundle, ref, git's check, contracts version, checksum.
- [ ] **Step 4:** `cmp-pin.mjs`: 20,000 random pins breaking 0 to 3 of about 35 rules, with type and coercion cases, each written fresh, comparing the result or the error's name and message. Expected: 0 differences, every message seen, and sampled mutants caught.
- [ ] **Step 5:** Complexity, baseline, commit `refactor: split the engine pin's checks`.

### Task 9: `staticStrings` and `usesValidator`

**Files:**

- Create: `test/architecture_rules.test.js`
- Modify: `native/scripts/check-architecture.mjs`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/cmp-strings.mjs`

**Interfaces:**

- Consumes: `checkArchitecture(root, { policy, verifyCollector: false })` on a miniature repository like `test/architecture_boundaries.test.js`'s, built by a `repo(t, files, edit)` helper in the new file.
- Produces: `checkArchitecture` unchanged; helpers below.

- [ ] **Step 1: Pin `staticStrings`** through the interface's bridge calls, asserting `contracts.uiCalls` and each `DYNAMIC_PROTOCOL_METHOD`:
  - No argument: dynamic. `('alpha')`, `'alpha' as const`, `'alpha' satisfies string`: `alpha`.
  - A conditional of two names gives both, once each; with one side dynamic, dynamic; nested conditionals.
  - A parameter with a union type, with a literal type, with a default and no type; a destructured parameter is skipped and the search goes outward.
  - A constant at the top level, in a block, and in an enclosing function: by its type, by its value, through a second constant; `let` with no value: dynamic. An inner declaration hides an outer one.
  - `const m = m` and two constants naming each other: dynamic, with no endless loop.
  - The same forms through `onEvent`, for events.
- [ ] **Step 2: Pin `usesValidator`** through `validationSites`, asserting whether `RUNTIME_VALIDATION_MISSING` is reported:
  - Called through a default import, a named import, a renamed one, a namespace (`runtime.validate(x)`), and a deeper chain (`ns.a.b()`).
  - Through `require`: an identifier, a destructured binding, and a nested pattern (only plain names bound).
  - Not counted: an import from another module, `require()` with no argument or a variable, `let x` with no value, a value that isn't a call, `module.require(…)`, `load(…)`, and a call whose base isn't a name (`(0, f)(x)`, `f()()`).
  - A site that isn't in the scanned sources.
- [ ] **Step 3:** `marks.sh test/architecture_rules.test.js`, expected `staticStrings` 60/60 and `usesValidator` 58/58, or Ruling 5 grown with stated reasons (an `import` whose module isn't a string literal may not survive TypeScript's parser); `mutants.sh strings native/scripts/check-architecture.mjs 173 staticStrings test/architecture_rules.test.js` and `mutants.sh validator native/scripts/check-architecture.mjs 254 usesValidator test/architecture_rules.test.js`; rows or reasons. Commit `test: pin how the architecture check reads protocol names`.
- [ ] **Step 4: Split:** `conditionalStrings(expression, source, seen)`, `identifierStrings(expression, source, seen)`, `parameterStrings(scope, name, source, next)`, `declarationStrings(scope, name, source, next)`; `validatorBindings(source, root, file, runtime) → Set`, with `importBindings(statement, bindings)` and `requireBindings(statement, root, file, runtime, bindings)`; and `callsBinding(source, bindings) → boolean`.
- [ ] **Step 5:** `cmp-strings.mjs`, through `private-copy.mjs`: 50,000 random interface files (declarations, parameters, blocks, shadowing, conditionals, wrappers, self-references) comparing `staticStrings` on every call's argument, and 50,000 random validation sites comparing `usesValidator`. Expected: 0 differences, and sampled mutants caught.
- [ ] **Step 6:** Complexity, baseline, commit `refactor: split how the architecture check reads protocol names`.

### Task 10: `checkArchitecture`

**Files:**

- Modify: `test/architecture_rules.test.js`, `native/scripts/check-architecture.mjs`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/sweep-arch.mjs`

**Interfaces:**

- Consumes: Task 9's `repo` helper.
- Produces: `checkArchitecture(root, options)` and its result shape unchanged; helpers below, private to the module.

- [ ] **Step 1: Pin**, asserting the exact `violations` list, and `runtime` and `contracts` where a row changes them:
  - **Sources:** a parse error (each diagnostic); `MISSING_DEPENDENCY`; `ABSOLUTE_DEPENDENCY`; `FORBIDDEN_LAYER` for a target outside the root, a target in no layer, and a file in no layer ('unclassified …'); `FORBIDDEN_PACKAGE` by name, by prefix (`@electron/x`), and a builtin from the interface; a builtin from the backend passes.
  - **Reachability:** a missing entry; an entry folder that doesn't exist; a `.d.ts` and a stylesheet in a tool folder aren't entries; an entry outside the roots contributes its imports; a reached stylesheet isn't followed; a missing import target is skipped; `UNREACHABLE_MODULE`.
  - **Runtime:** a policy with no `runtime`, and with no `resources` or `entries`; a scoped package with a subpath gives `@scope/name`, a plain one `name`; builtins, relative and absolute specs aren't packages; a runtime cycle; `MISSING_RUNTIME_RESOURCE`.
  - **Collector:** run when asked and none is given, its JSON used; failing gives `COLLECTOR_FAILED` with its message; not run with `verifyCollector: false` or a given closure.
  - **Packaging:** `RUNTIME_NOT_PACKAGED`, `PACKAGE_NOT_PACKAGED`, a closure with no `files` or no `packages` (every file or package reported), and `RUNTIME_FORBIDDEN_FILE`.
  - **Contracts:** none configured (`not-configured`); an unreadable manifest, and each of the six manifest shapes refused, giving `CONTRACT_CONFIGURATION` with status `incomplete`; `SCHEMA_REFERENCE_UNRESOLVED`; duplicate registry keys; no native source; a native source with no handler; the handler last in the file and followed by another function; no native event sources; `DYNAMIC_PROTOCOL_EVENT`; `METHOD_CONTRACT_MISSING`, `METHOD_OWNER_MISMATCH` both ways, `METHOD_HANDLER_MISSING`, `UI_METHOD_UNDECLARED` both ways, `EVENT_CONTRACT_MISSING`, `EVENT_SOURCE_MISSING`; `METHOD_SCHEMA_UNRESOLVED` with `params`, `request`, `result` and `response`; `EVENT_SCHEMA_UNRESOLVED` through `data`, `schema` and the entry itself; `DOMAIN_CONTRACT_MISSING` for each key missing, not an object, and an array; `GENERATED_TYPES_MISSING`; no generator; `TYPES_PARITY_CHECK_MISSING`; `GENERATED_TYPES_DRIFT` with the generator's standard error, and with only the error message; the complete inventory.
  - **Cycles:** reported when `allowCycles` is `false`, listed but not reported otherwise.
  - **Order:** one repository breaking one rule in every section gives the violations in section order; a contract error raised after earlier contract violations keeps them before `CONTRACT_CONFIGURATION`.
- [ ] **Step 2:** `marks.sh test/architecture_rules.test.js test/architecture_boundaries.test.js`, expected 254/254 (or Ruling 5 grown with reasons); `mutants.sh arch native/scripts/check-architecture.mjs 349 checkArchitecture test/architecture_rules.test.js test/architecture_boundaries.test.js`; rows or reasons. Commit `test: pin every architecture rule`.
- [ ] **Step 3: Split, at module level, with `scan = { root, policy, nodes, sources, edges, add, layerOf }`:**
  - `scanSources(scan)` with `edgeViolation(scan, file, reference, edge)` and `forbiddenPackage(policy, spec, fromLayer) → boolean`.
  - `checkReachability(scan)` with `toolEntries(root, entryDirectories)` and `outgoingEdges(scan, file)`.
  - `runtimeClosure(scan) → { runtimeFiles, runtimePackages }` with `packageName(spec)`; `checkRuntimeResources(scan, runtimeFiles)`.
  - `collectedClosure(scan, packagedClosure, verifyCollector) → closure`; `checkPackaging(scan, closure, runtimeFiles, runtimePackages)`.
  - `checkContracts(scan) → contracts`, keeping the one `try`, with `readContractInputs`, `shellInventory(root, config) → { shell, shellEvents }`, `protocolInventory(scan) → { uiCalls, usedEvents }`, `checkMethodParity`, `checkEventParity`, `checkContractSchemas`, `checkDomainContracts`, `checkValidationSites` and `checkGeneratedTypes`, called in today's order.
  - `checkCycles(scan) → circular`.
  - `checkArchitecture` keeps its signature, builds `scan`, calls the sections in today's order and assembles the same result.
- [ ] **Step 4:** `sweep-arch.mjs`: the real repository with the default policy, collector and generator included; then 2,000 random miniature repositories, each with 0 to 4 of about 50 rule-breaking edits and random policy changes, comparing the whole result. Time the real repository, old and new: within 10%. Expected: 0 differences, and sampled mutants caught.
- [ ] **Step 5:** Complexity, baseline, commit `refactor: split the architecture check`.

### Task 11: Re-score, record, review

**Files:**

- Modify: `QUALITY_IMPROVEMENT_LOG.md`, this plan

- [ ] **Step 1: Measure.** `complexity.mjs`; the marks on all new test files in one run on a freshly marked copy (`MARKS_FRESH=1`); shared and backend coverage. Expected: 14 functions above 20, all in `native/ui`; only Ruling 5's outcomes unhit; coverage at or above its limits.
- [ ] **Step 2: Update the log.** A 4b-5 paragraph with the marks before and after, the new tests, mutants run and caught by kind, comparison counts, the bugs fixed, and what wasn't reached. Phase table: the 4b-5 row, and the last row becomes `4c, 4d, 5–7`. Re-score Readability and Testing from the measurements; each stays where it is if they don't justify more.
- [ ] **Step 3:** Commit `docs: record phase 4b-5` with the log and this plan, through the gate.
- [ ] **Step 4: One fresh reviewer.** One fresh Opus reviewer on the phase's range, with this plan, the spec, the Review Focus verbatim and the ledger's `Ruling:` lines. Ask it to run its own mutants on the helpers.
- [ ] **Step 5: One fix pass.** Sort the findings by what a person gets. Critical and Important enter one fix pass, each with a test that fails first, then the whole suite and gate, committed on its own. Minors go to the ledger.
- [ ] **Step 6: Report.** The final message lists "Rulings I made", each with its cost if wrong, and "Deferred minors". Ask before any push.
