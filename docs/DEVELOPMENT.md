# Development

How to build, run and test Album Studio. A fresh clone should be productive from here.

## Prerequisites

- macOS 13+ on Apple silicon, with Xcode's command-line tools.
- Node.js 22.23.3 and npm, for the helper's tests and the interface's build. The packaged app
  carries its own Node.js.
- Rust/Cargo 1.99.0 through rustup, for the pinned shell and PhotoCraft engine.
- Poppler (`brew install poppler`) for the required independent PDF colour test. With
  Homebrew's little-cms2 2.20 the test fails on one CMYK patch; CI renders it through
  little-cms2 2.19.1 instead (see `.github/workflows/ci.yml`), and `ALBUM_STUDIO_PDFTOPPM` can
  name a renderer set up the same way locally.
- The exact PhotoCraft revision reconstructed at `native/photocraft`. It is a separate,
  ignored repository. Setup verifies existing source and never resets it.

## Install

```bash
npm ci                       # the locked shared/helper packages
npm ci --prefix native/ui
brew install poppler
rustup toolchain install 1.99.0 --profile minimal --component rustfmt --component clippy
rustup override set 1.99.0
node native/scripts/engine.mjs setup
node native/scripts/engine.mjs check
node native/scripts/engine.mjs build
node native/scripts/engine.mjs test-node
cp .env.example .env         # sign-in settings: Firebase project and Google OAuth client
```

`.env` is git-ignored, and by default it isn't built into the app. Each Mac supplies its own:
the helper reads it from `~/Library/Application Support/Album Studio/.env`, then from the
repository root (when run from source), then from the Album Toolkit's folder.
Configure a private development environment; test fixtures do not require real account secrets.
See [engine setup and CI](quality/ENGINE_PIN_AND_CI.md) for pin checks, alternate targets and
fresh reconstruction. Local iteration-5 checks used Node 22.22.3; packaged 22.23.3 runtime
verification remains separate.

## Build and run

```bash
npm run build                # native/scripts/package-mac.sh → native/dist/Album Studio.app
npm start                    # open it
```

Packaging refuses an existing destination. To preserve an existing app, choose a new one:

```sh
ALBUM_STUDIO_PACKAGE_PATH="$PWD/native/dist/Album Studio - review.app" npm run build
open "native/dist/Album Studio - review.app"
```

`npm start` always opens the default bundle. A successful test/build does not update that bundle.

The package script does the following:
- builds the pinned release shell, engine and source-checksummed atomic file helper;
- bundles the interface and the helper, with exactly the modules and packages it needs
  (`native/scripts/collect-backend.mjs`);
- bundles Node.js 22.23.3 from nodejs.org, pinned by SHA-256 and downloaded once into
  `~/Library/Caches/AlbumStudioBuild`;
- adds the licence texts and signs the app ad hoc (for this Mac).

Options are documented at the top of the script, including Developer ID signing
(`MACOS_SIGN_IDENTITY`).

For work on the interface:

```bash
npm --prefix native/ui run watch           # rebuild on change
node native/ui/dev/serve.mjs               # the interface in a browser (no helper: screens only)
```

A debug build of the shell (`cargo build -p album-studio` in `native/photocraft`) loads the
interface from `native/ui/dist` and the helper from `native/backend`. Runtime captures require
the compiled `album-studio-rename-exclusive` beside the CLI; use the engine build command above
or set `ALBUM_STUDIO_RENAME_CLI` to the current compiled helper. Native UI/accessibility checks
require an authorised GUI session and disposable albums; a debug socket is not approval.

Two environment settings help with testing:
- `ALBUM_STUDIO_DATA_DIR` and `ALBUM_STUDIO_CACHE_DIR` keep a test run's data out of the real
  folders.
- `ALBUM_STUDIO_ACCOUNT=skip` skips the subscription check. It never works in the packaged
  app.

## Quality gates (before every commit)

