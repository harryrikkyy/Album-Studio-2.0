# Phase 4b-4: Simplify albums, projects, account and server, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the 7 runtime functions above complexity 20 in the album, project, account and server code down to 20 or less, with no behaviour change. This is the fourth of phase 4b's five batches, and the last of runtime code; 24 functions remain after it, for 4b-5 and phase 5.

**Architecture:** As in 4b-3, each function is pinned from exact branch marks, the pins are proved with mutants, then the function is split into named helpers in its own module, and old and new are compared. This batch adds what 4b-3's review asked for: dropped-`await`, swap and delete mutants beside the operator ones from the start, survivors run on the whole suite, fakes that take a turn, and rows that break two rules at once.

**Tech Stack:** Node 22, `node:test`, the repository's ESLint 10 complexity rule, espree for the marking and mutation tools, and the 4b-3 tools. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-28-quality-above-nine-design.md` (phase 4, item 4b).

## Global Constraints

- Repo `/Volumes/Harry/works/albumStudio-photocraft`, branch `codex/album-quality-improvement`, which maps onto the public repo's `main`. Push only when the user asks, with `git push` or `git push origin codex/album-quality-improvement:main`, fast-forward only; never `git push origin HEAD`. Don't amend or rewrite anything at or before `ede9597`.
- `R=/Volumes/Harry/works/albumStudio-photocraft`. `S=/private/tmp/claude-501/-Volumes-Harry-works-albumStudio-photocraft/2821a411-2a3f-4a06-90c0-a3e281d60cf7/scratchpad/phase4b`. `E=$R/.superpowers/evidence/phase-4b4` holds the scripts, logs and ledger (git-ignored). Copies of the code live in `$S`, so a reboot loses only what `git archive` can rebuild.
- This shell is zsh: `status` is read-only, `echo ======` fails, quote globs, use `/usr/bin/grep`. `gh` and `timeout` aren't installed. Foreground `sleep` is blocked. An `rm` on a variable path is written `"${M:?}"`. Commands start with `cd $R`, so the session stays at the repo root.
- Backend tests need the engine: `BIN="$R/native/dist/Album Studio Latest.app/Contents/Resources/bin"; export ALBUM_STUDIO_PHOTOCRAFT_CLI="$BIN/photocraft-cli" ALBUM_STUDIO_RENAME_CLI="$BIN/album-studio-rename-exclusive"`.
- Gate before every commit, through `$E/scripts/commit.sh`, which commits only on seven `ok` lines. The backend Poppler test is the only allowed failure. Repo files don't change while it runs.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Prettier sets the layout. New lines stay within 120 characters.
- Never restore a file with uncommitted changes from git. Mutation and fault checks run on separate copies.
- Nothing is permanently deleted, and Firebase production is never touched. The account tests use fakes only: no real Google, Firebase or licence file.
- Spec 4b, verbatim: "Refactor every runtime function above complexity 20 (48 today) to 20 or less by extracting named helpers and predicates. Each extracted pure predicate is compared with the original on random inputs; every refactored file runs the full backend suite."
- Spec, line 189, verbatim: "Each new test is mutation-checked: break the code it protects and confirm it fails."
- No behaviour change: identical return values, thrown errors (message, code, field, recovery fields), issue and conflict order, file-system and collaborator calls in the same order with the same arguments, the same files left on disk, the same events and replies. The null-checked typecheck stays at zero errors. Extra microtask ticks and error stack text are outside "behaviour".
- A bug found while pinning or splitting is fixed only in its own commit after the unchanged refactor, with a test that fails first.

### Rulings

Each ruling has its cost if wrong.

1. **The batch is these 7 functions** (measured 2026-11-01 on `ede9597`; 31 functions above 20 remain repo-wide, so 24 should remain after this batch). "Marks" counts branch outcomes in the base code, from `$E/logs/marks-base.txt`.

   | Module:line | Function | Complexity | Lines | Marks hit |
   |---|---|---:|---:|---:|
   | `album.js:143` | `openAlbum` | 64 | 160 | 133/156 |
   | `account.js:177` | `verify` | 40 | 86 | 69/84 |
   | `project_domain.js:179` | `inspectProject` | 38 | 87 | 72/82 |
   | `project_domain.js:279` | `validateOperations` | 31 | 68 | 55/59 |
   | `server.js:74` | `dispatch` | 26 | 68 | 46/58 |
   | `newalbum.js:109` | `createAlbum` | 22 | 136 | 34/48 |
   | `source_roots.js:16` | `prepareSourceAliases` | 21 | 79 | 58/62 |

   Cost if wrong: none; the list is measured.
