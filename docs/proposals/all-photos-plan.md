# All photos: implementation plan for subagents

Product spec: [`all-photos.md`](all-photos.md). Read it first. This file splits the work into
tasks that one agent each can finish, fixes the contract between them, and says which tasks can
run at the same time.

**Gate:** do not start any task until the human approves the proposal (AGENTS.md: no scope
change without approval). T0 applies the approved doc changes.

## How to run this with subagents

- **One task per agent.** Give it the brief template at the end, filled in with the task.
- **Model.** Sonnet at medium effort is enough for the tasks marked *standard*. Tasks marked
  *hard* involve concurrency, protocol lifetimes or keyboard geometry: use Sonnet at high effort
  (or Opus), and review their diff before starting anything that depends on them.
- **Files are owned.** Each task lists the files it may change. Two agents running at the same
  time never share a file. If an agent finds it must touch a file outside its list, it stops and
  reports instead.
- **This folder is not a git repository.** Before starting, run `git init`, check `.gitignore`
  covers `target/`, `node_modules/` and `dist/`, and commit. Commit after each task is reviewed, so
  every task's diff can be read and reverted.
- **Agents run only targeted checks:** `cargo test -p gallery-core <module>` and `cargo fmt
  --check` for Rust, and `bun run typecheck`, `bunx eslint <files>` and `bunx vitest run <paths>`
  for the UI, once each at the end. No release builds, `bun run build`, workspace-wide clippy or
  benchmarks. The orchestrator commits each wave unverified and runs the full required checks
  from AGENTS.md once, after the last wave.
- **Contract changes go through you, not the agent.** If an agent believes the contract below is
  wrong, it says so in its report and does not change it.

## Order and parallelism

```text
Wave 1 (parallel):  T1 tree scan core   T2 metadata at scale   T4 tree store (UI)   T5 UI big-list fixes   T10 stale thumbnails
Wave 2 (parallel):  T3 Tauri tree session (needs T1)            T6 All photos view (needs T4, T5)
Wave 3:             T7 folder sections (needs T6)   in parallel with   T8 live updates (needs T3)
                    T9 date taken (needs T2, T3, T6; after T7 and T8, which touch the same files)
Wave 4:             T11 measure and document (needs everything)
```

T6 can be built and tested against a mocked `openTree` before T3 lands; the real app needs both.

## Shared contract

Every task that touches the tree uses exactly these names and shapes.

### Rust core: `crates/gallery-core/src/tree.rs` (T1 creates it)

```rust
pub struct TreeOptions {
    pub max_images: usize, // default 200_000
    pub max_dirs: usize,   // default 50_000
    pub threads: usize,    // default: available_parallelism clamped to 2..=8
}

pub struct TreeSort {
    pub sort: SortOptions,
    pub group_by_folder: bool,
}

pub struct TreeImage {
    pub dir: u32,                   // index into TreeListing::dirs; stable for the listing's life
    pub name: String,               // UTF-8 file name
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: ImageKind,
    pub date_taken_ms: Option<i64>, // filled from the metadata cache when known (T9)
}

pub struct TreeListing {
    pub root: PathBuf,       // canonical
    pub dirs: Vec<String>,   // relative to root, '/'-separated, "" is the root; append-only
    pub images: Vec<TreeImage>, // in display order once sort_tree has run
    pub truncated: bool,
    pub skipped_dirs: u32,   // unreadable, or with a non-UTF-8 name
}

pub struct TreeProgress { pub dirs: usize, pub images: usize }

/// Walk `root` with `options.threads` threads. Order of `images` is unspecified.
/// Returns Err(CoreError::Cancelled) when `cancel` is set. Calls `progress` at most every 100 ms.
pub fn scan_tree(
    root: &Path,
    options: &TreeOptions,
    cancel: &AtomicBool,
    progress: &(dyn Fn(TreeProgress) + Sync),
) -> CoreResult<TreeListing>;

/// Deterministic order. Grouped: by the natural A–Z order of the dir's relative path, then by
/// the sort key. Not grouped: by the sort key. Ties: natural order of the full relative path.
/// Date taken uses date_taken_ms, else modified_at_ms. Never renumbers `dir` ids.
pub fn sort_tree(listing: &mut TreeListing, sort: TreeSort);

pub fn tree_image_path(listing: &TreeListing, image: &TreeImage) -> PathBuf;
```

Skip rules, same as `scan_folder` plus three: hidden entries, symlinks, non-regular files,
unsupported extensions, **folders containing a `.nomedia` file, and folders named
`node_modules` or `__pycache__`**. Entries with non-UTF-8 names are skipped and counted. Use only
`std` threads: no new crate.