| Command | Checks |
|---|---|
| `npm run format:check` | Prettier formatting of the JavaScript, TypeScript, JSON and YAML; `npm run format` fixes it |
| `npm run lint` | ESLint 10 over all JavaScript and the interface's TypeScript (typescript-eslint, jsx-a11y); any warning fails. `eslint-suppressions.json` records findings left for later phases and may only shrink (after a fix, `npm run lint:eslint -- --prune-suppressions`). Every linted file is held to the readability limits: no line over 120 characters (strings and comments included) and no function above complexity 20, as errors; only the generated `native/contracts/types.ts` is exempt, and `test/lint_limits.test.js` pins both |
| `npm run typecheck` | `tsc` over the shared modules and backend files that opt in with `// @ts-check` (strict), every backend runtime file in full strict mode (`native/backend/tsconfig.checked.json`; `test/typecheck_strict.test.js` pins it), and the interface |
| `npm run check:architecture` | Dependency boundaries, module reachability, canonical contracts and the packaged closure |
| `node native/scripts/engine.mjs test-node` | All three application suites against the pinned CLI/helper (`npm run test:strict`), with coverage limits on the shared and backend suites; rejects skips |
| `npm --prefix native/ui run build` | Production interface assets |
| `npm run test:rules` | The Firestore rule matrix against the emulator (`npm ci --prefix test/rules` once; needs Java 25+, so CI runs it when this Mac lacks Java; see [SECURITY.md](../SECURITY.md#testing-the-rules)) |
| `cargo fmt --all -- --check`, `cargo test --workspace --locked --features heif` | Native workspace (in `native/photocraft`) |
| `cargo clippy --workspace --all-targets --locked --features heif -- -D warnings`, `cargo xtask layers` | Native lint and dependency boundaries |
| `cargo xtask test-corpus` | Checksum-verified real-file engine corpus |

`npm test` alone is insufficient for acceptance: on a machine with no engine it skips the tests
that need one. The strict gate requires a provenance-tagged CLI and the current atomic helper, and
rejects any skip. Poppler is required and absence fails its PDF test. A successful Node gate does
not imply full native workspace, corpus, hosted CI or installed-app checks passed. Exact evidence
and open requirements are in [the archived quality log](quality/archive/QUALITY_IMPROVEMENT_LOG-2026-10.md),
[the evidence archive](quality/ARCHIVE.md) and [recovery guidance](quality/RECOVERY_AND_VERIFICATION.md).

Backend test files run with concurrency 2. In-file job/process races still run concurrently;
this bounds simultaneous engines and decoder allocations on the 16 GiB verification Mac.
Run coverage and the strict gate sequentially.

Coverage limits only rise: shared 92% of lines and 90% of branches, backend 95% and 90%, and the
interface 85% of lines (measured 2026-11-14: 97.1/93.9, 97.1/93.1 and 92.7 for the interface). Check
them with:

```sh
npm run test:coverage
npm --prefix native/backend run test:coverage
npm --prefix native/ui run test:coverage
```

The backend run finds the engine itself when the two variables below are unset (see the next
section), so it needs no setup beyond a built engine in `native/dist`.

For heavy tests, set `TMPDIR` to a fresh disposable directory on a volume with enough free
space. Filesystem semantics matter: iteration 4 found HFS one-second timestamps could hide
changed/restored source contents. Do not replace that coverage with timestamp-only assertions.

The headless benchmark creates distinct synthetic 12 MP JPEGs, renders at 300 PPI, repeats
warm operations, verifies reorder ownership and rasterises the output PDF independently:

```sh
ALBUM_STUDIO_PHOTOCRAFT_CLI=/absolute/target/release/photocraft-cli \
ALBUM_STUDIO_RENAME_CLI=/absolute/target/release/album-studio-rename-exclusive \
node bench/native_pipeline_bench.js --profile pilot --rss-gib 2
```

Start with the pilot and review its retained `bench/fixture/native-pipeline-*/report.json`.
Larger profiles require an explicit disk ceiling; the harness checks available space, records
source hashes and aborts at its time/RSS ceilings. Those ceilings are test safety limits, not
accepted production budgets. Synthetic textures and simple rectangular templates do not
certify camera RAW, layered customer templates, actual UI responsiveness or real lab output.

## Run one suite

The backend tests drive the real PhotoCraft engine through two variables:
`ALBUM_STUDIO_PHOTOCRAFT_CLI` is the engine's command-line renderer; `ALBUM_STUDIO_RENAME_CLI` is the
atomic-rename helper that publication uses. When either is unset, or names a file that isn't there, the
backend suite takes it from the app bundles in `native/dist` ("Album Studio Latest.app" first, then the
others, newest first). Set them yourself to test another engine:

    export ALBUM_STUDIO_PHOTOCRAFT_CLI="$PWD/native/dist/Album Studio Latest.app/Contents/Resources/bin/photocraft-cli"
    export ALBUM_STUDIO_RENAME_CLI="$PWD/native/dist/Album Studio Latest.app/Contents/Resources/bin/album-studio-rename-exclusive"

With no engine anywhere, a test that fails because it cannot start one is skipped, with "PhotoCraft engine not found:
build one into native/dist … or set ALBUM_STUDIO_PHOTOCRAFT_CLI and ALBUM_STUDIO_RENAME_CLI", rather than
failing; other failures stay failures, so some tests that depend on the engine's side effects can still fail
until one is built, and the strict gate rejects any skip. Then run any one suite or file:

    node --test test/*.test.js                                   # shared modules
    npm --prefix native/backend test                             # backend helper
    npm --prefix native/ui test                                  # interface: logic and views
    node --test --require ./native/backend/test/helpers/engine_env.js \
      native/backend/test/publication_broker.test.js             # one backend file

## Interface tests

The interface's views are tested in `native/ui/test` as the app runs them: a happy-dom window, the real
bridge and contract validators, and a fake shell (`test/helpers/shell.ts`) that answers each method from
`native/contracts/examples.json` unless a test gives it something else. A small loader
(`test/helpers/loader.mjs`) compiles the TypeScript and TSX with esbuild. Each view test asserts named
controls, keyboard operation and no serious or critical axe-core violation (`seriousViolations()`; colour
contrast is checked from the style sheets in `contrast.test.ts`, because the test window has no layout).

Tests wait with `settle()` or `until()`, which also wait for the fake shell to have answered. With
`SNAP_OUT=<folder>` set, every wait records the page, which is how a change that must not alter what is
drawn is checked: run the suite before and after, and compare the folders.

## Removing old album history

Each delivery and project save keeps the files it replaced, for recovery, and Album Studio never
removes them on its own. Settings shows how much space they take. To remove all but the newest
three committed ones of each:

```bash
npm run history:prune -- "/path/to/album folder" --dry-run
```

Without `--dry-run` it removes them; `--keep N` keeps a different number. Each history is checked
the way recovery checks it before anything goes, and a delivery must name this album's project
file; a rolled-back, edited, unknown or other album's one stays, with its reason printed. The command takes the album's lease, so it stops with "busy" while Album
Studio is editing, rendering or delivering that album. Settings gets a button for it once the engine
is re-pinned, because `storage.clear` can only name the caches in the contract that engine embeds.

## Accounts

Sign-in uses the same Creative Hubb accounts as the Album Toolkit:
- Google sign-in happens in the user's browser.
- The user's record lives in Firestore (`firestore.rules`): activated, an expiry date, one
  machine. The rules' tests are in `test/rules/`.
- The licence is saved to `~/.ch_toolkit_license`. The licence server in `server/` signs it and the
  app verifies it with `src/license_public_key.pem`; the owner's admin panel, outside this
  repository, calls that server.

The code is in `native/backend/lib/account.js`, and the helper refuses album work until the
check passes.