2. **This plan runs straight after it's written.** On 2026-11-01 the user said to continue with the plan, so there is no separate approval step before Task 1. Nothing is pushed without asking. Cost if wrong: the user can stop after any task and keep or drop what's committed.
3. **One method for every function:**
   - (a) Pin: table-driven tests until the marks report shows no unhit outcome, apart from Ruling 5's list.
   - (b) Prove the pins with both kinds of mutant, on the pin file first. Each survivor gets a new row, or a run on the whole suite and a stated reason in `$E/logs/survivors.md`.
   - (c) Commit the pins, separately and first.
   - (d) Split into named helpers in the same module, keeping the signature.
   - (e) Compare old and new with the task's tool, and prove the comparison with sampled mutants of both kinds.
   - (f) Check that the function and every new helper are at 20 or less, and timing where a task names it.
   - (g) Re-record the readability baseline, run the gate, commit.

   Cost if wrong: none; each step is a check.
4. **Operator mutants alone flatter the tests.** In 4b-3, 98% of them were caught while most structural mutants on the whole suite passed. So `mutants.sh` runs `mutate.mjs` and `rmut.mjs` together, a timed-out mutant counts only if it's a real hang (120-second limit, each named and rerun), and a fake of asynchronous work takes a turn (`await new Promise(setImmediate)`) before answering. A row that breaks one rule can't show which of two checks runs first, so every chain of checks gets rows that break neighbouring pairs. Cost if wrong: more mutants to read.
5. **These 14 outcomes can't be reached, and are the only ones a function may leave unhit:**
   - `openAlbum:156` and `:162` (`data.albumPages` false, `{}` reached): `migrateProject` has set `albumPages`.
   - `openAlbum:228` (`pages[n]` false, `pages[String(n)]` true and false, the default page reached): `ensureSpreadIds` has made every page up to the count, and the two lookups are one lookup.
   - `openAlbum:229` and `:242` (`page.photos` false, `[]` reached): migration leaves an array, and an empty array is truthy.
   - `dispatch:127` (`typeof request.method === 'string'` false): the envelope refuses a non-string method first, so `METHOD_UNKNOWN` always has a string. Task 6 confirms this with a row.
   - `prepareSourceAliases:56` (`if (id)` false): with at most one saved root, every folder selects an id.

   Another outcome joins this list only with a stated reason in the ledger. Cost if wrong: a dead branch goes unpinned, which can't change behaviour.
6. **Dead operands stay.** Those in Ruling 5 are noise, but removing them is a design decision, not a split, and they stay for the log's open items. The same goes for a `creating` flag that isn't set until the checks finish, so two creates started together both proceed and the exclusive rename decides between them. Cost if wrong: some noise stays.
7. **This plan lists each pin's input and expected result, and each helper's signature, rather than the full source.** The same session runs it straight after writing it, so full text would be written twice. Cost if wrong: a later reader has the commits, not this plan, for the exact code.
8. **Four comparison tools, by the kind of function:**
   - Pure functions: `compare.mjs`, seeded, breaking 0 to 3 rules per input, plus scaled limits for the limit branches (`cmp-domain.mjs`).
   - File code: `sweep.mjs` (`sweep-album.mjs`, `sweep-create.mjs`).
   - Random data over a real folder: `compareAsync` (`cmp-album.mjs`, `cmp-roots.mjs`, `cmp-create.mjs`).
   - Collaborators: `collab.mjs` (`collab-account.mjs`, `collab-dispatch.mjs`), with sign-out as its cancel.

   Each must catch sampled mutants of the new code. Cost if wrong: a scenario that never reaches a branch hides a difference; a run on a marked copy shows what each tool reached.
