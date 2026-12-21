# Quality status

The quality programme raises the review score from 7.2 to above 9. The design is
[docs/superpowers/specs/2026-10-28-quality-above-nine-design.md](docs/superpowers/specs/2026-10-28-quality-above-nine-design.md);
each phase has a plan in [docs/superpowers/plans/](docs/superpowers/plans/).

## Scorecard

Re-scored after every phase from measurements; an area that misses its target says so.

| Area | Baseline (2026-10-27) | Now | Target |
|---|---:|---:|---:|
| Architecture & structure | 8 | 9 | 9 |
| Testing | 8 | 9 | 9.5 |
| UI code | 7.5 | 9 | 9 |
| Tooling & CI | 7.5 | 9.5 | 9.5 |
| Data integrity & reliability | 8 | 9 | 9 |
| Readability | 5.5 | 9 | 9 |
| Security & licensing | 7.5 | 8.5 | 9 |
| Performance | 7.5 | 9 | 9 |
| Docs & repo hygiene | 5 | 9 | 9 |
| **Average** | **7.2** | **9.0** | **9.1** |

Docs reached 9 in phase 1: tracked `docs/` fell from 19.5 MB to 2.4 MB with no raw logs (all
archived with checksums), the 1,368-line log became this page, `PRODUCT.md`, the licence server
README and the dev guide match the code, 7 untrue comments were fixed, and every relative link
in the living docs resolves.

Architecture reached 9 in phase 2: three Electron-era modules nothing reached (628 lines) are
gone, the architecture gate now rejects any runtime module no entry point reaches, and the module
map is in `docs/ARCHITECTURE.md`.

Tooling reached 9 in phase 3: Prettier formats the code and CI checks it; ESLint 10's flat config
lints every JavaScript file and the interface's TypeScript, with accessibility rules, and any
warning fails; the strict test gate enforces coverage limits (shared 88% of lines and branches,
backend 94% and 88%). Its last half point was the strict backend typecheck in CI, which phase 4d added to
`npm run typecheck` (run by CI); Tooling is 9.5 from 2026-12-21. UI code
rose to 8 with the TypeScript and accessibility linting. Readability rose to 6.5: code lines over
120 characters fell from 3,117 to 340, while the 50 over-complex functions wait for phase 4. The
gate also exposed a real bug, now fixed with tests: copying a file's timestamps could round its
millisecond stamp the other way, failing about one render or delivery copy in 20,000.

Readability rose to 7 in phase 4a: all 55 backend runtime files, and the shared modules they
import, now type-check with strict null checks in CI, up from 2. The 237 errors were fixed with
JSDoc types and explicit null checks, with no behaviour change. None was a genuine bug, but nine
documented types were stale or malformed and are now enforced. Implicit `any` and untyped catch
variables remain for phase 4d.

Phase 4b-1 split the 10 functions above complexity 20 in the contract runtime and the shared
modules (`runtime.js`, `overlay_render.js`, `psd_layers.js`, `proof_renderer.js`) into named
helpers, with no behaviour change; 63 of the 73 remain for batches 4b-2 to 4b-5 and phase 5. Before
each change, new tests pinned what it could move: exact limit issues and step counts, every schema
rejection, PSD text layers and unwritable PNGs, and the proof renderer's sharp calls and output
bytes. Each was mutation-checked. In the shared suite, `proof_renderer.js` coverage rose from 35%
to 94% of lines, and `psd_layers.js` from 90% to 99%. Each refactored function was then compared
with the original: 268,731 comparisons in all, mostly seeded random inputs plus the authored
examples and test fixtures, with the validators' 40,409 inputs run under the real limits and five
scaled ones. There were 0 differences, and each comparison caught deliberate mutants.
Splitting the renderer exposed a real bug, now fixed with a test: on a page with edited template
layers, a photo that couldn't be read moved every later photo into the previous frame's place in
the layer stack, under or over the wrong template art. Readability stays at 7 until more of the
63 fall.

Phase 4b-2 split the 16 functions above complexity 20 in the verified reads, publication and
locking code (`labnaming.js`, `publication_broker.js`, `verified_file.js`, `cache.js`,
`private_stage.js`, `project_lock.js`, `project_transaction.js`, `file_publication.js`,
`render_transaction.js`, `delivery_transaction.js`) into named helpers, with no behaviour change;
47 of the 63 remain for batches 4b-3 to 4b-5 and phase 5. These files protect customer data, so
each save or publication ran on the old and new code with every file-system call failing in turn,
failing from that call on, or with another writer's edit arriving just before it, comparing the
calls, the result or error, what recovery did and the files left: 27,638 runs over 34 scenarios,
with up to 834 calls per operation, plus 20,000 random or changed inputs to the journal and request
checks, with 0 differences. The broker is the exception: its saves make about 2,000 calls, mostly
lock and publication work this phase swept separately or didn't change, so its 2,052 of those runs
failed every call the broker makes itself, the first 20, the last 120 and every 25th between.
Deliberate mutants were caught in every task; one that marked a publication committed too early
survived the planned sweeps until a scenario edited the stage journal mid-run, and delivery was
cancelled at every position because its checks make no file-system calls. 32 new tests pinned the
failure paths, each mutation-checked; backend tests rose from 898 to 930, and
`publication_broker.js` coverage from 92% to 99% of lines. A late coverage check and the final
review found the report had counted branches no test reached inside large functions, which the
split exposed in `verified_file.js`, the project lock's failed reclamations and all three commit
markers. Those are now pinned, as is what a save reports when a directory sync fails just after its
move, and a random comparison of three predicates the plan had skipped found 0 differences in
90,000 inputs. The review also led to two real fixes, each with its own test: a publication mode
sent as an array such as `["new"]` passed validation and then behaved as `overwrite`, and a project
commit marker holding `null` gave a raw TypeError instead of the mismatch message. Readability
stays at 7 until more of the 47 fall.

