# Video: implementation plan for subagents

Product spec: [`video.md`](video.md). Read it first. This file splits the work into tasks that
one agent each can finish, fixes the contract between them, and says which tasks can run at the
same time.

**Approved by the human on 2026-12-03.** T0 (the doc changes) is done. The gate after wave 2 still
applies: nothing in wave 3 starts until the human has watched videos play and seek in the native
window on Linux.

## How to run this with subagents

- **One task per agent.** Give it the brief template at the end, filled in with the task.
- **Model.** Sonnet at medium effort is enough for the tasks marked *standard*. Tasks marked
  *hard* involve FFI, threads, protocol details or pointer timing: use Sonnet at high effort (or
  Opus), and review their diff before starting anything that depends on them.
- **Files are owned.** Each task lists the files it may change. Two agents running at the same
  time never share a file. If an agent finds it must touch a file outside its list, it stops and
  reports instead.
- **Commit after each wave** is reviewed, so every task's diff can be read and reverted.
- **Agents run only targeted checks:** `cargo test -p <crate> <module>` and `cargo fmt --check`
  for Rust, and `bun run typecheck`, `bunx eslint <files>` and `bunx vitest run <paths>` for the
  UI, once each at the end. No release builds, `bun run build`, workspace-wide clippy or
  benchmarks unless the task asks for a measurement. The orchestrator runs the full required
  checks from AGENTS.md once, after the last wave.
- **Contract changes go through the orchestrator, not the agent.** If an agent believes the
  contract below is wrong, it says so in its report and does not change it.
- **Test media.** Never a real video. Header-reader tests build their inputs in code. Frame and
  playback tests use the synthetic clips from `scripts/make-video-fixtures.sh` (T4).

## Order and parallelism

```text
Wave 1:             T1 media kinds and shared contract (alone: it renames a type used everywhere)
Wave 2 (parallel):  T2 Range in media://   T3 header readers + metadata   T4 Linux frame backend   T5 viewer playback
GATE:               the human plays and seeks H.264 MP4, HEVC MOV and VP9 WebM on Linux (see below)
Wave 3 (parallel):  T6 video thumbnails (needs T4)   T7 grid tiles + settings (needs T3)
                    T9 Windows backend (needs T4)    T10 macOS backend (needs T4)
Wave 4:             T8 hover to play (needs T2, T5, T7)
Wave 5:             T11 measure, document, platform checklist (needs everything)
```

T5 builds against T2's protocol and T3's metadata through the contract; the gate needs all of
wave 2 in place. T9 and T10 can also run later, alongside wave 4; they block only the Windows and
macOS releases, not Linux.

## Shared contract

### Media kinds (T1)

`ImageKind` is renamed `MediaKind` everywhere, Rust and TypeScript.

```rust
// crates/gallery-core/src/model.rs
pub enum MediaKind { Jpeg, Png, WebP, Gif, Bmp, Tiff, Mp4, Mov, WebM, Mkv }

impl MediaKind {
    /// "mp4" | "m4v" -> Mp4, "mov" -> Mov, "webm" -> WebM, "mkv" -> Mkv; images as before.
    pub fn from_extension(extension: &str) -> Option<Self>;
    /// video/mp4, video/quicktime, video/webm, video/x-matroska; images as before.
    pub fn mime_type(self) -> &'static str;
    pub fn is_video(self) -> bool;
}

pub struct ImageMeta {
    pub path: PathBuf,
    pub width: u32,              // display size: after EXIF orientation, or after video rotation
    pub height: u32,
    pub orientation: u8,         // 1 for video
    pub date_taken_ms: Option<i64>, // for video: the recording date
    pub duration_ms: Option<u64>,   // video only
    pub codec: Option<String>,      // video only: "h264", "hevc", "vp8", "vp9", "av1", or the raw tag
}
```

Where videos are accepted: scan, tree, watcher, launch (CLI and drop), trash and restore,
`media://`, `thumb://`. Where they are refused with `CoreError::UnsupportedFormat`: edit, encode,
save, quick rotate, fast decode. `FileEntry.kind` serializes to the lowercase name: `"mp4"`,
`"mov"`, `"webm"`, `"mkv"`, plus the image kinds.

