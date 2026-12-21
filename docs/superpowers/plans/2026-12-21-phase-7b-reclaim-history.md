# Phase 7b: reclaim history without an engine re-pin

**Goal.** Make delivery and project history reclaimable now, with the validated removal phase 7
built, and show its size in Settings, without changing any contract the pinned engine embeds.

**Why this is possible.** `storage.clear` takes ids from a fixed enum, so a removal button needs a
contract change. `storage.usage` reports caches whose `id` is any string, so it can report the two
histories today. Removal runs as a command the album's owner starts, under the same album lease
the app takes, so it can't run while Album Studio is working on that album.

## Tasks

1. `native/backend/lib/history_storage.js`:
   - `albumHistoryUsage(album)` gives two album-scope entries, `delivery-history` and
     `project-history`, with bytes and files. An album with no output folder yet has an empty
     delivery history.
   - `pruneAlbumHistory(album, { keep = 3 })` takes the album's project lease (kind
     `history-prune`) and removes old project saves and then old deliveries, keeping the newest
     `keep` of each. It returns both outcomes.
   - Tests use real saves and real deliveries. They cover sizes, removal, a refusal while another
     owner holds the lease, and an album with no output folder.
2. `storage.usage` appends the two entries when it's given an album. The contract example test
   and the storage tests are updated.
3. Settings:
   - Lists the histories apart from the caches, without a Clear button, and leaves them out of
     the cache total.
   - Says they're kept for recovery and how to remove older ones.
   - A UI test checks that no Clear request is ever made for a history id.
4. `scripts/prune-history.js <album folder> [--keep N] [--dry-run]`:
   - It finds the bundled engine helpers the way the tests do.
   - It prints sizes before and after, and each kept history with its reason.
   - `--dry-run` only measures.
   - A test runs it on a scratch album.
5. Mutation-check the new tests. Then run a fresh review and one fix pass. Record the phase in
   the log, and re-score Reliability against "reclaimable history with validated removal".

## Rulings

1. Removal is a command, not a Settings button, until the engine is re-pinned. If that's wrong,
   it costs a user without a terminal the ability to reclaim space. The command is meant for the
   album's owner, and the button follows with the re-pin.
2. Project history goes first and delivery history second, both under one lease. A history that
   fails its checks is kept with its reason and doesn't stop the run. A lost lease or an unusable
   history folder does stop it, before delivery history is touched. If that's wrong, the cost is
   one more run.