Phase 4b-3 split the 16 functions above complexity 20 in the rendering, colour, PDF and proof code
(`preflight.js`, `render.js`, `deliver.js`, `color.js`, `pdf.js`, `proofs.js`, `parity.js`,
`psd_template.js`) into named helpers; 31 of the 47 remain for batches 4b-4, 4b-5 and phase 5. These
functions had less testing than the last batch, so each was pinned first, using exact branch marks
on a copy of the old code: tests reached 1,255 of their 1,814 branch outcomes before and 1,796 now.
The 18 left can't be reached, because an earlier check or the way a value is read rules them out.
Backend tests rose from 930 to 2,030, and backend coverage from 95.5% to 96.6% of lines and from
89.3% to 92.2% of branches. Of 1,265 mutants of the 16 functions that change an operator or a value,
1,243 were caught; the other 22 are equivalent code, dead writes or the unreachable outcomes above. A
30-second limit first counted timed-out mutants as caught, which hid two real survivors in
`runExport` until the limit rose to 120 seconds. Those two now have a test, and the other 8 timeouts,
rerun on the old code, are real hangs.

Each split was then compared with the original, with 0 differences: 756,000 random or changed
inputs, including 6,000 whole albums through preflight; 44 authored `psdPixels` cases; 75,987 runs
of the render, export and proof jobs with each collaborator call failing, cancelled or answering
differently; and 4,382 runs with each file-system call failing once or from then on. Of 192 sampled
mutants of the new code, 180 were caught by the comparison they were aimed at and 9 by another; the
last 3 are an unreachable branch and a dead write. The sweeps never reach a developed photo, a font
edit, a turned photo, a bad selection or a proof refresh, so those paths rest on the collaborator
comparisons and the pins. No moved per-pixel loop slowed by more than 3.6%. Pinning also found two
faults, each fixed after the unchanged split in its own commit with a test that failed first, though
no user could have met either. The blank-page proof path couldn't lay photos on, failing with 'Input
buffer contains unsupported image format', but real template art always has a backdrop, so that path
only runs when a test stubs `templateArt`. A photo unreadable from memory was skipped with the note
's.split is not a function'; the note now says it couldn't be read, but nothing in the interface
shows these notes, and it still doesn't name the photo.

The final review found no change in behaviour, and 1,500,000 more random inputs showed 0 differences,
but it did show the pins were weaker than these numbers suggest. A harder mutator, which drops an
`await`, swaps neighbouring statements or deletes one, made 1,909 mutants of the eight files: 561
passed the pin files, and of 66 mutants run on the whole suite, 8 of them written by hand, 62 still
passed. Fakes of asynchronous work answered at once, so a dropped `await` changed nothing a row could
see, and a row that breaks one rule can't show which of two checks runs first. One fix pass made
those fakes take a turn, as the real calls do, and added 45 tests: albums and files that break two
rules at once, integrity checks that only the comparisons had been guarding, and how a proof is
saved. Of the 62, 53 now fail a test. The other 9 swap neighbouring statements that don't depend
on each other, except one that matters only if the engine's reply has no layer list. Five more hand
mutants, first run on the whole suite in this pass, also pass it: none changes anything a user could
see, short of a project file edited by hand. Testing stays at 8, because its target needs the
component, accessibility and rule tests of phase 5, and Readability stays at 7 until more of the 31
fall.

Phase 4b-4 split the 7 functions above complexity 20 in the album, project, account and server code
(`album.js`, `account.js`, `project_domain.js`, `server.js`, `newalbum.js`, `source_roots.js`) into named
helpers, with no behaviour change. No backend runtime function is above 20 now; 24 of the 31 remain, for
4b-5 and phase 5: 14 in the interface, 9 in the build and audit scripts and one in a test fixture. As in
4b-3, each function was pinned first from exact branch marks on a copy of the old code: the tests reached
467 of the 549 branch outcomes before and 535 now. The 14 left can't be reached, because migration or the
request envelope has already ruled them out. The last measurement, one run of the six new test files
together, found one outcome the pins had missed and only another file had reached: an album saved with no
photo turns at all. A mutant that breaks it passed every other album row, and a new row now fails on it.
Backend tests rose from 2,031 to 2,573, and backend coverage from 96.7% to 96.9% of lines and from 92.2%
to 93.1% of branches.

Both kinds of mutant ran from the start, as 4b-3's review asked, with fakes of asynchronous work that take
a turn and rows that break neighbouring pairs of checks. On the pin files, 363 of 367 mutants that change
an operator or a value were caught, and 481 of 607 that drop an `await`, swap neighbouring statements or
delete one, counting the rows written for them. Each of the other 130 has a stated reason in the
evidence, mostly a declaration beside a statement that doesn't read it, statements on different fields,
or the unreachable outcomes above. Each split was then compared with the original, with 0 differences:
1,510,000 random or changed inputs, 1.4 million of them to the project and operation rules under the real
limits and scaled ones, and 2,538 runs of album creation, album reading, requests and the licence check
with each file or collaborator call failing, cancelled or answering differently. Of 933 sampled mutants
of the new code, 847 were caught by the comparison aimed at them and 11 by the pins; one needed a new row,
two showed a line the split had made redundant, now removed, and 72 are equivalent. None of the licence
check's survivors drops an `await`. The comparisons never had two creations in flight or a request line
of exactly 8 MB, so those rest on the pins. Checking a project of 10,000 spreads got faster (58 ms
against 72), and opening an album of 1,000 spreads took 100.6% of the old time. Pinning the request
protocol found a real bug, fixed after the unchanged split with a test that failed first: a reply too big
to send, over 64 MB, which no album comes near, got no answer, and the helper shut down although its
channel was healthy. It now answers with an error and stays up; an event too big to send still closes
the channel, as before.