```ts
// src/types/gallery.ts
export type ImageKind = "jpeg" | "png" | "webp" | "gif" | "bmp" | "tiff";
export type VideoKind = "mp4" | "mov" | "webm" | "mkv";
export type MediaKind = ImageKind | VideoKind;
export function isVideoKind(kind: MediaKind): kind is VideoKind;
// ImageMeta gains: durationMs?: number; codec?: string;

// src/lib/format.ts
/** 42_000 -> "0:42", 3_790_000 -> "1:03:10". Negative or NaN -> "0:00". */
export function formatDuration(ms: number): string;
```

### UI store (T1 adds the fields; later tasks use them)

```ts
// src/stores/ui-store.ts
showVideos: boolean;          // persisted, default true
playVideosOnHover: boolean;   // persisted, default true
videoVolume: number;          // persisted, 0..1, default 1
videoMuted: boolean;          // persisted, default false (the viewer's mute; previews are always muted)
/** Transient: set by a hover preview when its tile is clicked, read and cleared by the viewer. */
videoResume: { path: string; timeMs: number } | null;
```

Bump the persisted version with a migration that keeps existing settings.

### Video metadata (T3)

```rust
// crates/gallery-core/src/video/mod.rs (T1 creates the module with this type; T3 fills it in)
pub struct VideoInfo {
    pub duration_ms: Option<u64>,
    pub width: u32,           // displayed size, rotation applied
    pub height: u32,
    pub rotation: u16,        // 0, 90, 180 or 270, clockwise, as stored in the file
    pub created_ms: Option<i64>, // None for 0 or anything before 1990-01-01
    pub codec: Option<String>,
}

/// Reads headers only: never decodes, reads at most a few hundred KB. Dispatches on `kind`.
pub fn read_video_info(path: &Path, kind: MediaKind) -> CoreResult<VideoInfo>;
```

`meta::read_meta` calls it for video kinds and fills `ImageMeta` from it. The metadata cache
gains `duration_ms` and `codec` columns. The cache is disposable: bump its schema version and
recreate the table rather than migrating rows.

### Frame backends (T4 creates the crate; T9 and T10 add backends)

New workspace crate `crates/video-frames`. It depends on nothing in Folio and never on Tauri.
`gallery-core` depends on it.

```rust
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>, // upright (rotation applied), tightly packed, width * height * 4
}

pub struct FrameRequest {
    pub at_ms: u64,       // seek target; the backend returns the nearest keyframe at or before it
    pub max_edge: u32,    // longest edge of the returned frame, never upscaled
}

pub enum FrameError { Unsupported, Decode(String), TimedOut, Cancelled }

pub trait FrameBackend: Send + Sync {
    /// The OS's own cached thumbnail, if one exists and is at least `max_edge` on its long side.
    /// Must not decode anything. Linux returns None: gallery-core already reads freedesktop.
    fn cached(&self, path: &Path, max_edge: u32) -> Option<Frame>;
    /// Decode one keyframe. No audio is decoded. Must return within ~100 ms of `cancel` being set.
    fn decode(&self, path: &Path, request: &FrameRequest, cancel: &AtomicBool)
        -> Result<Frame, FrameError>;
}

/// The backend for this OS, or None when the framework is missing or fails to start (for
/// example GStreamer not installed). Cheap to call more than once; initializes once.
pub fn platform_backend() -> Option<Arc<dyn FrameBackend>>;

/// 10% of the duration, capped at 3,000 ms; 0 when the duration is unknown.
pub fn pick_time_ms(duration_ms: Option<u64>) -> u64;

/// True when the mean luma is under 16 of 255 (fade-ins, lens caps).
pub fn is_nearly_black(frame: &Frame) -> bool;
```

Backends by OS, each behind `#[cfg(target_os = …)]` in its own file:

| File | OS | Framework |
| --- | --- | --- |
| `src/gst.rs` | Linux | GStreamer through `gstreamer`, `gstreamer-app`, `gstreamer-video` |
| `src/mf.rs` | Windows | Media Foundation and the Shell thumbnail cache through `windows` |
| `src/avf.rs` | macOS | AVFoundation through `objc2-av-foundation` and friends |