### Tauri commands (T3)

| Command | Arguments | Returns | Behaviour |
| --- | --- | --- | --- |
| `open_tree` | `path`, `sort: SortOptionsDto`, `groupByFolder: bool`, `onEvent: Channel<TreeMessageDto>` | `{ root: string, session: number }` | Validates and canonicalizes `path`, cancels any previous tree session and the Folders watcher, starts the scan on a background thread, returns at once |
| `set_tree_sort` | `session`, `sort`, `groupByFolder` | `()` | Re-sorts the session's listing off the main thread and sends `reorder` |
| `close_tree` | `session` | `()` | Cancels the scan, stops the watcher, drops the listing. Unknown session: no-op |
| `load_metadata` (existing) | adds optional `quiet: bool` | unchanged | With `quiet`, emits no `metadata-progress` (used for on-screen tiles) |

`list_folder` closes any open tree session. Only one tree session exists at a time.

### Channel messages (T3 sends, T4 applies)

Serde: `#[serde(tag = "type", rename_all = "camelCase")]`.

```ts
/** [dir id, file name, size in bytes, modified ms, kind] */
export type TreeRow = [number, string, number, number, ImageKind];

export type TreeMessage =
  | { type: "progress"; session: number; dirs: number; images: number }
  // Starts (or restarts) a listing. Clears the dir table and rows.
  | { type: "begin"; session: number; generation: number; root: string; total: number }
  // `dirs` are appended to the dir table; rows are appended in display order.
  | { type: "chunk"; session: number; generation: number; dirs: string[]; rows: TreeRow[] }
  | { type: "done"; session: number; generation: number; truncated: boolean; skippedDirs: number }
  // order[i] = current index of the row that moves to position i. Same length as the listing.
  | { type: "reorder"; session: number; generation: number; order: number[] }
  // Live update. Apply `removed` (absolute paths) first, then each insert after `after`
  // (absolute path, or null for the start), in array order. A changed file is removed and
  // re-inserted.
  | {
      type: "changed";
      session: number;
      generation: number;
      dirs: string[];
      removed: string[];
      inserted: { after: string | null; rows: TreeRow[] }[];
    }
  | { type: "liveOff"; session: number; reason: "tooManyFolders" | "watchLimit" | "error" }
  | { type: "error"; session: number; error: ApiError };
```

Rules: chunks hold at most 5,000 rows. The absolute path of a row is
`root + (dir === "" ? "" : "/" + dir) + "/" + name`. Messages whose `session` is not the current
one, or whose `generation` is older than the current one, are ignored. A delta with more than
5,000 removed plus inserted rows is sent as a fresh `begin` with the next generation instead.

## Tasks

### T0. Apply the approved doc changes — standard, ~30 min

Owns: `Folio_Implementation_Blueprint_v2.md`, `docs/decisions.md`, `AGENTS.md` (milestone note
only). Do exactly section 5 of the proposal, nothing more. `docs/interaction.md` is changed by
T6 and T7 along with their tests.

### T1. Tree scan core — standard

Owns: `crates/gallery-core/src/tree.rs` (new), one `pub mod tree;` plus one `pub use` line in
`crates/gallery-core/src/lib.rs`, `crates/gallery-core/examples/tree_bench.rs` (new).

1. Implement the contract above. Worker threads share a stack of directories under a
   `Mutex` + `Condvar`, each worker reading one directory at a time. A scratch version that
   walked 300,000 files in 83 ms used this design. Stop on `max_images` / `max_dirs`
   (`truncated = true`).
2. Check `cancel` between directories.
3. Reuse the extension check from `scan.rs` (`ImageKind::from_extension`); move a helper into
   `scan.rs` only if it is private there.
4. `sort_tree`: compute a rank per dir from the natural order of its relative path (`natord`,
   as `scan::natural_name_order`) and sort by `(rank, key, path)` or `(key, path)`.
5. `examples/tree_bench.rs`: `make <empty-dir> <dirs> <photos-per-dir>` creates a nested tree of
   empty `.jpg` files (refuse a non-empty dir); `walk <dir>` prints scan and sort times for 1, 4
   and 8 threads.

Tests (temp dirs only): nested depth 5; hidden, symlinked, `.nomedia`, `node_modules` folders
skipped; non-image files ignored; caps set `truncated`; cancel returns `Cancelled`; grouped and
ungrouped order for every sort key; ties are deterministic; `tree_image_path` round-trips; a
symlink loop does not hang.

