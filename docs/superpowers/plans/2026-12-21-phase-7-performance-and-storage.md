# Phase 7: Performance and Storage, Implementation Plan

> **For agentic workers:** Carry out this plan task by task, inline. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Every publish path (renders, files, delivery, projects) has a read-budget test; delivery and project
publication reuse a verified read instead of hashing the same snapshot again; retained delivery and project
history can be sized and pruned to the newest three committed ones, interrupted removal included; the other caches
are audited for unbounded growth.

**Spec:** `docs/superpowers/specs/2026-10-28-quality-above-nine-design.md`, phase 7 and build decision 7.

## Global Constraints

Same standing rules as phase 6. The engine pin (`native/scripts/engine/pin.json`) and the engine checkout don't
change. The user's caches are measured by size only. Evidence in `.superpowers/evidence/phase-7/` (git-ignored).

## Baseline (2026-12-21), reads per payload byte

Measured by counting `FileHandle.read` bytes per file, as the render and file-publication budgets do.

| Path | First publish | Replacing earlier files |
| --- | --- | --- |
| Delivery (three 1 MiB files) | 8.00 | 16.00 |
| Project save (2 MiB project) | 17.00 | 23.00 (an existing `.bak`) |

Most of the excess is the journal check that runs before installing, before retiring and after retiring: each one
hashes every retained snapshot again although nothing has written to it since.

## Tasks

- [ ] **1. Delivery.** Remember each staged file's fingerprint with the identity (device, inode, size,
  modification and change time) it was read at; a later check in the same publication re-reads only when the
  identity has changed. Recovery in a later run starts with nothing known. Budget test: 5 first, 9 replacing; a
  staged file rewritten in place while the stage retires is read again and reported.
- [ ] **2. Project saves.** The same for the retained old, next and backup snapshots, including the reads that
  `copyNew` already makes of them. Budget test: 11 first, 15 with an existing `.bak`; the same in-place rewrite
  test.
- [ ] **3. History removal** (`lib/history_retention.js`): size of a history folder; removal of all but the newest
  `keep` (3) committed histories, each checked by its owner's validator, renamed to `.removing-<name>`, checked
  again, then emptied file by file (plain files with one link only). A leftover `.removing-` folder is finished by
  the next removal. Delivery runs it under the delivery lock; projects under the album lease, checked before each
  history. Tests: what goes and what stays (rolled back, edited, extra file), keep 0, an edit between the two
  checks, an interrupted removal for each owner, the lock, the lease.
- [ ] **4. Cache audit.** List every writer into the app cache and the album's `.album-studio`, how it names
  files, and whether anything bounds or reclaims it.
- [ ] **5. Record, review, fix pass.** Log paragraph, scorecard, docs; one fresh Opus review; one fix pass; report.

## Rulings (to confirm in the report, each with its cost if wrong)

1. **No new backend method or Settings control yet.** A method or a wider `storage.clear` id list changes the
   canonical contract, which the pinned engine embeds; CI's native-contract drift check fails until the engine is
   regenerated and re-pinned, which this programme doesn't do. The backend functions are done and tested; wiring
   them to `storage.usage`/a new method and the Settings section waits for the next engine update. Cost if wrong:
   decision 7's user-facing half arrives one engine release later.
2. **Caches stay as they are; the audit is recorded.** Every app cache is keyed by content, so edits leave old
   entries behind and nothing removes them, and `clearStorage` deliberately refuses any non-empty cache until every
   writer coordinates with it. Changing that reverses a preservation-first rule and needs its own design. The
   caches live in `~/Library/Caches`, which macOS may purge. Cost if wrong: RAW previews can grow to gigabytes
   over a season before macOS reclaims them.
3. **Newest by commit time.** A delivery is dated by its committed journal, a project save by its commit marker,
   both by modification time. A history copied by hand fails its identity checks, so it is kept, never counted.
   Cost if wrong: a marker whose date was changed by hand moves its history up or down the order.
