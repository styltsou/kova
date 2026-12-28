# Proposal: color palettes and color search

Status: **approved** (2026-12-12). Built in two parts, task by task (section 8). Part 1 (palettes): T1–T3 built; waits for the human's check in the native window. Part 2 (color search): T4 and T5 built; T5 waits for the human's check in the native Linux window.

## 1. Summary

The viewer's info panel shows each photo's color palette, as Unsplash and similar apps do. The user can
search a folder for photos containing up to five colors, picked freely or taken from a palette's
swatch. Search works in the open folder and its subfolders. It does not depend on AI Search, its
model or its searchable folders.

The palette algorithm is ported from mnemee's `services/image-palette`, which already powers color
search there. **One extraction serves both display and search.** A swatch the user copies from a
palette is a color the index holds, so the photo always finds itself.

## 2. What the user sees

### Palette in the info panel

- A row of swatches under the existing details, at most six, ordered by salience (section 4.2).
  Each swatch's width may reflect its coverage; this is a design detail for the UI task.
- Hovering a swatch shows its hex. Clicking copies the hex. (A **Find photos with this color**
  action on the swatch was proposed and dropped on 2026-12-12: the human wants swatches to stay
  a display; a copied hex can be pasted into search.)
- Videos have no palette (removed 2026-12-23 at the human's request; from T3 until then they showed
  their thumbnail frame's).
- A photo whose palette is not cached yet shows a brief placeholder while it is computed (well
  under 50 ms in the estimate below).

### Color search

- Colors are typed in the existing search field as hex codes among the words and become pills by
  themselves (revised 2026-12-12 at the human's request: search stays pure typing, no chips menu
  or picker). Up to five colors. See `t5-design.md`.
- Scope is the same as text search: the folder the row was opened over and its subfolders
  (`docs/interaction.md`, Search). There is no scope switch.
- Results replace the grid in relevance order, as text search results do. Photos below the quality
  cutoff never show. Results are a snapshot. **Refresh results** runs the search again.
- Coverage: while palettes in the scope are still being read, the row says so ("Reading colors of
  1,200 photos"), exactly like the existing coverage notes, and a later refresh may find more.
- The interaction details (chip placement, how chips and text coexist in the row, keyboard access)
  are decided in the UI task and recorded in `docs/interaction.md` only with the human's approval.

## 3. Scope decision: every photo, not only searchable folders

Decided direction (2026-12-12): palettes exist for every photo, and color search does not require
AI Search to be set up.

AI Search asks for explicit folder consent because it downloads a large model, uses hours of CPU,
and keeps a lasting index of the folder's contents. A palette has none of those costs. It is closer
to *date taken*: a small fact about a file that Kova already caches for every photo it shows,
without asking. So palettes are **file metadata**:

| | AI Search | Color palettes |
|---|---|---|
| Consent | Per folder, explicit | None, like thumbnails and dates |
| Download | ~400 MB model | None |
| Stored in | Retrieval catalog, keyed by content | Metadata cache, keyed by path + size + modification time |
| Filled | Background indexer over searchable folders | Thumbnail generation, info panel, and the scope of a color search |
| Search scope | Searchable folders | The open folder and its subfolders |

Consequences:

- No new walk of the disk. Palettes are only computed for photos Kova shows or a search asks for.
- A moved file loses its cached palette like it loses its cached date, and gets it back cheaply.
  The watcher's move events can carry it over, as `thumbs.rs` does for thumbnails.
- The AI Search indexer already decodes every photo in searchable folders. It also writes the
  palette, so those folders are always ready for color search.
- Color search does not appear in the command palette's global Search tab in this version: that
  tab searches searchable folders, and a palette-wide scope would need its own rules.

## 4. Algorithm

### 4.1 Port, unchanged in shape

mnemee's extractor (`services/image-palette/src/palette-extraction.ts`, version 2):

1. Convert sampled pixels to OKLab.
2. Fit up to six clusters to an even sample of the whole image (X-means: a split is kept only if it
   improves the Bayesian information criterion, so a simple photo gets fewer colors).
3. Fit up to four more to the saturated pixels only (OKLab chroma ≥ 0.05), so small vivid accents
   survive.
4. Merge near-identical candidates (OKLab distance < 0.04).
5. Measure each color's **coverage** (share of pixels nearest to it) on an unbiased sample.
6. Score **salience** = 0.55·√coverage + 0.30·normalized chroma + 0.15 if an accent; keep colors with
   coverage ≥ 0.2 % or accents; at most ten, by salience.

It is deterministic (farthest-first initialisation, no randomness), so the same pixels always give
the same palette. It moves to Rust in a new `gallery-core/src/color/` module with no new
dependencies, with mnemee's tests ported alongside. A `PALETTE_VERSION` constant is stored with
each palette; changing any constant bumps it and old palettes are recomputed lazily.

### 4.2 Two readings of one palette

- **Display:** the top six by salience.
- **Search:** all entries (up to ten), each weighted by coverage and salience.

Separate algorithms for display and search would break the swatch-to-search round trip. If the
evaluation corpus (task T1) shows misses, for example a color absorbed into a neighbouring cluster,
the fix is a coarse color histogram stored *alongside* the palette as a second search signal, not a
replacement.

### 4.3 Swatch snapping (new)

A cluster's mean can be a color that appears nowhere in the photo, and averages of gradients and
textures look muddy. After clustering, each color is **snapped to the real sampled pixel nearest
its cluster's mean**, and coverage is then measured against the snapped colors. Display and search
both use the snapped value, so the round trip still holds.

T1 compared plain snapping with a variant that prefers higher chroma among pixels close to the mean.
**Decided at the T1 review (2026-12-12): nearest pixel.** It keeps each swatch faithful to the area
it stands for; the vivid variant stays in the code only for the evaluation report.

### 4.4 Input: the 512 px thumbnail

The palette is computed from the pixels of Kova's 512 px thumbnail bucket (`fill_shorter_side`,
Triangle filter). This makes every path produce the same palette:

- the thumbnail worker computes it from the resized image it is about to encode (no extra decode);
- a photo with a cached thumbnail costs one 512 px JPEG decode;
- a photo with neither runs the normal thumbnail pipeline, which also warms the thumbnail cache.

Deviation from mnemee: it sampled accents from a 512 px nearest-neighbour resize to keep tiny
details sharp, and coverage from a 192 px smooth resize. A smooth 512 px image softens accents
slightly. T1 checks whether that loses accents that matter. The thumbnail's JPEG encoding (quality
82) shifts colors far less than the merge distance.