During the phase a real album's Export stopped working, and six faults were fixed outside the plan, each
with tests that failed first. Export stayed locked after the output folder changed, because sheets stay
in the folder they were rendered in; the panel now says why it's locked, and warns before a new folder
leaves sheets behind (`1edb584`). The check behind the lock decoded every photo each time and was asked
for two or three times over: on a 15-spread album the first check of a session still takes about 25
seconds, but a repeat takes 5.5 (`ffabffb`, `5bb1159`). Every build also refused a sheet over 512 MiB,
while the engine writes sheets of 390 to 675 MB, so Export failed on the first large spread; sheets up to
2 GiB now export, checked end to end on three real spreads of 390 to 626 MB (`fd29a43`). The progress
line read '0 of 3' through a whole export, and its timer started at minus 39 seconds (`25bd883`,
`7c12d35`). The new reason and warning raised `ExportPanel`'s complexity from 55 to 58 and `Deliver`'s
from 27 to 29, both already above 20. Testing stays at 8, because its target needs the component,
accessibility and rule tests of phase 5. Readability stays at 7: no backend runtime function is above 20
now, but the 24 left, the long lines and the strict typecheck remain for 4b-5, 4c and 4d.

The final review found the seven splits faithful and the reply fix right. Its own 1,487 mutants of the
new helpers, dropped `await`s, swaps and deletions among them, left 129 that passed the pin files: all
but ten are equivalent, two of the ten fail elsewhere in the suite, and eight are trivial gaps, such as
a limit pinned on one side only. Its own run of the album comparison found 0 differences in 1,500
inputs. It found one fault, in the export work outside the plan: since `1edb584` Deliver greyed out
Change… whenever the render plan failed, which is exactly when the folder has to change, with a print
drive unplugged or renamed or a copied album whose folder belongs to the original, so Render and Export
stayed locked with no way out short of editing `project.json` (`95b8aa7`). One fix pass mended it, and
three more faults, each with a test that failed first. Two the review had graded minor. When the export
check fails, the panel now says why and offers Check again, instead of 'Checking every sheet and photo…'
for good (`f30e3f3`). After a failed or stopped export, the counter shows the sheets written, not the
ones made: '0 of 3' where it said '2 of 3' with nothing published (`07e723f`). The third came from
watching the first fix in the browser preview: an album whose print drive was away didn't open at all,
because opening takes the sheet folder's lock, which makes the folder, and making it failed. Now an album
opens without that lock when the folder that holds its sheet folder is gone; everything an interrupted
save leaves is on that drive, so there is nothing to recover until it is back, and whatever uses the
folder next recovers it first (`4e25a87`). `Deliver.tsx` had no tests; a new file draws the real page
with stand-in hooks, and interface tests rose from 76 to 82. `ExportPanel`'s complexity rose from 58 to
65 and `Deliver`'s from 29 to 30.