9. **The reviewer's tool changes go in Task 1**, apart from a repeatable `sweep-art`: nothing in this batch touches templates, so it stays as it is. Cost if wrong: that sweep stays unrepeatable while digests run side by side, which matters only if template code changes.
10. **The bug in `dispatch` is fixed in Task 7.** Line 122 rethrows every `PROTOCOL_` error, and line 129 lists `PROTOCOL_LIMIT`, a code nothing raises. So a reply the writer refuses whole, with no bytes sent, rejects `dispatch`, and the helper closes its input and exits instead of answering. A trial on a scratch copy showed `dispatch` rejecting with `PROTOCOL_MESSAGE_LIMIT` and 0 lines written. It takes a reply over 64 MB, far beyond any real album, but line 129 shows the answer the code meant to give. Cost if wrong: a small behaviour change, on a path no album reaches.
11. **One batch, one fresh reviewer, tasks in order of risk.** Pure validators first, then file code, then the album model, the protocol and last the licence check, which decides who may use the app. Each task commits on its own. Cost if wrong: a long review; the Review Focus directs it.
12. **The readability baseline is re-recorded once per task,** after its complexity findings fall. Cost if wrong: none.

## Measuring

- **Marks.** `$E/scripts/marks.sh <test files>`, from `native/backend`, copies the tests into `$S/marked-4b4` (base code, marked) and writes `$E/logs/marks-now.txt`.
- **Mutants.** `$E/scripts/mutants.sh <name> <file> <line> <function names> <test files>` writes `$E/logs/mutants-<name>.txt` and `$E/logs/rmut-<name>.txt`.
- **Whole suite.** `$E/scripts/full.mjs <list.json> <workers> <copies>` runs chosen survivors on the whole backend suite.
- **Complexity.** `node $E/scripts/complexity.mjs > $E/logs/complexity.tsv`, and `node $E/scripts/fn-complexity.mjs <file>`.
- **Old against new.** The old version is `$S/base-4b4`, a `git archive` of `ede9597` with `node_modules` symlinked.

## Review Focus

1. **Signing out or cancelling during the licence check leaves nothing behind.** At every `await` in `verify`, a sign-out must leave no saved licence, no session and no permission, and the check must end with the signed-out state rather than an error. A helper that drops an `await`, or returns a promise from inside `verify`'s `try` without awaiting it, lets a rejection escape the `catch`. Test: Task 8's `signing out at each step leaves nothing` rows.
2. **A lost network keeps the saved licence; a refusal removes it.** `deny` clears the licence and `blocked` doesn't, so a helper that swaps one for the other either locks a paying customer out offline or leaves access behind after a refusal. Test: Task 8's `offline keeps the licence` and `a refusal clears it` rows.
3. **Old photo edits stay on the right photo.** `openAlbum` moves edits saved under an old name onto the photo's identity, and it refuses to when the two disagree or the name is ambiguous. It also changes the caller's `data`, which `updateAlbum` then saves. Test: Task 5's `edits under an old name` rows, and the exact `data` after each open.
4. **A damaged project gets the same message and field, in the same order.** When two things are wrong, the first check wins, and the interface shows that field. Test: Task 2's `first failure wins` rows, and the comparison's multi-rule inputs.
5. **A request runs once and answers once.** A refused duplicate must not free the running request's id, the id stays held until its reply is written, and a channel failure must never send a second reply. Test: Task 6's rows, and Task 7's for the one case that may now send an error.

---

### Task 1: The tools

**Files:**
- Modify (git-ignored): `$E/scripts/collab.mjs`, `$E/scripts/compare.mjs`, `$E/scripts/mutate.mjs`, `$E/scripts/mutants.sh`, `$E/scripts/rmut.mjs`, `$E/scripts/full.mjs`

**Interfaces:**
- Produces: `mutants.sh` as in Measuring; `collab.mjs`'s `collab` and `recorded` as before, now with fakes that take a turn; `compare` and `compareAsync` comparing every own field of an error.

- [ ] **Step 1:** In `collab.mjs`, `show` keeps an error's name beside its message. `recorded`'s async fake awaits `setImmediate` before answering and logs `['end', name]` when it ends, into the run it started in, so a dropped `await` moves that line. Prove it on `collab-toy` from 4b-3 with a dropped `await` in one version: expected, one difference.
- [ ] **Step 2:** In `compare.mjs`, `run` and `runAsync` record `{ name, message, ...own fields }`, so `field`, `code`, `retryable` and `issues` are all compared.
- [ ] **Step 3:** `mutate.mjs` takes `MUT_JSON` and writes its survivors in `rmut.mjs`'s shape. `rmut.mjs` reads `MUT_BASE` as `mutate.mjs` does. `full.mjs` reads a survivor file named in the list, not just `review-rmut-*`.
- [ ] **Step 4:** `mutants.sh <name> <file> <line> <names> <tests...>` refreshes four copies in `$S/mut-4b4`, runs `mutate.mjs`, then `rmut.mjs` with `await,swap,delete,order,tryless`, and prints both first lines.
- [ ] **Step 5:** Ledger: base `ede9597`, tools ready. No commit; these are evidence tools.