### `media://` for video (T2)

- Same URL as today: `media://localhost/{key}?v={mtime}`.
- Video responses: `Accept-Ranges: bytes`, the right `Content-Type`, and for `Range: bytes=a-b`,
  `bytes=a-` or `bytes=-n`: `206` with `Content-Range: bytes a-b/total` and at most
  `VIDEO_CHUNK_BYTES` (4 MiB to start) of body. An unsatisfiable range gets `416` with
  `Content-Range: bytes */total`. Malformed or multi-range headers are treated as `bytes=0-`.
- A video request without a Range header: T2 measures what WebKitGTK actually sends and picks
  either `200` with the whole body streamed in chunks, if Tauri allows it, or `206` for the first
  chunk. It records the choice in `docs/decisions.md`. A video is never read whole into memory.
- Images keep today's behaviour exactly.

### Thumbnails for video (T6)

`thumb://` is unchanged on the wire. Inside `ThumbnailService::get`, video kinds use the same
memory, disk and freedesktop caches, then `FrameBackend::cached`, then a **separate video queue**
(2 workers by default, `ThumbnailConfig::video_workers`) that calls `decode`. The result is
resized to the bucket and encoded like a photo thumbnail. No backend, or `Unsupported`, gives
`CoreError::UnsupportedFormat`, and the UI shows the video placeholder.

## Tasks

### T0. Apply the approved doc changes — done

Blueprint §2.2, §2.4, §2.5, §5.2, §6.1, §9.2, §9.5, §11.2, §12 and §29, `docs/decisions.md`,
`docs/progress.md` and `AGENTS.md` were updated with the approval. `docs/interaction.md` is changed
by T5, T7 and T8 along with their tests.

### T1. Media kinds and shared contract — standard (broad but mechanical)

Wave 1, alone. Owns: `crates/gallery-core/src/{model,lib,scan,tree,watcher,launch,trash,media,thumbs,encode,save,fastdecode,meta}.rs`,
`crates/gallery-core/src/video/mod.rs` (new: `VideoInfo` only, and `read_video_info` returning
`UnsupportedFormat` until T3), `crates/gallery-core/tests/**`, `src-tauri/src/{dto,commands,events}.rs`,
`src/types/gallery.ts`, `src/lib/format.ts`, `src/lib/format.test.ts`, `src/stores/ui-store.ts`,
`src/features/tree/tree-store.test.ts`, and any other file whose only change is the rename.

1. Rename `ImageKind` to `MediaKind` and add the video variants, `is_video`, MIME types and
   extensions from the contract.
2. Accept videos in scan, tree, watcher, launch and trash. Refuse them in edit, encode, save,
   rotate and fast decode with `UnsupportedFormat` and a plain message ("videos can't be
   edited").
3. `ImageMeta` gains `duration_ms` and `codec`, and the DTO gains `durationMs` and `codec`
   (skipped when `None`). `read_meta` returns the error from `read_video_info` for videos until
   T3 lands.
4. The TypeScript types, `isVideoKind`, `formatDuration` and the UI store fields from the contract.
5. Folder counts (`summarize_folder`) count videos with photos. The UI wording is T7's job.

Tests: extensions in every case (`.MP4`, `.m4v`); a folder and a tree with videos list them;
trash and restore of a video; edit, save and rotate refuse a video with `UnsupportedFormat`;
`formatDuration` edge cases; the store migration keeps old settings and adds the new defaults.
Every existing test passes.

### T2. Range streaming in `media://` — hard

Wave 2. Owns: `crates/gallery-core/src/media.rs`, `src-tauri/src/protocols.rs`.

1. `MediaService::read_range(path, range: Option<ByteRange>) -> CoreResult<MediaSlice>` for
   videos, where `MediaSlice { bytes, start, end_inclusive, total, mime }`. It reads only the
   slice with a positioned read and holds no file handle between requests. Images keep `get`.
2. A strict `parse_range(header, total) -> Result<ByteRange, Unsatisfiable>` with the rules in
   the contract.
3. In `protocols.rs`, video requests use it and build `206` / `416` / `200` responses with the
   headers in the contract. Reading stays off the protocol thread, as today.
4. Measure in the native window (`bun run tauri:dev`, a generated clip opened from the web
   inspector console as `<video src="media://…">` if T5 has not landed): the Range headers
   WebKitGTK sends on first load, on play and on seek, and the response time per chunk. Pick the
   chunk size (1, 4 or 8 MiB) from that and record it.

Tests: `parse_range` for every form, out-of-range, overflow and garbage; slices at the start,
middle and end of a 3-chunk file; `416`; an image request is unchanged; memory stays flat
reading a 1 GiB sparse temp file in slices (assert the bytes returned per call, not RSS).

### T3. Header readers and video metadata — hard

Wave 2. Owns: `crates/gallery-core/src/video/**`, `crates/gallery-core/src/meta.rs`.

1. `video/mp4.rs`: walk top-level boxes with seeks (handle 64-bit `largesize` and size 0 = to
   end of file), find `moov` wherever it is, read `mvhd` (timescale, duration, creation time with
   the 1904 epoch, versions 0 and 1), the first video `trak`'s `tkhd` (width and height in 16.16,
   the matrix → rotation 0/90/180/270), `mdhd`, and `stsd`'s sample entry (`avc1`/`avc3` → h264,
   `hvc1`/`hev1` → hevc, `vp09` → vp9, `av01` → av1).