Phase 4b-5 split the 10 functions above complexity 20 in the tool scripts and one test fixture
(`audit_templates.js`, `colormatch.js`, `generate-contract-types.mjs`, `generate-native-contracts.mjs`,
`engine.mjs`, `check-architecture.mjs` and the backend's `color_edge_fixtures.js`) into named helpers,
with no behaviour change. The architecture check's main function fell from 135 to 6, and nothing
outside the interface is above 20 now: the 14 left are all in `native/ui`, for phase 5. As before,
each function was pinned first from exact branch marks on a copy of the old code: the tests reached 460
of the 801 branch outcomes before and 787 now. The 14 left can't be reached. Ten are in the template
audit's walk through the layers, because ag-psd, which reads the templates, always gives a layer a blend
mode, a text layer a style and a font, and an adjustment a type, never sets the `smartObject` flag the
audit looks for, and never lists an effect without a value; three are in the audit's main function,
where every entry the script makes holds every list; one is in the architecture check, an import whose
bindings are neither names nor a namespace. The template audit and the colour match report had no tests
before. Shared tests rose from 243 to 401 and backend tests by 18; shared coverage rose from 95.5% to
96.8% of lines and from 89.1% to 93.7% of branches, and backend coverage is 97.0% and 93.2%.

Both kinds of mutant ran on every pin file. On the old functions, 489 of 495 mutants that change an
operator or a value were caught, and 460 of 666 that drop an `await`, swap neighbouring statements,
delete one or reorder a condition's operands, counting the rows written for them. A mutant that timed
out counts only where it was confirmed to hang, still running at 20 seconds for the raw PSD fixture and
60 for the architecture check, where the unchanged code takes under 3. Each of the others has a
stated reason in the evidence, mostly operands with no side effects, statements that don't touch each
other, or the unreachable outcomes above. Each split was then compared with the original, with 0
differences: 300 template libraries, 500 image pairs, 124,416 raw PSD files, the real schema and 20,000
random ones, 20,000 engine pins, 50,000 files and 50,000 validator call sites, and the real repository
and 2,000 miniature ones through the architecture check, which now takes 84% of its old time (621 ms
against 736). Of 640 sampled mutants of the new code, 547 were caught by the comparison aimed at them
and 15 by the pins; 78 are equivalent. Two comparisons were widened where a mutant the pins caught had
got past them: values that aren't calls, for the protocol-name reader, and an empty or false bundle
reference, for the engine pin. Mutants the pins caught also got past four comparisons that were left as
they were: 8 past the colour match one, 3 past the architecture one, and one each past the template
audit and schema inspection ones.

Three real bugs, found while planning, were each fixed after the unchanged split with a test that
failed first. The template audit looked for an effect called `bevelEmboss`, but ag-psd calls it
`bevel`, so a bevel was counted nowhere (`53cc556`); and it counted the effects of a layer whose effects
are switched off, which Photoshop doesn't draw (`04336dc`). `colormatch` read `--threshold 0` as 10
(`727f9f2`). Testing stays at 8, because its target needs the component, accessibility and rule tests
of phase 5.
Readability stays at 7: no function outside the interface is above 20 now, but the 14 interface
functions wait for phase 5, and the long lines and the strict typecheck for 4c and 4d.

The final review found the splits faithful and the three fixes right. Its own 2,660 mutants of the new
helpers, of six kinds with dropped `await`s, swaps and deletions among them, left 232 that passed the pin
files, and 12 more hung, each a real infinite loop; the survivors that aren't equivalent need input that
can't occur, or are the gaps below. Its own comparisons found 0 differences: 74,000 raw PSD option sets
byte for byte, 45,000 random schemas through both generators, 1,600 colour image pairs, and the real
repository and both versions through the architecture check. It found two gaps in the tests and no fault
in the code. The gate runs the architecture check from the command line, which relies on the packaging
collector being on by default, but every row turned it on or off itself, so a default switched off would
have let an unpackaged runtime file through with every test passing (`23a7d43`). And every colour match
row compared grey images, so a slip that mixed up the channels, or read the reference with its width and
height swapped, would have told someone that identical images diverge. Colour rows, a reference that
varies across and down, and rows on the other side of each verdict limit (which the review graded
minor) now catch ten such slips, nine of which passed the old rows (`206ada5`). Shared tests rose from
401 to 407. The other minor gaps are in the open items.

Phase 4c split every line over 120 characters that Prettier leaves, 304 in 117 files, and made both
readability limits ESLint errors. Prettier already wraps code, so the long lines were strings, test
names, comments and JSDoc, and code that tests run in child processes, kept inside template literals.
Strings were cut at a space and joined with `+`, keeping every character; JSDoc types went one field or
tag per line; the child-process code was broken between tokens; one regular expression became
`new RegExp` of two strings; and 59 test names were reworded to fit, because a split name makes Prettier
re-indent the whole test. Every changed file was proved unchanged. A tool parsed each before and after,
folded the joined pieces back together, compared JSX text by JSX's own whitespace rules and the code
inside 14 files' templates as code, and found the same syntax tree in all 116, the test names aside, each
of which is listed in the evidence. The tool was first checked on 52 cases and caught each of the 29
planted differences. TypeScript gave the reflowed JSDoc the same declarations, the same type for all
17,579 declarations but one constant whose split text is now typed `string`, and the same 2,603 strict
errors.

Then `max-len` 120 and `complexity` 20 became errors for every linted file, with only the generated
contract types exempt. The 14 interface functions above 20, which phase 5 splits, are recorded in
`eslint-suppressions.json`, and ESLint fails if a recorded finding goes away unrecorded, so the list can
only shrink. The readability ratchet is gone, its findings all fixed: it allowed 160 characters, in four
folders. A new test pins the limits as the gate applies them; it failed on the old configuration
and fails under each of 18 mutants of it. Shared tests rose from 407 to 415. Readability rises to 7.5:
no line is over 120 anywhere and no function outside the interface is above 20, both enforced, while the
14 interface functions wait for phase 5 and the strict typecheck for 4d.

The final review found the splits faithful and its two important findings in the new guard. Its own
check minified old and new code with esbuild, a different parser from the phase's tool. 78 of the 117
files came out byte-identical; every other difference was a test name, whitespace in a child-process
script, or the one regular expression. It also planted 40 differences against the tool: 7 got through, none
of them in this range. But the test that pins the limits read one made-up file per area and banned a list
of options, so an override for one file or folder, a real file ignored, `.cjs` files dropped, or an option
it didn't list could switch the limits off, with the test and `npm run lint` both passing. It also missed
blanket and wrapped disable directives. Now every tracked JavaScript and TypeScript file must get
exactly both limits (`fc52df2`). The tree is also linted with inline configuration off: its findings must
equal the recorded ones, file by file, and no count may rise (`f0ebcee`). That found `src/shared/domain.d.ts`
linted by nothing, and it now is; 31 mutants of the configuration and of the directives each fail the
test. The review also showed that 76 of the 127 cuts in product code fell mid-phrase, so a message a
person reports could no longer be found by searching the code. The joined messages were cut again, after
a sentence or clause where one fits, leaving 7 mid-phrase, four of them in the sign-in logo's SVG path
data (`c966c51`). Five reworded test names lost a detail and were fixed; two are back to their old
wording (`fb82a0b`). Each change was proved the same as before phase 4c. Readability stays at 7.5.

Phase 4d turned TypeScript's full strict mode on for the whole backend: 2,603 errors in 67 files (the spec's
2,123 predates the 4b splits) are now none, so no implicit `any` or untyped catch variable can come back.
The code is JavaScript checked through JSDoc, so every fix is a comment (`@param`, `@type`, `@typedef`) or a
cast written `/** @type {T} */ (x)`, which adds only parentheses. All 57 changed files were proved to
parse to the same syntax tree as before, apart from one message in `picks.js` whose template became two joined
strings (same text); an independent check with another parser found only that. TypeScript's own infer-from-usage fix was tried on the first 31
files and rejected: it cleared 275 of 460 errors by writing 416 explicit `any`. The types were written by
hand from the code, its callers and the contract types, the first 21 files by one session and the other 36
by four parallel agents, each in its own copy of the repo, one more reconciling the places where their types
met (58 errors, mostly one shared project-lease type, `openAlbum`'s return type and the possibly-null
result of `raw.js`). Explicit `any` used as a type rose from 77 to 126: parsed or unvalidated journals and records, thrown values of
unknown shape, and caught errors read several times, plus a few where a cast would push a message line over 120 or
begin a statement; `count-any.mjs`, which also counts the word in prose, reports more. `native/backend/tsconfig.checked.json` now simply
inherits the root configuration's strict mode, and a new test pins it: it fails on the old relaxed
configuration and fails under each of its mutants (each option relaxed, strict off, a file excluded, the
command dropped from `npm run typecheck`), and since the review it pins every option `strict` turns on and refuses
`@ts-nocheck`, `@ts-ignore` and any `@ts-expect-error` beyond the five that stay. Shared tests rose from 413 to 417. Readability rises to 8: its
third criterion, the strict typecheck, is met and enforced, while the 14 interface functions above
complexity 20 still wait for phase 5.