Done when: tests pass, and `cargo run --release -p gallery-core --example tree_bench` numbers
are in the report.

### T2. Metadata at scale — standard

Owns: `crates/gallery-core/src/meta.rs` only. Do not edit `lib.rs` (T1 owns it in this wave);
`meta` is already a public module, so callers use `gallery_core::meta::…`.

1. `MetadataCache::cached_under(&self, root: &Path) -> CoreResult<HashMap<PathBuf, CachedMeta>>`
   where `CachedMeta { size, modified_at_ms, date_taken_ms, width, height, orientation }`. Use a
   single range query on the primary key (`path >= 'root/' AND path < 'root0'`), not one query
   per file.
2. `load_metadata_parallel(paths, cache, threads, cancel, progress) -> Vec<ImageMeta>`: the same
   results as `load_metadata_with_progress`, on `threads` worker threads, cancellable, with
   `progress(completed, total)` at most every 100 ms. Keep the existing function and its callers
   unchanged.

Tests: the range query returns only entries under the root (not `root-other/`); stale entries
(size or mtime changed) are still returned, and the caller checks them; parallel results equal
sequential results; cancel stops early. Report `cached_under` time for 100,000 rows.

### T3. Tauri tree session — hard

Needs T1. Owns: `src-tauri/src/tree_session.rs` (new), `src-tauri/src/commands.rs`,
`src-tauri/src/dto.rs`, `src-tauri/src/state.rs`, `src-tauri/src/lib.rs`, capabilities if a
permission is truly needed.

1. `TreeSession { id, root, listing: Arc<Mutex<TreeListing>>, cancel: Arc<AtomicBool>,
   channel: Channel<TreeMessageDto>, generation }` held in `AppState` as
   `Mutex<Option<TreeSession>>`. Keep the session logic in `tree_session.rs`; `commands.rs` only
   adapts.
2. `open_tree`: canonicalize; close the old session (set its cancel flag) and the Folders
   watcher; spawn a thread that runs `scan_tree` (sending `progress`), then `sort_tree`, then
   `begin`, chunks and `done`. Encode rows as the tuple shape. Errors become an `error` message.
3. `set_tree_sort`, `close_tree`, the `list_folder` change, and `quiet` on `load_metadata`.
4. Check that a `Channel` kept in state can still send after the command returned (it should,
   in Tauri 2). If it cannot, stop and report.

Tests: Rust unit tests for the DTO encoding (tuple order, camelCase tags) and for session
replacement (old cancel flag set). Run `bun run tauri:dev` on a generated tree from T1's example
and report what you saw, or say it could not be run.

### T4. Tree store (frontend data layer) — standard

Owns: `src/types/gallery.ts` (additions only), `src/lib/bindings.ts` (additions only),
`src/features/tree/tree-store.ts` (new), `src/features/tree/tree-store.test.ts` (new),
`src/hooks/use-tree-listing.ts` (new).

1. Types from the contract. `openTree(path, sort, groupByFolder, onMessage)` creates a
   `Channel<TreeMessage>` from `@tauri-apps/api/core`; plus `setTreeSort`, `closeTree`, and an
   optional `quiet` argument on the existing `loadMetadata` (default unchanged).
2. `applyTreeMessage(state, message): TreeState` as a pure function. State: `session`,
   `generation`, `root`, `dirs: string[]`, `entries: TreeEntry[]` where
   `TreeEntry = FileEntry & { folder: string }`, `status: "scanning" | "ready" | "error"`,
   `progress`, `truncated`, `skippedDirs`, `live: boolean`, `error`. Keep a
   `Map<path, index>` only where a message needs it (`changed`); all work is O(n) or better.
3. `useTreeListing(path, sort, groupByFolder, enabled)`: opens a session when enabled, closes it
   on path change or unmount, calls `setTreeSort` when only the sort changes, and exposes state
   through `useSyncExternalStore`. Batch React updates so a burst of chunks renders once per
   animation frame. Keep the last finished listing per root in memory (up to 3 roots) and show it
   at once on Back while the new scan runs.

Tests (Vitest, fake channel): begin, chunks, done; stale session and generation ignored;
reorder; changed with removals, inserts at start, middle and end, new dirs; a second `begin`
resets; 200,000 rows apply in under 300 ms in the test environment.

### T5. Big-list fixes in today's grid — standard