2. `video/ebml.rs`: EBML header, `Segment`, `SeekHead`, `Info` (`TimestampScale`, `Duration` as
   a float, `DateUTC` with the 2001 epoch), `Tracks` (first video track: `PixelWidth`,
   `PixelHeight`, `CodecID` `V_VP9` → vp9 and so on). Handle unknown-size elements.
3. Both are defensive: bound every length against the file size, cap reads at 1 MiB in total,
   never panic, and return `CorruptImage`-style errors (reuse the existing codes) on bad input.
4. `read_video_info` dispatches by kind; `read_meta` fills `ImageMeta` from it; the cache schema
   gains the two columns as the contract says.

Tests (inputs built in code by small helpers in the test module): `moov` first and last; 64-bit
sizes; all four rotations, with width and height swapped for 90 and 270; zero and pre-1990 dates
→ `None`; each codec tag; EBML with and without `SeekHead`; truncated and garbage files of every
kind return an error and do not panic; a fuzz-style loop over 10,000 random byte strings does not
panic. Report the time per file over 1,000 generated files.

### T4. Frame crate and the Linux backend — hard

Wave 2. Owns: `Cargo.toml` (workspace members), `crates/video-frames/**` (new),
`crates/gallery-core/Cargo.toml` (the dependency line only), `scripts/make-video-fixtures.sh`
(new), `crates/video-frames/tests/fixtures/**` (generated clips), `.github/workflows/ci.yml` (the
GStreamer packages only).

1. The crate and everything in the "Frame backends" contract, except `mf.rs` and `avf.rs`.
2. `gst.rs`: initialize GStreamer once. Per request: `uridecodebin` limited to video
   (`caps=video/x-raw(ANY)` and audio pads left unlinked) → `videoflip video-direction=auto` →
   `videoconvert` → `videoscale` → caps for RGBA at most `max_edge` on the long side with
   pixel-aspect-ratio 1/1 → `appsink` (`max-buffers=1`, `drop=true`, `sync=false`). Go to PAUSED,
   wait for preroll on the bus with a timeout that checks `cancel` every 50 ms, seek with
   `FLUSH | KEY_UNIT` to `at_ms`, pull the preroll sample, set the pipeline to NULL in every
   path, including errors and cancel. Hardware decoders are used automatically when installed (VA
   plugins); do not force them.
