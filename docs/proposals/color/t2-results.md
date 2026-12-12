# Color palettes — T2 results

T2 (2026-12-12): palettes are cached in the metadata cache, filled in for every photo whose
thumbnail Kova serves and for every photo the AI Search indexer embeds, carried over when a photo moves, and served for one photo by a Tauri command. No
interface yet: the info panel is T3, which needs interaction approval.

## What was built

- **Storage** (`meta.rs`): a `palettes` table in the metadata cache (`metadata.sqlite3`), separate
  from `image_meta` because a palette is computed later, from the thumbnail. Key: path, size,
  modification time, and `PALETTE_VERSION`; a row from another version is a miss. A palette is
  12 bytes per color (sRGB, accent flag, coverage, salience), at most 120 bytes. OKLab is derived
  from the color when read. An empty palette (a fully transparent image) is stored as an answer.
  Methods: `palette`, `put_palette`, `carry_over_palette`; `clear` empties both tables, and a
  schema reset drops both.
- **One source of pixels** (`color/store.rs`): every palette is computed from the encoded 512 px
  thumbnail, decoded again. T1 found that the encoded thumbnail shifts a palette by up to 0.067
  from the pixels before encoding, so using the encoded bytes everywhere makes every path give the
  same palette. A test checks that a fresh render, the memory cache, the disk cache and the
  background path all agree exactly.
- **Every served thumbnail** (`thumbs/palettes.rs`): `ThumbnailService::store_palettes_in(cache)`.
  Each photo thumbnail request, at either size and from any source (memory, Kova's disk cache,
  the freedesktop cache, a fresh render), notes the photo; thumbnails Kova made before T2 count
  too. One background thread, at search-indexing priority, works through the notes, newest first,
  and only while no thumbnail is waiting. It checks the metadata cache and skips photos that have
  a palette. Otherwise it decodes the cached 512 px thumbnail if there is one, or renders one in
  memory without writing it to disk. Thumbnail workers do no palette work, so tiles are never
  slowed. Videos are skipped. At most 4,096 notes wait (the oldest are dropped and noted again
  when shown again); 65,536 recent photo versions are remembered so scrolling back and forth
  does not note them twice. Revised the same day at the human's request: the first version only
  computed palettes for freshly rendered 512 px thumbnails, which left every photo with an older
  thumbnail, and every 256 px grid, without one.
- **Info panel path** (`color::photo_palette`, renamed `media_palette` in T3 when videos were added): cache, else the 512 px thumbnail from the
  thumbnail service (memory, disk, or rendered; the viewer loads it anyway), then stored. Refuses
  relative paths, missing files and videos. A cache that fails to read or write never fails the
  request.
- **Background path** (`color::ensure_palette`): renders the 512 px thumbnail in memory exactly
  as a worker would, without writing the thumbnail cache, so indexing many photos does not fill
  the disk with large thumbnails.
- **Indexer**: `ServiceConfig::palettes` and a `PassHost::photo_embedded` hook. After the pass
  stores a photo's embedding, it makes sure the photo has a palette. Best effort: a palette
  failure never fails the pass.
- **Changed files**: a palette is stored only if the file still has the size and date it had
  before the palette was computed, so a photo replaced mid-computation never gets the old
  pixels' palette under its new key.
- **Moves**: `ThumbnailService::carry_over` also copies the palette row when the moved file keeps
  its size and date, on both existing call sites (move, undo of a move). The old row stays, so
  undo finds it.
- **Command** (`src-tauri`): `photo_palette(path)` (`media_palette` since T3) returns the whole palette, most salient first
  (`hex`, `coverage`, `salience`, `accent`); the panel will show the first six. It counts as
  foreground work, so indexing waits. The app wires the metadata cache into the thumbnail service
  and the search worker at startup. No typed frontend wrapper yet: T3 adds it with its first user.

## Cost (measured 2026-12-12)

Same corpus as T1 (13 stock photos, 4 generated 12 MP images), release build, best of seven, one
thread. Load average about 5 on 16 cores. An earlier run under heavy load (another session's
frontend tests) was 2–4× slower and was discarded.

| Step | Per photo | When it is paid |
|---|---|---|
| Extraction only (T1) | 3.7–9.0 ms | — |
| Decode the 512 px thumbnail + extract | 4.1–11.1 ms | Background filler, for a shown photo whose 512 px thumbnail is cached; info panel on a cache miss |
| Render the 512 px thumbnail in memory + decode + extract | 22–101 ms, typically ~35 ms | Background filler, for a shown photo with only a 256 px thumbnail; indexer, once per newly embedded photo without a palette |
| Check the cache for a stored palette | one SQLite read | Background filler, the first time a photo version is shown in a session |

- **Browsing:** one core, at low priority, only when no thumbnail is waiting. A folder of 1,000
  photos seen for the first time at 256 px costs about 35 seconds of that core; at 512 px, about
  8 seconds. Once a photo has a palette, showing it again costs one cache read per session.
- **Indexer:** the palette needs the 512 px pixels, a second decode of the original, which costs
  more than the clustering. Next to ~110 ms of inference, a first pass over new photos takes
  roughly a quarter to a third longer. Photos embedded before T2 get no palette from the indexer;
  T4's background filling covers them.

## Not covered

- Not run in the native window: nothing in the interface uses the command yet. T3 is where it
  becomes visible.
- Rows for trashed or deleted files stay in the cache, like `image_meta` rows. The cache is
  disposable and rows are small.
- Renames do not carry palettes over; neither do they carry thumbnails over today. The palette is
  computed again on demand.
- Color management (proposal section 6) is unchanged.

## For the human

1. **Indexer cost:** keep palettes in the indexer (about +30 % on a first pass), or leave them to
   on-demand and T4 filling? Kept for now, as the proposal planned.
2. **Next:** T3 (info panel swatches, copy hex) changes the interface and needs interaction
   approval: placement in the panel, swatch widths (open question 1), and what clicking a swatch
   does.

## Checks

- `cargo fmt --check`, `cargo clippy --all-targets --workspace -D warnings`: pass.
- `cargo test --workspace`: pass (gallery-core 365 passed, 4 ignored; all crates pass). New:
  9 palette-store tests, 1 palette-filler test, 2 metadata-cache tests, 1 indexer test.
- `bun run typecheck`, `bun run lint`, `bun run build`, `bun run test` (587 passed): pass. The
  frontend is unchanged.