Typing exposed runtime risks that the old `any` hid. None is fixed here, since 4d changes nothing that
runs; the open items list them.

The final review confirmed that nothing that runs changed, with a second parser, acorn, run apart from the phase's
tool: all 57 files matched but the one `picks.js` message, and it caught every planted difference. It sampled 45 of
the 399 casts and tags against their callers. One cast hid a tag narrower than its caller: `createAlbum` and
`firstPlan` claimed `templateCollections` required and `autoFill` never `false`, while the code accepts both, and
`album.create` cast the request to hide it. The tags now say what the contract says and the cast and a second
useless one are gone. The test pinned only four options, so relaxing `strictNullChecks` or adding `@ts-nocheck`
passed it; it now pins all nine that `strict` turns on and every directive, and fails for each. The deliver and
render lease alias is named `HeldProjectLease`, and a cast in `picks.js` replaced two `any`. A cast at the one new
`@ts-expect-error` would begin a statement, where Prettier's `;` changes the syntax tree, so it stays, with its
reason. Four caught errors read once keep `any` because a cast there pushes a line past 120.

Phase 5 gave the interface its tests and finished the readability work. Every place, dialog and shared control now
renders in a test through the real bridge and contract validators, in a happy-dom window, against a fake shell that
answers from `native/contracts/examples.json`; each asserts named controls, keyboard operation and no serious or
critical axe-core violation, and the whole app (deep link, shortcuts, menu commands, error log) runs too. The
interface tests rose from 83 to 188 and cover 92.7% of the lines in `native/ui/src` (94.2% with `main.tsx`). A
test that passes on its first run proves little, so 20 mutants were run on the whole interface suite (arrow
keys, Escape, validation, a disabled button, toast roles, account states, zoom limits, shortcut guards, the
undo and plan helpers) and 6 on `curation.js`: 24 failed a test, and the four that passed (a zoom clamp, a guard
for moving a photo in its frame, the landscape test for a square picture and the direction of the perceptual
hash) each got a test that fails without them. The first draft of several tests passed only on the first
half second of a view (a button that is called "Export" for 100 ms, a sheet that is "Not rendered" until the plan
arrives); with the waits now including the fake shell's answers, the suite stayed green on a machine under heavy
load. The 14 interface functions above complexity 20 are split, and every complexity entry is gone from
`eslint-suppressions.json`. Nothing visible changed, and that is shown, not asserted: with `SNAP_OUT` set the
suite records the page after each wait, and 274 recorded pages are byte-identical before and after the splits;
`colourMatrix` agrees with the old version on 300,000 random adjustments. The five accessibility suppressions
recorded for this phase were real: a photo on the spread could be selected, and so adjusted or moved in its frame,
only with a mouse. Frames are now focusable buttons (their tools sit beside them, because axe rejected buttons
inside a button), inspector rows have a Select button, and the frame adjuster takes arrow keys, plus and minus;
`eslint-suppressions.json` has no interface entries left (six inline directives with reasons remain, one new). `src/curation.js`, the one weak module the shared suite still had (59%),
reached 99% with tests on real small pictures; the other modules the baseline names were already above 85% in
the suite that owns them. A plain backend `npm test` now finds the engine in `native/dist` when the variables are
unset (2,598 tests run, one fails: Poppler), and with no engine at all the tests that cannot start one skip with how to get one,
where 521 failed; every other failure stays a failure, so about 80 tests still fail in that case (consequences of
the missing helper seen further along; the first version skipped those too, and the review rightly objected that
it could hide real bugs). CI still builds its engine
and rejects any skip. Coverage limits rise to shared 92% of lines and 90% of branches, backend 95% and 90%
(measured 97.1/93.9 and 97.1/93.1), and the interface 85% of lines. Testing is 9: its last half point needs the
rule tests of phase 6.