### Task 2: `inspectProject` and `validateOperations`

**Files:**
- Create: `native/backend/test/project_domain_rules.test.js`
- Modify: `native/backend/lib/project_domain.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/cmp-domain.mjs`

**Interfaces:**
- Consumes: `loadPrivate('../lib/project_domain.js', { names: ['inspectProject'] })`.
- Produces: exports unchanged.

- [ ] **Step 1: Pin `inspectProject`.** Each row is a project change, the exact `field`, the exact `code` and the message's detail:
  - Root: `null`, an array, a class instance give `root`, 'expected an object'.
  - Version: missing and `'1'` pass; `1.5`, `-1` give `version`; `2` and `'99'` give `PROJECT_VERSION_UNSUPPORTED` naming the version.
  - `workspace` missing uses the root; an array gives `workspace`. `albumPages` missing passes and is queued for writing.
  - 10,001 page keys give `albumPages`, `PROJECT_LIMIT`. Keys `0`, `01`, `a`, `-1` give 'expected a positive page-number key'. Key `10001` gives `PROJECT_LIMIT`.
  - Page: not an object. `id` undefined, `null` and `''` pass; `5`, 201 characters, a bad pattern and a duplicate each give `albumPages.<n>.id`.
  - Photos: `null` becomes `[]` in `pending`; a string, and 1,001 entries with `PROJECT_LIMIT`. 1,001 spreads of 1,000 photos give `albumPages photos`, `PROJECT_LIMIT`, naming no page.
  - Photo: not an object; `constructor` and `prototype` as an id; `orient` of `'x'`; `url` of `''` passes and `5` doesn't.
  - Template: `null` and missing pass; not an object; a bad id; `h` of `'2'` queues `2`; `null` is skipped; `1001` is `PROJECT_LIMIT`; `-1` isn't.
  - Count: `'2'` queues `2`; `0` uses the highest page, or 1; over the limit; a page past the count gives 'lies outside the declared active count'.
  - Workspace: each of the 7 folder keys and the 7 map keys, `outputToken` of `null` passes and a relative one doesn't, one finite and one object rule in `edits`, and `identity` with `version: '1'` queued as `1`.
  - `pending`'s exact list and order for a project needing every write.
  - Nothing changes the input: `JSON.stringify` before and after, on each failure.
  - **`first failure wins`:** a row for each neighbouring pair in the chain: version then workspace, workspace then albumPages, albumPages then the spread limit, the limit then a key, a key then its page, page `id` then photos, photos then a photo, a photo then the template, one page then a later one, pages then the count, the count then folders, folders then `outputToken`, `outputToken` then maps, maps then edits, edits then identity.
- [ ] **Step 2: Pin `validateOperations`** the same way:
  - Not an array; empty; 1,001 entries with `PROJECT_LIMIT`; an entry not an object; an unknown op named in the message.
  - `n` of `0` and `10001`; `at` of `10001` passes and `10002` doesn't; `moveSpread` without `from`, without `to`, and with each at 10,001.
  - `index` of `-1`, `0` and `1001`.
  - `photoIds` of 1,001; `ids` of 250,001 on `rotatePhotos` and of 1,001 on `addPhoto`; a bad id at a named position.
  - `setPhotos` without `photoIds`.
  - Each of `id`, `oldId`, `newId`, `templateId`, `a`, `b` with a reserved name.
  - `setPhotoFolders` and `setCollections` with a non-array and a relative folder. `setOutputFolder` with a number, a relative path and an over-long absolute path.
  - `autoFill`'s `desiredSheets` at 10,001, `min` and `max` at 1,001, and all absent.
  - `by`, `scale`, `ox`, `oy` non-finite. `adjust` not an object, a bad number, a bad `bw`.
  - Five `rotatePhotos` of 250,000 ids give `operations references`, `PROJECT_LIMIT`; a bad later op beats that limit, because it's checked after the loop.
  - **`first failure wins`:** a row for each neighbouring pair: place then index, index then photo lists, lists then `setPhotos`, `setPhotos` then ids, ids then folders, folders then the output folder, the output folder then `autoFill`, `autoFill` then numbers, numbers then `adjust`, one op then the next.