Independent of the tree. Owns: `src/features/grid/GalleryView.tsx`, `src/app/AppShell.tsx`,
`src/hooks/use-app-shortcuts.ts`, `src/stores/ui-store.ts` (selection helpers only), their tests.

1. One memoized `Map<path, index>` per `items`; use it instead of `items.map(itemPath)` plus
   `indexOf` and `findIndex` in click, keyboard and focus handling.
2. Replace `selectedPaths.includes` inside loops (Delete, R) with a `Set`.
3. In `AppShell`, drop the joined `signature` string; prune selection when `items` changes.
4. Behaviour must not change. All existing tests pass unchanged.

Add one test: with 100,000 image items, Ctrl+A then Delete calls `trashImages` once with every
path and the handler takes under 50 ms.

### T6. The All photos view — standard (largest UI task)

Needs T4 and T5. Owns: `src/stores/ui-store.ts`, `src/app/AppShell.tsx`, `src/app/TitleBar.tsx`,
`src/app/Activity.tsx`, `src/hooks/use-app-shortcuts.ts`, `src/hooks/use-visible-metadata.ts`
(new), `src/features/grid/items.ts`, `src/features/grid/GalleryView.tsx`,
`src/features/grid/ImageTile.tsx`, `src/features/viewer/InfoPanel.tsx`, `docs/interaction.md`,
`src/App.test.tsx`.

1. Store: `viewMode: "folders" | "allPhotos"` (default `"folders"`), `treeSortKey`,
   `treeSortDirection` (default name, ascending), `groupByFolder` (default true). Persist them;
   bump the persisted version to 3 with a migration that keeps existing settings.
2. Title bar: a segmented Folders | All photos control left of the sort button (icons, `Tip`
   tooltips, accessible names). The sort menu shows the tree sort and a "Group by folder"
   checkbox in All photos. Ctrl+1 / Ctrl+2 switch views (not while the viewer is open).