3. `scripts/make-video-fixtures.sh` uses ffmpeg (on the developer's machine, not at test time)
   to write 1–2 s test-pattern clips under 100 KB each: H.264 MP4, H.264 MP4 rotated 90°
   (portrait), HEVC MOV, VP9 WebM, H.264 MKV, MP4 with `moov` at the end, and one truncated file.
   Commit the script and its output.
4. Add `libgstreamer1.0-dev`, `libgstreamer-plugins-base1.0-dev` and the plugin packages the
   tests need to CI.

Tests (Linux, fixtures): every fixture decodes to the right upright size within `max_edge`; the
rotated clip comes back portrait; the truncated file returns an error; cancel set at once returns
`Cancelled` within 100 ms; `pick_time_ms` and `is_nearly_black` unit tests. Report decode time
per fixture in a release build (`cargo test --release -p video-frames -- --nocapture` is fine
here).

### T5. Viewer playback — standard

Wave 2. Owns: `src/features/viewer/Viewer.tsx`, `src/features/viewer/VideoView.tsx` (new),
`src/features/viewer/VideoView.test.tsx` (new), `src/features/viewer/InfoPanel.tsx`,
`src/lib/urls.ts` (only if a helper is needed), `src/lib/bindings.ts` (one addition),
`src-tauri/src/commands.rs` and `src-tauri/src/lib.rs` (one command), `docs/interaction.md`
(Viewer section).

1. When the current entry is a video, `Viewer` renders `VideoView` instead of the image stage:
   the thumbnail first (as photos do), then a `<video controls autoplay playsInline
   disablePictureInPicture>` from `media://`, revealed on its first `playing` event. Volume and
   mute come from and go back to the store.
2. If `videoResume` matches the path, seek to `timeMs` before playing and clear it.
3. Keys: Space play/pause, Shift+←/→ ±5 s, M mute. ←/→, Page Up/Down, Delete, I, Esc, Backspace
   unchanged. Zoom input (wheel, pinch, +/−, 0, double-click) does nothing on a video. E and R
   show the "Videos can't be rotated or edited" toast and hide the Edit and Rotate buttons.
4. Stepping away or closing: `pause()`, remove `src`, `load()`, so the decoder is freed at once.
   Neighbours are never preloaded as video.
5. On `error` (or nothing playing 5 s after load): keep the thumbnail, show "This video can't be
   played here" and an **Open in default app** button. There is no such command yet: add
   `open_default(path)`, which canonicalizes the path in Rust, accepts only a supported media
   file, and calls `tauri_plugin_opener::open_path` from Rust (like `reveal`, so no new
   capability is granted to the webview), plus `openDefault` in `bindings.ts`.
6. Info panel: duration, dimensions, codec and recording date for videos; no camera block.
7. Update the Viewer section of `docs/interaction.md`.

Tests (jsdom; stub `HTMLMediaElement.prototype.play`/`pause`/`load`): video entries render a
video with the media URL; Space toggles; Shift+arrow seeks; plain arrows still step; zoom keys
do nothing; stepping away clears `src`; the error state shows the fallback button; resume time
is applied once and cleared.

### GATE: the human checks playback on Linux

After wave 2, commit, then run `bun run tauri:dev` on a folder of generated clips (T4's fixtures
plus a long clip made with `make-video-fixtures.sh --long` if T4 added it, else a 2 GB clip made
with ffmpeg) and check: H.264 MP4, HEVC MOV and VP9 WebM play; seeking with the scrubber and
Shift+arrows is quick; memory stays flat on the large file; an unplayable file shows the
fallback. **If playback or seeking does not work, stop here** and report. The fallback in the
proposal (Tauri's asset protocol, limited to the open folder) needs the human's approval first.

### T6. Video thumbnails — hard

Wave 3, needs T4. Owns: `crates/gallery-core/src/thumbs.rs`, `src-tauri/src/state.rs` (only to
pass the config).

1. Video kinds follow the contract: caches, then `cached`, then the video queue. Share the
   visible-first ordering and the stale-job dropping with the photo queue; never let a video job
   take a photo worker.
2. Seek to `pick_time_ms(duration)` (duration from `read_video_info`). If the frame is nearly
   black, try once more at twice that time, and keep the second frame whatever it is.
3. A watchdog sets `cancel` after 5 s; the job ends with `TimedOut` → `UnsupportedFormat`.
4. Remember failures by (path, size, mtime) in a bounded LRU (10,000 entries), so a broken file is
   not retried until it changes or the app restarts.
5. Write results to the disk cache like photo thumbnails, so a second visit never decodes.

Tests: with a fake backend (test module only): ordering, the black-frame retry, timeout,
failure memory, a photo queued behind 50 videos still gets a worker at once; with the real Linux
backend and T4's fixtures: a thumbnail per fixture, then a second request served from the disk
cache without calling the backend.

### T7. Grid tiles and settings — standard

Wave 3, needs T3. Owns: `src/features/grid/ImageTile.tsx`, `src/features/grid/ImageTile.test.tsx`,
`src/features/grid/items.ts`, `src/features/grid/FolderTile.tsx`, `src/app/SettingsDialog.tsx`,
`src/features/trash/actions.ts`, `src/hooks/use-app-shortcuts.ts`, `src/app/AppShell.tsx` (empty
state wording only), `docs/interaction.md` (grid, keyboard and Settings sections).

1. Video tiles: the play glyph and the duration pill (`formatDuration`, hidden when unknown),
   bottom-right, readable on any frame; the film-icon placeholder when the thumbnail fails.
2. `items.ts` leaves videos out when `showVideos` is off, in both views.
3. Settings: **Show videos** and **Play videos on hover** switches.
4. R / Shift+R and E skip videos with the toasts from the proposal; a mixed selection rotates the
   photos and says how many videos were skipped.
5. Wording: folder counts say "12 items" when a folder holds videos, "12 photos" otherwise; empty
   states say "No photos or videos…".
6. Masonry needs no change if T3's metadata gives display width and height; confirm with a test.
7. Update the grid, keyboard and Settings sections of `docs/interaction.md`.

Tests: badge and placeholder render; Show videos hides and shows video tiles in both views;
rotate with a mixed selection calls the rotate API with photos only and shows the skipped count;
E on a video shows the toast; settings persist.

### T8. Hover to play — hard

Wave 4, needs T2, T5, T7. Owns: `src/features/grid/HoverPreview.tsx` (new),
`src/features/grid/HoverPreview.test.tsx` (new), `src/features/grid/ImageTile.tsx`,
`src/features/grid/GalleryView.tsx`, `src/features/grid/GalleryView.test.tsx`, `docs/interaction.md`
(the hover section).

1. `GalleryView` owns a single `previewPath` (one preview app-wide). It starts a 400 ms timer on
   `pointermove` over a video tile (not `pointerenter`, which also fires when content scrolls
   under a still pointer), resets it on further movement to another tile, and cancels it on
   `pointerleave`, scroll (and for 200 ms after the last scroll event), any key, drag start,
   pointer down with a button other than the primary one, the viewer or Settings opening, and
   `playVideosOnHover` off.
2. `HoverPreview` renders over the tile's thumbnail: `<video muted loop playsInline preload="auto"
   disablePictureInPicture>` with the same `object-fit` as the tile. Opacity 0 until the first
   `playing` event, then a 120 ms fade with `--ease-out`. Not playing 1.5 s after mounting:
   unmount and remember the path as unplayable for the session.
3. While playing: the badge counts down (`duration - currentTime`) and a 2 px progress line
   runs along the bottom, updated with `requestAnimationFrame` only while mounted.
4. Unmount: `pause()`, remove `src`, `load()`.
5. A plain click on a playing tile sets `videoResume` to the current time, then opens the
   viewer as usual. Ctrl/Shift clicks select as today and leave the preview alone.
6. Update `docs/interaction.md`.

Tests (fake timers, stubbed media element): no start before 400 ms; no start during or right
after scroll; only one preview at a time; leave stops and clears `src`; an unplayable path is
not retried; click hands over `videoResume`; the setting turns it off; keyboard focus never
starts a preview.

### T9. Windows backend — hard

Wave 3 or later, needs T4. Owns: `crates/video-frames/src/mf.rs` (new),
`crates/video-frames/Cargo.toml` (the `[target.'cfg(windows)'.dependencies]` section only).

1. `cached`: `SHCreateItemFromParsingName` → `IShellItemImageFactory::GetImage` with
   `SIIGBF_THUMBNAILONLY | SIIGBF_INCACHEONLY`, size `max_edge`; HBITMAP → RGBA (BGRA swap,
   premultiplied alpha undone). Returns None on any failure.
2. `decode`: `MFStartup` once; per worker thread `CoInitializeEx(MTA)`. `IMFSourceReader` from
   the URL with `MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING`, a D3D11 device manager and
   `MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS` for GPU decoding, audio streams deselected, output
   type RGB32 at the scaled size. `SetCurrentPosition(at_ms)` seeks to the preceding keyframe;
   read the first sample, checking `cancel` between reads. Apply `MF_MT_VIDEO_ROTATION`.
3. Verification: `cargo check -p video-frames --target x86_64-pc-windows-msvc` must pass on
   Linux (`rustup target add x86_64-pc-windows-msvc` first). Tests that need Windows are
   `#[cfg(windows)]` and run against T4's fixtures. Until they have run on Windows (CI or a real
   machine), `docs/progress.md` says "built, not run on Windows".

### T10. macOS backend — hard

Wave 3 or later, needs T4. Owns: `crates/video-frames/src/avf.rs` (new),
`crates/video-frames/Cargo.toml` (the `[target.'cfg(target_os = "macos")'.dependencies]` section
only). If T9 runs at the same time, the orchestrator adds both target sections to `Cargo.toml`
before starting either, and neither agent edits it.

1. `cached`: None at first. Add QuickLook (`QLThumbnailGenerator`, thumbnail representation
   only) only if measurement shows it beats `decode`.
2. `decode`: `AVURLAsset` → `AVAssetImageGenerator` with `appliesPreferredTrackTransform = YES`,
   `maximumSize` from `max_edge`, and tolerances before and after set to positive infinity (so it
   takes the nearest keyframe). Use the asynchronous image API and wait on a channel that also
   watches `cancel`, calling `cancelAllCGImageGeneration` on cancel. CGImage → RGBA through a
   bitmap context. Wrap each request in an autorelease pool.
3. Verification: `cargo check -p video-frames --target aarch64-apple-darwin` on Linux. Tests that
   need macOS are `#[cfg(target_os = "macos")]`. Until they have run on a Mac, `docs/progress.md`
   says "built, not run on macOS".

### T11. Measure and document — standard

Wave 5, needs everything. Owns: `docs/perf.md`, `docs/progress.md`, `scripts/make-stress-folder.ts`.

1. Add `--videos <n>` to the stress script, copying T4's fixtures under new names (refuse a
   non-empty target).