- [ ] **Step 3:** Run the file, then `marks.sh` on it. Expected: `inspectProject` 82/82 and `validateOperations` 59/59.
- [ ] **Step 4:** `mutants.sh inspect native/backend/lib/project_domain.js 179 inspectProject test/project_domain_rules.test.js`, the same for `validate` at 279, and rows or stated reasons for every survivor.
- [ ] **Step 5:** Commit `test: pin the project and operation rules`.
- [ ] **Step 6: Split, in `project_domain.js`:**
  - `checkPageIdentity(page, key, spreadIds)`, `checkPagePhotos(photos, key)`, `checkPageTemplate(page, key, set)`, `inspectPage(key, page, tally, set)`, with `tally = { highest, references, spreadIds }`.
  - `inspectWorkspace(workspace, set)`.
  - `inspectProject` keeps the version, the `set` closure, the page limit, the loop, the count and the final writes.
  - `checkOperationPlace(operation)`, `checkOperationIds(operation) → count`, `checkOperationNames(operation)`, `checkOperationFolders(operation)`, `checkOperationValues(operation)`, called in today's order, and `validateOperations` keeps the list checks and the reference total.
- [ ] **Step 7:** `cmp-domain.mjs`: from a valid project or op list, apply 0 to 3 of about 60 rule-breaking edits at random places, 300,000 inputs per function, seed recorded, `CMP_TALLY` to show every message occurred; the same under scaled limits on a text-edited copy, so the limit branches run; and `migrateProject` comparing the object afterwards. Expected: 0 differences.
- [ ] **Step 8:** Sampled mutants of the new helpers, 40 of each kind, through `MUT_CMD`. Time `inspectProject` on 10,000 spreads, old and new: within 10%.
- [ ] **Step 9:** Complexity 20 or less, baseline, commit `refactor: split the project and operation rules`.

### Task 3: `prepareSourceAliases`

**Files:**
- Create: `native/backend/test/source_roots.test.js`
- Modify: `native/backend/lib/source_roots.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/cmp-roots.mjs`

- [ ] **Step 1: Pin, calling it directly on real folders and symlinks**, asserting the result, the conflicts and the registry afterwards:
  - No candidates: empty, with no `realpath` call.
  - A candidate folder that's gone is dropped. A folder that errors with `EACCES` rejects.
  - A saved root of the other kind is ignored. A saved `canonicalPath` is used with no `realpath` call. A saved root that's gone is skipped.
  - No saved root: a new root, with `canonicalPath` and `aliases` in their exact order.
  - One saved root, matched exactly, by alias, and not matched.
  - Two saved roots: both exact (unresolved), none exact (unresolved), each folder exact to its own (both kept, with a conflict and no alias rewrite). The conflict's `id` is the first saved root.
  - Templates use `sourceRoot` and `file`, photos `folder` and `thumb`.
  - `locatorAliases`' exact order and de-duplication.
- [ ] **Step 2:** `marks.sh`, expected 61/62 with Ruling 5's outcome; `mutants.sh roots`; rows or reasons. Commit `test: pin how source folders become identities`.
- [ ] **Step 3: Split:** `realFolders(candidates) → Map`, `savedRoots(registry, kind) → Map`, `rootOf(folder, saved, registry, kind, real) → id | null`, `chooseRoots(real, folders, saved, registry, kind, chosen) → conflict | null`, `located(a, kind, chosen, registry) → candidates`.
- [ ] **Step 4:** `cmp-roots.mjs`: a fixture of real folders and symlinks, random registries and candidates, a fresh registry per input, comparing the result and the registry, 30,000 inputs. Expected: 0 differences, and sampled mutants caught.
- [ ] **Step 5:** Complexity, baseline, commit `refactor: split how source folders become identities`.

### Task 4: `createAlbum`

**Files:**
- Create: `native/backend/test/newalbum_create.test.js`
- Modify: `native/backend/lib/newalbum.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/cmp-create.mjs`, `$E/scripts/sweep-create.mjs`

