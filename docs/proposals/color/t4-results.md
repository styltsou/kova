# Color search — T4 results

T4 (2026-12-12): color search in Rust. A folder, one to five colors in, ranked photos and an honest
coverage count out. No interface: the search row, chips and picker are T5, which needs interaction
approval. Part 2 is built when T5 is.

## What was built

- **Ranking** (`gallery-core/src/color/ranking.rs`), ported from mnemee's color search with its
  constants unchanged: searched colors within 0.008 of each other are one color; every searched
  color gets its own palette color within 0.12 (OKLab), by minimum total distance; each match is
  scored Gaussian(distance, σ 0.075) × prominence (0.7 + 0.15·√coverage + 0.15·salience);
  relevance is 0.8 × the geometric mean + 0.2 × the worst match; results need
  max(0.24, 0.4 × the best). Pure functions with their own tests.
- **Search** (`color/search.rs`, `ColorSearch`): lists the folder the way All photos does
  (`tree::scan_tree`: same skip rules, hidden entries and `.nomedia` folders left out), keeps
  photos, reads every palette cached under the folder in one pass, and ranks them. A cached
  palette counts only when the file still has the size and date it was computed for. The answer
  has up to 100 hits (path, size, date, relevance), the searched colors after merging
  near-duplicates, and the coverage: photos in scope, with a palette (`ready`), `waiting`, and
  whether the folder was too large to list whole (`truncated`).
- **Reading what is missing** (`thumbs/palettes.rs`): the photos with no usable palette go to the
  palette filler as a second list that is served before the browsing notes, since someone is
  waiting for them. It works only while no thumbnail is waiting, at search-indexing priority, and
  a new search replaces the list. Reading the list uses a few threads: a quarter of the cores, at
  most four, started on the first search that has photos to read. Browsing alone still uses the
  single thread of T2. `cancel` ends the list too. What was read stays cached, so the next
  search, in this folder or another, starts further along.
- **Requests**: like text search, `request` grows with every search; an older one ends with
  `cancelled`, also while it is still listing the folder.
- **Commands** (`src-tauri/src/commands/color.rs`): `color_search(request, colors, folder,
  limit)` with `#rrggbb` colors (also `rrggbb`, `#rgb`) and `cancel_color_search(request)`. A
  search counts as foreground work, so AI Search indexing waits. Without a metadata cache the
  command says search is unavailable. No typed frontend wrapper yet, as for T2: T5 adds it with
  its first user, and must call `cancel_color_search` when the results are dismissed.
- **Cache**: `MetadataCache::palettes_under(folder, each)` reads the current-version palettes
  under a folder in pages of 4,096, so the cache is free for thumbnails between pages.

## Where this differs from the proposal and from mnemee

- **The assignment limit is 0.12, not 0.16.** mnemee finds the best assignment within 0.16 and
  rejects the photo if any match is over 0.12, which can reject a photo that has an assignment
  entirely within 0.12. Here the assignment is searched within 0.12 directly, which is what
  section 5 of the proposal says. Photos that mnemee finds, this finds too.
- **The assignment is the Hungarian algorithm, not mnemee's bitmask search.** Same optimum, found
  without allocation. The bitmask port took 190 µs per palette when every palette color was near
  every searched color (a black-and-white library searched for grays): 37 s for 190,000 photos.
  The Hungarian version takes 130 ms for the same search. A test checks it against trying every
  assignment on 4,000 random palettes, crowded and spread out.
- **Ties** (exactly equal total distance) go to the more prominent palette colors, then the
  lower palette index. Equal relevance sorts by path, where mnemee sorts by id.
- **Photos only.** Videos have a palette from their thumbnail frame, but the scope is photos, as
  in the proposal, and the background reading never decodes videos.
- **Large folders**: the scan stops at 200,000 photos, as All photos does, and says so in
  `coverage.truncated`. Which photos are left out then is not fixed between searches.

## Cost (measured 2026-12-12)

`examples/color_search_bench.rs`: empty `.jpg` files and random palettes (3–8 colors) generated
in a temporary folder, release build, best of five, load average about 2–4 on 16 cores, warm
file cache.

| Step, 190,000 photos | Time |
|---|---|
| List the folder tree | 34–45 ms |
| Read every cached palette | 120–145 ms |
| Rank every palette, 1 / 2 / 5 colors | 11 / 10 / 7 ms |
| Rank every palette, worst case (5 grays against ten grays each) | 130 ms |
| **Whole search** (listing, reading, ranking, 100 results) | **about 300 ms** |

At 50,000 photos the whole search took about 65 ms. The steps above add up to about 200 ms; the
rest is mostly building the table that matches photos to their stored palettes (not timed on its
own).

- **Reading is the larger cost and ranking the smaller**, as the proposal expected; neither
  needs an index.
- **Not measured**: a cold disk. Listing a large folder whose directories are not in the file
  cache is bounded by the disk, as it is for All photos. The first search in a session may take
  seconds there.
- **Filling is the real cost.** Each photo without a palette needs 4–11 ms (its 512 px thumbnail
  is cached) or about 35 ms (it must be rendered) of one core (`t2-results.md`). With four
  threads, a folder of 10,000 photos with no palettes and no cached thumbnails takes roughly
  90 seconds when nothing else competes, longer when the app is busy. The coverage note exists
  for this.

## Tests

- Ranking (12): the ported assignment and ranker tests, the cutoff, and the comparison with trying
  every assignment.
- Search (13): closest and most prominent first; every searched color needs its own palette
  color; weak matches next to a much better one are left out; scope (subfolders yes, hidden
  folders, `.nomedia`, videos and other folders no); photos without a palette are counted and
  then read in the background; a changed photo is not judged by its old palette; a deleted
  photo is ignored; the limit and tie order; older requests end `cancelled`; bad searches are
  refused; shutting down with work queued.
- Cache (1): palettes under a folder come in path order across pages, stop on request, and skip
  other versions and similarly named folders.
- Hex parsing (1), result shape sent to the page (1).

Checks: `cargo fmt --check`, `cargo clippy --all-targets --workspace -- -D warnings`, `cargo test
--workspace` pass. No frontend change, so the frontend checks are as for T3.

## Not covered

- Not run in the native window: nothing in the interface uses the commands yet.
- Palettes of real photos were not benchmarked at scale (the T1 corpus is 17 photos). The cases
  that matter for speed, a palette nothing is near and a palette everything is near, were.
- Color management (proposal section 6) is unchanged: photos are compared as decoded.
- Open question 2 (neutral palette entries) is unchanged: no special treatment, as in mnemee.