### 4.5 Sample counts (measured 2026-12-12)

mnemee's TypeScript extractor on a synthetic 12 MP JPEG (gradient with noise, the hard case), 16 cores,
one thread:

| Coverage / accent samples | Extraction only | Palette |
|---|---|---|
| 18,000 / 24,000 (mnemee today) | 577 ms | 8 colors |
| 8,000 / 10,667 | 87 ms | same, hexes within 1–2 units |
| 4,000 / 5,333 | 36 ms | same, hexes within 1–2 units |
| 2,000 / 2,667 | 25 ms | same, hexes within 1–2 units |

The full mnemee pipeline (sharp decode and resize + extraction) took 628 ms on that image and 301 ms
on a flat block image. Most of the time is in clustering, which grows worse than linearly with the
sample count. Proposed: **4,000 coverage and 5,333 accent samples**, confirmed on the real corpus
in T1. One synthetic image is not evidence of quality; it only shows the cost curve.

### 4.6 Cost against AI Search

Estimated per photo in Rust (T1 measures it):

| Step | Color palette | AI Search (SigLIP 2 base) |
|---|---|---|
| Read and hash the whole file | No | Yes |
| Decode | Shared with the thumbnail, or a 512 px thumbnail decode (~2 ms) | Scaled decode |
| Work | Clustering: a few ms at 4,000 samples | Inference: ~110 ms (`t1-results.md`) |

So a palette should cost roughly a tenth of an AI Search embedding or less, and nearly nothing for
photos whose thumbnail is being made anyway. At mnemee's current sample counts it would *not* be
cheap: clustering alone would rival the model.

## 5. Search

Ported from mnemee's `apps/server/src/services/color-search/`:

1. De-duplicate near-identical query colors (distance ≤ 0.008).
2. For each photo in scope with a cached palette, find the minimum-cost **one-to-one** assignment of
   query colors to palette colors, so one palette color cannot satisfy two query colors. Reject
   the photo if any query color has no palette color within 0.12.
3. Score each match: Gaussian of distance (σ 0.075) × prominence (0.7 + 0.15·√coverage +
   0.15·salience). Relevance = 0.8·geometric mean + 0.2·worst match.
4. Keep results above max(0.24, 0.4 × best relevance), capped at 100 like text search.

Storage and speed: a palette is about 200 bytes. 300,000 photos × ~8 colors is ~2.4 million points;
a linear scan in Rust takes a few milliseconds, so no spatial index is needed. Reading 300,000
cached palettes from the metadata cache is the slower part. It matches what All photos already does
for dates taken and can stay in memory while a search is open.