- [ ] **Step 1: Pin**, with `./thumbs`, `./project` and `./recent` stubbed through `loadPrivate` where a real run can't show the case, each stub taking a turn:
  - Validation rows with exact messages: name missing, blank, `5`, `.`, `..`, a slash, a colon, a backslash, a control character; a name is trimmed before use; no parent; a parent that's gone or is a file; an album already there; no photo folders; a photo folder that's gone or is a file; a folder that is the album's own; `autoFill` with no collections.
  - **`first failure wins`:** `validateCreateInput` before the running-create check, that before the name, name before parent, parent before the existing album, that before no folders, no folders before a bad folder, one bad folder before the next, a bad folder before `autoFill`.
  - A second create while one runs: 'An album is already being created.', and a create after one fails works.
  - Events in exact order and shape: a zero-progress `thumbs` event per folder, forwarded progress, `project`, `plan`. Duplicate folders and collections are dropped.
  - The output folder: default and chosen; both folders made before the project.
  - The project: exact JSON, mode `0600`, no temporary file left.
  - A racing album appears during thumbnails: the rename refuses, its `project.json` is untouched, the temporary file goes, and `creating` is released.
  - A failed write closes the handle and removes the temporary file (line 217).
  - `autoFill`: `chronological` defaults to true and `false` passes through; no `autoFill` gives `report: null`.
  - `thumbFailures` keeps 20 and `thumbFailed` counts all; the album is remembered.
- [ ] **Step 2:** `marks.sh`, expected 48/48; `mutants.sh create`; rows or reasons. Commit `test: pin how an album is created`.
- [ ] **Step 3: Split:** `isFolder(p)`, `checkNewAlbum(p) → { folder, photoFolders, collections }`, `makeThumbnails(photoFolders, emit, job) → failures`, `newProject(photoFolders, collections, outputFolder)`, `publishProject(folder, project)`, `firstPlan(folder, autoFill, emit) → report`. The `creating` check stays between `validateCreateInput` and the name.
- [ ] **Step 4:** `cmp-create.mjs`: random requests against a fixture, 20,000 inputs. `sweep-create.mjs`: every file call failing once, from then on, and a racing album arriving before each call, comparing calls, result and files. Expected: 0 differences, and sampled mutants caught.
- [ ] **Step 5:** Complexity, baseline, commit `refactor: split how an album is created`.

### Task 5: `openAlbum`

**Files:**
- Create: `native/backend/test/album_model.test.js`
- Modify: `native/backend/lib/album.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/cmp-album.mjs`, `$E/scripts/sweep-album.mjs`

- [ ] **Step 1: Pin, on `makeProject` fixtures**, asserting the model and, wherever `options.data` is passed, the exact `data` afterwards:
  - Missing `path`. Unreadable JSON gives `project.json couldn't be read: …`. `options.data` means no read.
  - A flat legacy project with no `workspace`.
  - `legacyPositions`: a page saved without an id finds `Page_001.psd` by position, and one with an id doesn't, so it must be taken before `ensureSpreadIds`.
  - **`edits under an old name`,** for each of the three maps: moved when the target has nothing; merged when both are equal; refused with `conflicting-alias-adjustment` when they differ, leaving both and blocking the photo reference; `ambiguous-adjustment` with candidates when two assets claim the name; left alone with no owner; a registry id skipped.
  - Spreads: a photo with no `orient` writes none; a later spread's `orient` wins; `usedOn` keeps repeats; a reference resolved to an absent asset rewrites `p.id` and `tpl.id` (`:235`, `:248`).
  - Templates: no `name`, no `h` or `v`, unresolved with a saved preview.
  - `edited` from each of its three maps.
  - Rotation: `-90`, `450`, `'x'`. Orientation: no size, zero height, a square, each quarter turn.
  - **Conflict order:** one album producing a conflict from sources, the catalogue, an alias, a spread's photo and a spread's template, in that exact order.
  - `photoFolders` hides `photos` and adds `count`; `stats`; `savedAt` and `outputFolder` defaults.