Phase 6 covered security. `firestore.rules` now has tests: `test/rules/firestore_rules.test.js` tries `get`, `list`,
`create`, `update` and `delete` as the owner, the record's own customer with a verified email, the same address
unverified, another customer and an anonymous caller (25 cases), and goes on to each payment field (changed and
deleted), machine claiming, what a new record may hold and its id, the app's own writes in order and the owner
with an unverified email; 59 tests in all. They run
against the emulator under the offline demo project `demo-album-studio`, so they can't reach Creative Hubb's
Firebase project, from a package of their own in `test/rules/` (the emulator tooling is 450 MB and never ships).
The emulator needs Java, which this Mac doesn't have, so here they skip apart from one static check; a new CI job
on Ubuntu installs Temurin 25 (firebase-tools 16 refuses older), runs them and fails on any skip. That job hasn't run yet, because nothing is pushed,
so Security stays at 8.5 until it passes. Writing them, and the review after, found three weaknesses in the rules, now fixed in
`firestore.rules` but not deployed: `create` checked a record's email but not its id, so a customer could take the
id of an address that hasn't signed in yet and lock its owner out; `create` let a new record hold any field, such
as a planted `machineId` or `licName`; and because reading a missing field is an error in the rules language, a
customer's record with no `machineId` field (which is how the app's first sign-in leaves it) refused the
customer's own updates. Nobody could gain a licence through any of them. Deploying is the owner's call, after the
rule tests pass in CI; `SECURITY.md` says what to check first. The Google-rename fix (`97b4c96`) is in the branch, with
tests in the shared and backend suites, and the rule tests check `licName` both ways. The interface's Content
Security Policy is tighter: `default-src 'none'`, scripts, styles and images only from the app itself, and no more
inline styles or `data:` and `blob:` images, none of which the interface used (Preact sets styles through the
CSSOM). Every place was opened in a browser under the new policy with no violation, and `native/ui/test/csp.test.ts`
pins the policy and scans the source for the usual things that would need an allowance. The packaged app still has to be
checked by hand, since WebKit runs it. The licence signer had no behaviour test; `test/license_signer.test.js` now
runs it on a free loopback port with a throwaway key. `SECURITY.md` holds the threat model: assets, attackers,
each trust boundary with its control and the test that checks it, and the known gaps. Twenty mutants of the policy,
the signer and the rules file each failed a new test; mutants of the rules' logic wait for the emulator in CI.

Phase 7 covered performance and storage. Delivery and project saves read each byte many more times than they
wrote it: the journal check before installing, before retiring and after retiring hashed every retained snapshot
again although nothing had touched it. Each publication now remembers a snapshot's digest with the identity it was
read at (device, inode, size, modification and change time) and reads it again only when that changes; recovery in
a later run still reads everything. With one-second timestamps (HFS+, as on the albums drive) a same-size
rewrite within the second it was read goes unseen until recovery or history removal, which read every byte; renders
accept the same limit. Bytes hashed per payload byte fell from 8 to 5 for a first delivery, 16 to 9 for one
that replaces earlier files, 17 to 11 for a project save and 23 to 15 when a `.bak` already exists. Budget tests
pin those numbers, so every publish path (renders, files, delivery, projects) now has one, and a snapshot rewritten
in place while its stage retires is read again and reported. `lib/history_retention.js` sizes a delivery or
project history and removes all but the newest three committed histories: each is validated with the same identity
checks recovery makes, renamed to `.removing-<name>`, validated again, and given a marker naming each file with its
identity; emptying removes only those files, unchanged. A removal that was interrupted is finished by the next one
through its marker, or renamed back and examined afresh if it has none; a link, a plain file or a changed folder
under that name stays. Rolled-back, edited, copied and unknown histories stay, with the reason. Delivery removes under its lock and
projects under the album lease; a lease lost part way stops the removal. Settings can't offer it yet: a new method
changes the contract that the pinned engine embeds, and CI rejects the drift until the engine is re-pinned. The
cache audit found that every app cache (lab thumbnails, RAW previews, Best-picks scores, template backdrops) is
keyed by content, so an edited sheet or photo leaves its old entries behind, and Clear refuses any cache that isn't
empty; macOS may purge them, since they live in `~/Library/Caches`. They are left as they are (1 MB here).
The review found that a leftover `.removing-` link would have emptied the folder it pointed to, that leftovers
were finished without any check, and that a delivery history was checked only against its own journal; the marker,
the identity checks and five more tests fixed them. Fifty mutants, all caught once seven tests were added.
Copying (not hashing) a file on HFS+ is a full read the budgets don't count. Performance is 9: every publish path has a read budget, the spec's measure for it. Reliability is 8.5: removal
can't be reached from Settings until the engine is re-pinned.

Phase 7b made history reclaimable without changing the contract the pinned engine embeds.
`storage.usage` accepts any cache id, so it now reports an album's delivery and project history,
by reading only. Settings lists them under "Album history", apart from the caches, with no Clear
button and outside the cache total; it asks the contract which ids `storage.clear` can name.
`lib/history_storage.js` removes all but the newest three committed histories of each under the
album's project lease, project saves first, and a lost lease stops it at the next check.
`npm run history:prune -- "<album>" [--keep N] [--dry-run]` runs it for the album's owner and prints
what stayed and why; while it runs, other operations call the album busy in a "history removal".
The review found that a copy of a project sharing the original's output folder could remove the
original's deliveries, because removal never compared a journal's album; removal now requires the
project file and keeps another album's delivery with that reason (913e40e). It also found that
sizing went through the publishing setup, so opening Settings wrote to the output folder, and a
linked or read-only output folder hid every cache size; sizing now only reads (14700f6). Both
fixes came with tests that failed first. Of 43 mutants, 42 were caught; the one left removes the
command's search for the bundled engine, which the test runner already does for every process.
Reliability is 9: history can be reclaimed with validated removal, and cache growth was audited.
The Settings button still waits for the engine re-pin.

## Phases