Filling the scope: the scope is enumerated as All photos does. Photos without a cached palette are
queued at background priority behind the foreground gate, so browsing stays first. The search
answers with what is cached and reports coverage.

Rust owns all of it: scope validation, enumeration, extraction, caching and ranking. React sends
colors (hex) and a folder, and gets back ranked paths through the existing typed wrappers. No pixels
or palettes for photos outside the result travel over IPC.

Built in T4 (`t4-results.md`). Measured: a whole search over 190,000 photos takes about 300 ms with
warm directories, and reading the cached palettes, not ranking, is the larger part. The scope is
listed like All photos, so it stops at 200,000 photos and says so. Two small differences from
mnemee are recorded there (the 0.12 limit applies to the assignment itself; the assignment is
solved with the Hungarian algorithm).

## 6. Correctness gap: color management

Kova decodes pixels without applying the photo's ICC profile. Photos in Display P3 or Adobe RGB
(common from phones and some cameras) would be indexed with shifted hues, and their swatches would
drift from the photo's true colors. Whether WebKitGTK color-manages the viewer's image is not
verified; if it does, the swatches would also visibly differ from the photo beside them.

Fixing it means converting to sRGB before analysis, which needs a new dependency (`qcms`, pure Rust,
or `lcms2`, a C library). That is a dependency decision for the human. Proposed: ship without it,
measure how many photos in the corpus carry a non-sRGB profile, then decide. Thumbnails share the
same gap today.

## 7. Future: text and color together (not planned for now)

Recorded so the design leaves room for it. Nothing in sections 2–5 depends on it.

- The search row holds text and color chips at the same time: "beach" with a blue chip.
- Ranking: the text search's results (names and photos close in meaning, already filtered by the
  model's floor) are re-ordered by color relevance, and photos with no acceptable color match are
  dropped. Text decides *what*, color decides *which*.
- Scope is then the intersection: photos in searchable folders (needed for meaning) that have a
  palette.
- Combining scores rather than filtering (a weighted sum of meaning and color relevance) is an
  option, but needs calibration of two unrelated score scales. Filter-then-re-rank needs none.
- SigLIP alone already understands "red car" loosely. Color chips are for precise colors: a brand
  color, a swatch taken from another photo.

## 8. Tasks

Built as two parts, each finished and reviewed on its own (decided 2026-12-12). Part 2 starts once
Part 1 is done.

### Part 1: palettes

Done when the info panel shows palettes and the human has checked them in the native Linux window.

| Task | What | Gate | State |
|---|---|---|---|
| T1 | Rust port of extraction with snapping and the reduced sample counts; ported tests; a benchmark and an evaluation corpus of generated fixtures plus photos the human chooses; report palettes side by side with mnemee's | **Yes:** the human reviews palettes and timings before T2 | Done, reviewed (`t1-results.md`) |
| T2 | Palette in the metadata cache; filled in for every photo whose thumbnail is served and every photo AI Search embeds; move carry-over; Tauri command for one photo's palette | No | Done (`t2-results.md`) |
| T3 | Info panel swatches (circles), copy hex; video palettes from the thumbnail frame (removed 2026-12-23) | Interaction approval (given 2026-12-12) | Built (`t3-results.md`); native-window check pending |

### Part 2: color search

| Task | What | Gate | State |
|---|---|---|---|
| T4 | Color search in Rust: scope enumeration, background filling with coverage, ranking; typed command | No | Built (`t4-results.md`) |
| T5 | Typed colors as pills in the search field, words and colors together | Interaction approval | Approved 2026-12-12 and built (`t5-results.md`); waits for the native-window check |
| T5b | Color names as ranges (`#blue`), × on pills, colors in the command palette | Asked for by the human on 2026-12-13 | Built (`t5-results.md`, follow-ups); waits for the native-window check |
| T6 | Matching by share of the photo, small hex area, broad names, words order and colors filter; keyboard rules for search (`t6-design.md`) | Approved 2026-12-20 | T6a (matching) built (`t6-results.md`); gate passed 2026-12-20: numbers settled, names cut to nine. T6b (keyboard rules) built; waits for the native check |

Platform: nothing here is platform-specific. The thumbnail and decode paths it builds on already run
on all three targets.

## 9. Open questions

1. Swatch width by coverage, or equal widths? Decided 2026-12-12: circles of one size.
2. Should color search ignore near-black, near-white and gray palette entries unless the query color
   is itself neutral? mnemee does not, and most photos contain neutrals.
3. Accept the color management gap for the first version (section 6)?