- [ ] **Step 2:** `marks.sh`, expected 144/156 with Ruling 5's 12 outcomes; `mutants.sh open`; rows or reasons. Commit `test: pin the album model`.
- [ ] **Step 3: Split:** `readAlbumData(file, options)`, `legacyPagePositions(data)`, `moveAliasEdit(ws, key, id, registry, conflicts, blocked)`, `moveAliasEdits(ws, registry, conflicts) → blocked`, `placePhotos(page, n, album)`, `pageTemplate(page, n, album) → { tpl, resolved }`, `templateModel(tpl, resolved)`, `spreadModel(page, n, ids, album)`, `finishPhoto(ph, ws)`, with `album` holding what the page loop reads. The file calls keep their order: preview, proof, sheet, one spread at a time.
- [ ] **Step 4:** `cmp-album.mjs`: random `data` over one on-disk fixture (legacy names, aliases, registries, missing photos, template references), comparing the model and `data`, 20,000 inputs. `sweep-album.mjs`: every file call failing once, and a proof or thumbnail changing before each call, on a two-spread and an alias album. Expected: 0 differences, and sampled mutants caught.
- [ ] **Step 5:** Time an album of 1,000 spreads, old and new: within 10%.
- [ ] **Step 6:** Complexity, baseline, commit `refactor: split how an album is read`.

### Task 6: `dispatch`

**Files:**
- Create: `native/backend/test/dispatch_protocol.test.js`
- Modify: `native/backend/server.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/collab-dispatch.mjs`

- [ ] **Step 1: Pin, through `createDispatcher` with a small registry whose fakes take a turn**, asserting replies, stderr lines and method calls:
  - No reply, nothing on stderr: a non-string line; a line one byte over `MAX_LINE_BYTES`.
  - Invalid JSON, stderr line. No valid id (`0`, `-1`, `1.5`, `'1'`, missing, `null`, an array), the malformed-request line, no reply.
  - A bad envelope with a valid id: `CONTRACT_INVALID`, `retryable: false`. A non-string `method` gets that too, never `METHOD_UNKNOWN` (Ruling 5).
  - Unknown to the contract: `METHOD_UNKNOWN`, with a long name cut to 1,024 characters. Known to the contract but absent from the registry, inherited, or not a function: `unknown method`.
  - Refused: `REQUEST_DUPLICATE`, `REQUEST_BUSY` with `retryable: true`, `signedOut`, none calling the method. **`first failure wins`:** unknown before duplicate, duplicate before busy, busy before signed out.
  - A refused duplicate doesn't free the running id: a third request with that id is still refused. The id is held until the reply is written, and freed after success and failure.
  - `params` defaults to `{}`; the method gets `{ emit: event }`; `undefined` answers `null`.
  - A bad result: 'The operation completed…', `retryable: false`.
  - A method's plain error is `OPERATION_FAILED`; its code and recovery fields are kept; a `CONTRACT_INVALID` it throws keeps its message and isn't marked `retryable: false`.
  - The reply failing: any `PROTOCOL_` error rejects `dispatch` with no second reply, and frees the id. A plain error sends a failure reply.
  - `createDispatcher` refuses a `maximum` of `0`, `129`, `1.5`.
- [ ] **Step 2:** `marks.sh`, expected 57/58 with Ruling 5's outcome; `mutants.sh dispatch`; rows or reasons. Commit `test: pin the request protocol`.
- [ ] **Step 3: Split, at module level in `server.js`:** `parsedRequest(line) → request | undefined`, `replyId(request)`, `refused(message, fields)`, `handlerFor(registry, method)`, `failureReply(error, call) → reply`. `dispatch` keeps `call = { request, id, invoked, completed, held }`, the admission order, the `await`s and the `finally`.
- [ ] **Step 4:** `collab-dispatch.mjs`: scripted lines, with concurrent duplicates and a full queue, every collaborator failing or answering differently, plus 20,000 random lines. Expected: 0 differences, and sampled mutants caught.
- [ ] **Step 5:** Complexity, baseline, commit `refactor: split how a request is dispatched`.

### Task 7: A reply too big to send answers with an error

**Files:**
- Modify: `native/backend/server.js`, `native/backend/test/dispatch_protocol.test.js`

- [ ] **Step 1: Write the failing test.** Through the real `createProtocolWriter` with a small `maxMessageBytes`: a method whose result is too big gets `{ ok: false, code: 'PROTOCOL_MESSAGE_LIMIT', retryable: false }`, with 'The operation completed' in `error`, and `dispatch` resolves. A failing stream still rejects `dispatch` with no second reply.
- [ ] **Step 2:** Run it. Expected: FAIL, `dispatch` rejects with `PROTOCOL_MESSAGE_LIMIT`.
- [ ] **Step 3: Fix.** A named list of the writer's refusals with nothing submitted, `PROTOCOL_MESSAGE_LIMIT` and `PROTOCOL_SERIALIZE`: those don't rethrow, and they replace `PROTOCOL_LIMIT` in the completed-operation check. `PROTOCOL_CAPACITY` stays a channel failure, because a full queue can't take a second reply either.
- [ ] **Step 4:** The test passes, the whole suite passes. Commit `fix: answer when a reply is too big to send`.