| Phase | Status |
|---|---|
| 0. Commit Codex's work | Done 2026-10-28 |
| 1. Docs and repo hygiene | Done 2026-10-28 |
| 2. Architecture | Done 2026-10-28 |
| 3. Tooling | Done 2026-10-29 |
| 4a. Null-checked types | Done 2026-10-29 |
| 4b-1. Contract runtime and shared modules | Done 2026-10-29 |
| 4b-2. Verified reads, publication and locking | Done 2026-10-30 |
| 4b-3. Rendering, colour, PDF and proofs | Done 2026-10-31 |
| 4b-4. Albums, projects, account and server | Done 2026-11-06 |
| 4b-5. Tool scripts and a test fixture | Done 2026-11-07 |
| 4c. Long lines and lint limits | Done 2026-11-09 |
| 4d. Strict backend typecheck | Done 2026-11-14 |
| 5. Testing and UI | Done 2026-11-14 |
| 6. Security | Done locally 2026-12-21; the rule matrix awaits its first CI run |
| 7. Performance and storage | Done locally 2026-12-21 |
| 7b. Reclaim history without an engine re-pin | Done locally 2026-12-21; the Settings button waits for an engine re-pin |

## Open items

- Phase 7b: removing history from Settings needs a `storage.clear` id or a new method, so an engine
  re-pin. `scripts/prune-history.js` finds the engine through a test helper
  (`native/backend/test/helpers/bundled_engine.js`); it belongs somewhere both can share. Delivery
  removal doesn't take the output-folder lease that exports take; the project lease and the delivery
  lock exclude the same album's work, and the album check keeps other albums' deliveries.

- Phase 6: the rule matrix has run only as far as its static check; its first CI run needs a push. The three
  rule fixes (`SECURITY.md`, known gaps) need a deploy once that run passes.
  The tightened Content Security Policy has been checked in a browser, not yet in the packaged app.

- Phase 4: Codex's code added 26 long lines; its two over-complex functions, `requestOf` and
  `validateExpectation`, were split in 4b-2. The 10,000-entry message names the wrong operation in
  some paths; render recovery lists `.album-studio` without an entry bound.
- Phase 4: 18 errors thrown from catch blocks carry no cause (`eslint-suppressions.json`).
  `serializeError` copies recovery metadata from the cause chain, so each site needs its own
  decision and test. ESLint 10 counts two more complex functions than ESLint 8 did
  (`psd_template.js`, `project_lock.js`) with no code changed. `native/ui/spike.html` is a
  leftover shell feasibility page.