2. Release build, native window, Linux: first-time and cached thumbnail time per fixture kind;
   scrolling 500 clips next to 500 photos; time from hover to first preview frame; viewer open to
   first frame; memory while previewing and after leaving. Compare with the targets in the
   proposal (§4.2).
3. Record numbers, anything not verified, and the per-OS checklist (below) in `docs/progress.md`.

## Brief template

```text
You are implementing task <Tn> of Folio's video support.

Read first: AGENTS.md, docs/proposals/video.md, docs/proposals/video-plan.md (the "Shared
contract" section and task <Tn>), and the files your task owns.

Your task: <paste the task section>

Rules:
- Change only the files your task owns. If you need another file, stop and report why.
- Follow the shared contract exactly. Do not rename or reshape anything in it.
- Use Bun for JS (never npm/npx), Cargo for Rust. Add only the dependencies your task names.
- Tests use generated inputs or the committed synthetic clips, never a real video or photo folder.
- Run only the targeted checks for your files, once at the end, and paste the real result lines.

Report: files changed, what you built, the check results, measurements if your task asks for
them, and anything you could not do or verify.
```

## After all tasks: human check in the native window, per OS

- A folder of photos and clips: badges, thumbnails, Masonry shapes, portrait clips tall.
- Rest the pointer on a clip: it plays muted after a moment; move away, it stops; scroll past
  clips, nothing starts; click a playing clip, the viewer continues from that moment with sound.
- Viewer: play, pause, seek with the scrubber and Shift+arrows, M, step to a photo and back.
- An HEVC clip on a system without the codec: the fallback and Open in default app.
- Delete a clip, undo. R on a mixed selection. Settings: Show videos, Play videos on hover.
- All photos with videos, sorted by Date taken.