### Task 8: `verify`

**Files:**
- Create: `native/backend/test/account_verify.test.js`
- Modify: `native/backend/lib/account.js`, `.readability-baseline.json`
- Create (git-ignored): `$E/scripts/collab-account.mjs`

- [ ] **Step 1: Pin, with `deps`, `firestoreAuthHeaders` and `licence` faked and every fake taking a turn**, asserting the result, whether the licence was saved or cleared, and the calls in order. No real network or licence file:
  - **Machine:** not a string, empty: `error` with the message, licence cleared. `machineId` rejecting: `error`, licence kept.
  - **No session:** no read, and the saved licence decides.
  - **`a refusal clears it`:** the read refused; a body with no `fields`; not activated; no expiry; a bad expiry; expired; another machine, with and without `machineName`.
  - **`offline keeps the licence`:** the read failing, and a `null` body, reach the saved licence: allowed with its deadline, or blocked with its reason and the licence kept. A saved licence that vanishes between reads, or a deadline already past, gives `expired` and clears it.
  - **Bound to this Mac:** the licence is saved and `allowed` carries the name and days.
  - **Binding:** no `updateTime` writes nothing; the patch's fields, mask and precondition are exact, and it comes before the reread. The reread failing, a `null` reread, the reread naming another machine (this wins over a failed write), the write failing, the write naming another machine, and a reread with no machine id each give `machine_binding_failed` or the record's own reason. All good: allowed, using the reread record.
  - **`signing out at each step leaves nothing`:** a sign-out during each `await` (machine id, headers, read, patch, reread): the licence is neither saved nor cleared by `verify`, the fakes after that step aren't called, and the result is `current || signedOut()`, one row with each.
  - A `saveLicense` that throws gives `error`.
- [ ] **Step 2:** `marks.sh`, expected 84/84; `mutants.sh verify`; rows or reasons. Commit `test: pin the licence check`.
- [ ] **Step 3: Split, at module level:** `recordProblem(doc, machine)`, today's `problem`; `bindMachine(userKey, doc, machine, headers, check) → { doc } | { denied }`, where `check = { deny, expectedGeneration }`; `allowedOnline(doc, email, machine, check)`; `allowedOffline(machine, email, check)`. `verify` keeps the `try`, and every helper that can reject is awaited inside it: `return await`, never a bare `return`.
- [ ] **Step 4:** `collab-account.mjs`, covering every scenario in Step 1, with each call throwing, flipped, or preceded by a sign-out. Expected: 0 differences, and sampled mutants caught, including a dropped `await` on each helper.
- [ ] **Step 5:** Complexity, baseline, commit `refactor: split the licence check`.

### Task 9: Re-score, record, review

**Files:**
- Modify: `QUALITY_IMPROVEMENT_LOG.md`, this plan

- [ ] **Step 1: Measure.** `complexity.mjs`, the marks on all new test files, and backend coverage. Expected: 24 functions above 20, none from the 7; only Ruling 5's outcomes unhit; coverage at or above 94% and 88%.
- [ ] **Step 2: Update the log.** A 4b-4 paragraph with the marks before and after, new tests, mutants run and caught by kind, comparison and sweep counts, the real bug, and what wasn't reached. Phase table: add the 4b-4 row, and the last row becomes `4b-5, 4c, 4d, 5–7`. Open items: Ruling 5's dead operands and Ruling 6's `creating` flag. Update the batch count. Re-score Testing and Readability from the measurements; each stays where it is if they don't justify more.
- [ ] **Step 3:** Commit `docs: record phase 4b-4` with the log and this plan, through the gate.
- [ ] **Step 4: One fresh reviewer.** One fresh Opus reviewer on `ede9597..HEAD`, with this plan, the spec, the Review Focus verbatim and the ledger's `Ruling:` lines. Ask it to run its own mutants on the helpers.
- [ ] **Step 5: One fix pass.** Sort the findings by what a person gets. Critical and Important enter one fix pass, each with a test that fails first, then the whole suite and gate, committed on its own. Minors go to the ledger.
- [ ] **Step 6: Report.** The final message lists "Rulings I made", each with its cost if wrong, and "Deferred minors". Ask before any push.