3. `AppShell`: in All photos, items come from `useTreeListing`; image items carry `folder`; no
   folder items; no frontend sorting (Rust's order is final). The Folders path is unchanged.
4. Metadata in All photos: `useVisibleMetadata(paths)` fetches only on-screen paths, in batches,
   with `quiet: true`, and keeps a bounded cache (about 5,000 entries). `GalleryView` reports its
   visible paths through a new `onVisiblePathsChange` prop. Never call `useMetadata` with the
   whole tree.
5. States: "Finding photos… N" in `Activity` while scanning; the empty state text from the
   proposal; the truncated notice; "Live updates are off for this folder" when `live` is false.
6. Tiles: when not grouped, the hover caption is `folder · name` (last folder segment). The info
   panel shows a Folder row with the relative path, which opens that folder.
7. Update `docs/interaction.md` (toggle, shortcuts, info panel row) in the same change.

Tests: toggle and shortcuts switch views and persist; no folder tiles in All photos; the empty
state; the viewer steps across folders; the Folder row navigates; Folders view tests unchanged.

### T7. Folder sections — hard

Needs T6. Owns: `src/features/grid/rows.ts` (new), `src/features/grid/rows.test.ts` (new),
`src/features/grid/SectionHeader.tsx` (new), `src/features/grid/GalleryView.tsx`,
`src/features/grid/GalleryView.test.tsx`, `docs/interaction.md`.

1. `buildRows(items, columns, grouped)` returns rows of `{ kind: "header", folder, count,
   firstIndex }` or `{ kind: "tiles", start, end }`. Each section starts a new tile row. Also
   `rowOfIndex` (an `Int32Array`) and `moveVertical(rows, rowOfIndex, index, delta)`: Down from
   column c goes to column min(c, last) of the next tile row, skipping headers; Up likewise; at
   the ends, stay put.
2. The virtualizer counts rows, with `estimateSize` per row (header 32 px; tiles: the stride).
   Re-measure when columns or tile size change, as today.
3. The header: relative path as `2024 › Japan › Kyoto` (the root's own photos: the folder name),
   a photo count, and a click that opens that folder. Headers are not focusable grid items and
   are never selected; give them a heading role for screen readers.
4. Left/Right, Home/End, Shift ranges and Ctrl+A keep using the flat item order.
5. Update `docs/interaction.md` (header rules, arrow keys skip headers).

Tests: row building for uneven sections and 1 to 12 columns; vertical moves at section edges;
virtual rows stay contiguous with mixed heights across resizes (extend `expectContiguous`).

### T8. Live updates for the tree — hard

Needs T3. Owns: `crates/gallery-core/src/watcher.rs`, `crates/gallery-core/src/tree.rs` (adds
`apply_changes`), `src-tauri/src/tree_session.rs`.

1. `TreeWatcher::new(root, on_change: Fn(Vec<PathBuf>))` (reached as
   `gallery_core::watcher::TreeWatcher`; do not edit `lib.rs`) with `RecursiveMode::Recursive`, debounced
   250 ms, passing the changed paths. The session does not create it when the listing has more
   than 10,000 dirs (send `liveOff: tooManyFolders`); a watch-limit error sends
   `liveOff: watchLimit`.
2. `apply_changes(listing, sort, changed_paths, options) -> TreeDelta`: re-read only the parent
   directories of changed paths (non-recursively), scan new directories recursively, drop
   everything under removed directories, re-sort, and return removed paths and anchored inserts
   by comparing the old and new order. Apply the skip rules.
3. The session sends `changed`, or a fresh `begin` past 5,000 changes.

Tests (temp dirs): add, remove and modify a photo deep in the tree; create and delete a whole
subfolder; a new `.nomedia` hides its folder; the delta applied to the old order (write a Rust
helper for the tests) equals the new order.

### T9. Date taken in All photos — hard

Needs T2, T3, T6; run after T7 and T8. Owns: `src-tauri/src/tree_session.rs`,
`src/features/grid/GalleryView.tsx` (scroll anchoring only), `src/features/tree/tree-store.ts`
(only if anchoring needs a field).

1. After the scan, fill `date_taken_ms` from `cached_under(root)` where size and mtime match.
2. If the sort is Date taken and dates are missing: send the listing in the provisional order,
   then read the missing ones with `load_metadata_parallel` on 2 threads (thumbnails come first),
   emitting the existing `metadata-progress` event, then re-sort and send one `reorder`. The same
   happens when the user switches to Date taken later. Cancel it with the session.
3. Frontend: when a `reorder` arrives, keep the focused photo, else the first visible photo, at
   the same place on screen.

Tests: a session with cached and uncached files ends in the exact date order; a reorder keeps
the anchor (component test).

### T10. Drop stale thumbnail work — standard

Independent. Owns: `crates/gallery-core/src/thumbs.rs`, `src-tauri/src/protocols.rs`.

1. Record when each job was queued. In `set_visible`, when more than 64 jobs are queued, finish
   every queued job that is not visible and has waited over 1 s with `Err(Cancelled)` and remove
   it. Never touch a job a worker has started.
2. `thumb://` maps `Cancelled` to `503` with `Cache-Control: no-store`.

Tests: cancelled jobs return `Cancelled` to their waiters; visible and young jobs survive; a
cancelled thumbnail is generated normally when requested again.

### T11. Measure and document — standard

Needs everything. Owns: `scripts/make-stress-folder.ts`, `docs/perf.md`, `docs/progress.md`.

1. Add `--nested <depth> <breadth>` to the stress script (real PNGs in nested folders; refuse a
   non-empty target).
2. Release build, native window: time to first tiles and to `done` for 20,000 and 200,000
   photos; memory (RSS of the app and webview); scrolling feel; F5. Measure the cold-cache case
   too if the human can drop caches (`sync; echo 3 | sudo tee /proc/sys/vm/drop_caches`); never
   run sudo yourself.
3. Record numbers and anything not verified.

## Brief template

```text
You are implementing task <Tn> of Folio's All photos feature.

Read first: AGENTS.md, docs/proposals/all-photos.md, docs/proposals/all-photos-plan.md
(the "Shared contract" section and task <Tn>), and the files your task owns.

Your task: <paste the task section>

Rules:
- Change only the files your task owns. If you need another file, stop and report why.
- Follow the shared contract exactly. Do not rename or reshape anything in it.
- Use Bun for JS (never npm/npx), Cargo for Rust; no new dependencies.
- Tests use temporary fixtures only, never a real photo folder.
- Run every required check from AGENTS.md and paste the real result lines.

Report: files changed, what you built, the check results, measurements if your task asks for
them, and anything you could not do or verify.
```

## After all tasks: human check in the native window

- Open Pictures, switch to All photos, and back. Ctrl+1 / Ctrl+2.
- Open your home folder in All photos: time to first tiles, and whether the skip list keeps
  junk out.
- Scroll fast to the bottom of a large tree and back: thumbnails catch up, no blank tiles stay.
- Delete, rotate and edit a photo from a deep folder; undo each.
- Add a photo to a nested folder from GNOME Files; it appears within about a second.
- Switch to Date taken in a large folder: the activity count, then one reorder that keeps your
  place.
