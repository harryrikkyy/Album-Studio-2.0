# Phase 5: Testing and UI, Implementation Plan

> **For agentic workers:** Carry out this plan task by task, inline. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Every view in `native/ui/src/places` and its key components render in a test with no serious or
critical `axe-core` violation, with labelled controls and keyboard operation asserted; each weak module reaches
85% line coverage; engine-bound tests find the bundled engine in `native/dist` and skip with a clear message
without one; coverage limits rise to backend 95% lines / 90% branches, shared 92% / 90%, and a new UI limit of
85% lines. The 14 interface functions above complexity 20 (listed in `eslint-suppressions.json`) are split here
too, and the three `jsx-a11y` suppressions are removed by fixing the markup.

**Spec:** `docs/superpowers/specs/2026-10-28-quality-above-nine-design.md`, phase 5.

## Global Constraints

Same standing rules as phase 4d: push only on the user's word (`git push origin codex/album-quality-improvement:main`,
never `HEAD`); Node 22 at `~/.local/node22/bin`; commit identity through env vars; gate (`commit.sh`) 7/7 before
each commit; no running of the user's app, no access to `/Volumes/Harry/ALBUM BOOKINGS`, no engine build, no edit
to `pin.json`; scratch on the boot volume; real bugs found get their own commit with a test that fails first;
every new test is mutation-checked. Evidence in `.superpowers/evidence/phase-5/` (git-ignored).

## Baseline (2026-11-14)

Shared coverage 97.1% lines / 93.9% branches; weakest `src/curation.js` 59% (others in the spec's list are now
above 85%). Backend figures are in `.superpowers/evidence/phase-5/logs/backend-cov.txt`. UI: 17 logic test files,
no component tests, no UI coverage limit.

## Tasks

- [ ] **1. Harness.** Add `happy-dom`, `@testing-library/preact` and `axe-core` as `native/ui` devDependencies
  (the only new dependencies; lockfile committed). A `test/helpers/dom.ts` registers a happy-dom window, stubs the
  bridge, and exposes `renderView`, `expectNoSeriousViolations`. Smoke test on `About.tsx`.
- [ ] **2. View tests.** One test file per place (Albums, Library, Plan, Review, Deliver, Pending, Tools) and per
  app screen (Frame, Settings, SignIn, About, AlbumSettings), plus key components (Menu, Notifications, Thumb,
  controls, Inspector, Pool, SpreadView, TemplateBrowser, FrameAdjust, NewAlbum, AutoFill, BestPicks, LabNaming).
  Each asserts labelled controls, keyboard operation and no serious/critical axe violation.
- [ ] **3. Fix what the tests find**, including the three `jsx-a11y` suppressions; each real bug in its own commit.
- [ ] **4. Complexity.** Split the 14 interface functions above 20 (main.tsx 2, Deliver.tsx 3, NewAlbum 1, others
  per `eslint-suppressions.json`) with the rendered-view tests as the safety net; empty the suppressions file.
- [ ] **5. Weak modules.** `src/curation.js` to at least 85% lines; any backend module the baseline shows below.
- [ ] **6. Engine discovery.** Tests resolve `native/dist/.../bin` when the variables are unset; engine-bound tests
  skip locally with a clear message; CI still rejects skips.
- [ ] **7. Limits.** Backend 95/90, shared 92/90, UI 85 lines in `package.json` scripts and CI; docs updated.
- [ ] **8. Record, review, fix pass.** Log paragraph and scorecard, one fresh Opus review, one fix pass, report.

## Rulings (to confirm in the report, each with its cost if wrong)

1. New dev dependencies are the three the spec names; none ships in the app. Cost if wrong: a larger install.
2. Complexity splitting joins phase 5 because 4c deferred it here.
3. Coverage for UI is measured over `native/ui/src` excluding generated and type-only files.