- Phase 4 (from 4a): four copies of one ag-psd canvas shim (`parity.js`, `preflight.js`,
  `psd_template.js`, `template_check.js`); `finishPrivateStage`'s `onRetired` option, which
  nothing passes; and three explicit `any` types for 4d to narrow (`makeCache`'s result,
  `onConflict`'s conflict, the overlay list).
- Phase 4 (from 4b-1): the proof renderer's pinning tests hash the JPEG bytes sharp writes on
  macOS with Apple silicon (CI's platform), so another runner, or a sharp update such as
  Dependabot's weekly ones, needs new pins taken before any renderer change. On an edited-template
  page, two frames with the same name share one slot, so one of their photos is lost; flattened
  pages draw both (this predates 4b-1). `contrastStage` applies clarity, and
  `matchesArray`/`matchesObject` return false or nothing where `matchesCombinator` returns a
  boolean; clearer names would help.
- Phase 4 (from 4b-2): four modules repeat one transaction skeleton of prepare, journal, capture,
  install, commit and recover (`project_transaction.js`, `file_publication.js`,
  `render_transaction.js`, `delivery_transaction.js`); merging them is a design change, not a
  split. When `cache.js` can't examine a moved snapshot, its retention report still names the
  original path (pinned as today's behaviour). The `recovery.renderCommitted` and
  `recovery.publicationCommitted` checks in the failure paths matter only if a commit marker
  appears between two reads, and no test reaches them. Node's coverage report, and lcov with it,
  can count an unreached branch in a large function as covered, so batches 4b-3 on choose pins with
  marked copies and give every extracted predicate a random comparison. A sweep proves old against
  new, so a branch only a sweep reaches still needs a test.
- Phase 4 (from 4b-3): in `templateArt`, 'The template changed while its cached backdrop was
  checked' is thrown inside a `try` whose `catch` swallows it, so the code falls through to a full
  decode, which verifies. `applyFrameEdit` writes `f.hidden` and `f.opacity`, which are recomputed
  for every frame straight after, so nothing reads them. In `frozenPhotos`, `ph.original ||
  ph.thumb` never reads `ph.thumb`, because a `sourceKey` only comes with an original. The `lstat`
  test in `exportFailed` is always true, because both of its outcomes answer true. A proof's
  `skipped` notes reach the `proofs.updated` event and stop there, and they don't name the photo.
  Later batches count a timed-out mutant as caught only if it's a real hang, run the review's
  dropped-`await`, swap and delete mutants beside the operator ones, and make a fake take a turn
  whenever the real call does.
- Phase 4 (from 4b-4): the 14 outcomes no input reaches are left as written. `pages[n] ||
  pages[String(n)]` is one lookup, `data.albumPages ||` and `page.photos ||` follow a migration that
  has set them, `typeof request.method === 'string'` follows the envelope's own check, and
  `prepareSourceAliases`' `if (id)` always has an id. So is `slice(0, 1024)` on an unknown method's
  name, which the envelope already keeps to 1,024 characters. `createAlbum` sets its `creating` flag
  only after its checks, so two creates started together both run until the exclusive rename picks
  one, and a relative parent folder passes `validateCreateInput` and is refused only after the
  thumbnails, by the project's own check. `bindMachine` checks the generation again after its
  reread, which every way out already does. A reply too big to send now gets an answer, but it says
  the reply 'did not match the supported format' before the detail that it's too big, and the
  end-to-end row that shows the helper staying up runs without the helper's main loop, so it relies
  on the absent 'protocol output failed' line. An event too big to send still closes the channel,
  as its comment asks.
  The final review added: `fd29a43` also raised the template read limit from 512 MiB to 2 GiB,
  which nothing pins, so a template that size is now read whole instead of refused; `allowedOffline`
  answers a sign-out correctly only while it stays synchronous; the operation reference limit is
  pinned at 1,000,000 and 1,250,000 but not just above; a few constants pass the whole suite when
  moved by one (the server's default of 128, the temporary project name, `preflight`'s pixel limits);
  and a comment in `preflight` now sits above the wrong function.
- Phase 4 (from 4b-5): ag-psd refuses CMYK and Lab files, so the template audit's 'Not RGB
  (CMYK/Lab)' row can only count greyscale, and a CMYK template shows as a failed file naming its
  mode; counting it needs a decision about layers that can't be read. The 14 outcomes no input
  reaches are left as written. A policy given to the architecture check replaces the default whole
  and must name `forbiddenPackages`; without it the check throws on the first package import.
  The final review added: the template audit counts the effects, blends and adjustments of hidden
  layers and of layers inside hidden groups, and never counts effects on a group, both waiting for a
  decision on what hidden template content means; a comment in `colormatch`'s `writeArtifacts` says
  the side-by-side is at the reference's size, but it is at the comparison size; the phase added 22
  lines over 120 characters, for 4c. A few things are still unpinned: the 'Auditing 2 templates'
  line, the raw PSD fixture's fifth-channel premultiplication (one pixel only), that the schema
  inspector reads a node's children lazily, the architecture rows that would still pass if the
  contract check crashed, and some malformed pins, manifests and hand-written policies, each of
  which fails closed or changes only a message.
- Phase 4d (found by the stricter types, not fixed because 4d changes nothing that runs): `raw.js`'s
  `verifiedDerived` returns null when neither a derived image nor its evidence file exists, and
  `deriveCached` and `placeableEvidence` are now typed non-null, so `render.js`, `thumbs.js`, `preflight.js`
  and `parity.js` would read `.file` on null if the cache folder were cleared between derivation and read;
  `preflight.js`'s `checkFrame` reads `mask.left` on a null mask when a frame layer has image data but
  zero-size bounds; `deliver.js`'s `exportSpread` reads a spread's sheet fields as always set, which holds
  only because `startExport` filters out the `nosheet` and `blocked` spreads first; `render.js`'s
  `freezePhotos` finds a photo's input with no check that it exists; `deliver.js` lists `n` twice in an
  `export.progress` event (harmless, the same value). Each deserves a test that fails first, then a fix.
- Phase 4 (from 4c): one JSX span, the removed-photos warning in `AlbumSettings.tsx`, keeps a hand
  layout under `prettier-ignore`, because Prettier measures its last word as ending at column 120 and
  then appends `{' '}`; a later edit there must keep it within 120 by hand. The code that tests run in
  child processes stays compact, broken between tokens rather than formatted.
- Deliver (from 4b-4's export fixes and review): sheets stay in the folder they were rendered in,
  so a new output folder means a re-render, which the panel warns about; the warning counts only
  current and changed sheets, so rendered spreads that are now blocked (a template drive unplugged,
  photos gone) stay behind unwarned. A sheet of 2 GiB or more passes the export check, then stops the
  whole export with a message naming a hidden temporary file. The first export check of a session
  still takes about 25 seconds on a 15-spread album. A finished render asks for two export checks
  that overlap, and the first answer is thrown away; the guards that drop a superseded answer or
  failure are right but unpinned. While the render plan has failed, the header reads 'Sheets go to
  …' rather than naming the album's folder, and while it is checked or has failed the render button
  reads 'All sheets up to date'. A sheet folder whose drive is away is reported in the system's words
  ('ENOENT: no such file or directory, mkdir …'), not as a drive to plug in. The elapsed timer's
  once-a-second redraw is untested.
- CI: the engine pin at `5301ba3` holds on GitHub as well as locally. Run 41062213208 on `3c0ac25`
  passed all three jobs, including the native workspace job that had failed on all three earlier
  finished runs of this branch. Run 41076354641 on `13b90ce`, the first on `Album-Studio-2.0`,
  passed all three as well, so the six commits after `3c0ac25` are covered. That run was started by
  hand after Actions was turned on. Run 41099409111 on `2449d75` was started by the push and passed
  all three jobs, so pushes now start CI there:
  [docs/quality/ENGINE_PIN_AND_CI.md](docs/quality/ENGINE_PIN_AND_CI.md).
- Phase 6: the broker accepts `project.json` as a target without the project lease;
  `replacesSource` is misnamed; hard-link aliases are untested.
- Phase 7: lock histories, `inputs/` and orphan stages grow without bound; opening an album runs
  four settled checks per spread. Delivery and project history removal (`lib/history_retention.js`) has no method
  or Settings control: both change the contract the pinned engine embeds. App caches are keyed by content and
  never pruned, and Clear refuses any non-empty cache; reclaiming them needs every writer to coordinate with it.
- Production requirements still open: [docs/quality/RECOVERY_AND_VERIFICATION.md](docs/quality/RECOVERY_AND_VERIFICATION.md).

## History

- The full log of earlier iterations (to 2026-10-19) and Codex's scorecard:
  [docs/quality/archive/](docs/quality/archive/).
- Raw evidence moved out of git: [docs/quality/ARCHIVE.md](docs/quality/ARCHIVE.md).
- Recovery and verification guidance: [docs/quality/RECOVERY_AND_VERIFICATION.md](docs/quality/RECOVERY_AND_VERIFICATION.md).
