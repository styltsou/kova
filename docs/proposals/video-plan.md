# Video: implementation plan for subagents

Product spec: [`video.md`](video.md). Read it first. This file splits the work into tasks that
one agent each can finish, fixes the contract between them, and says which tasks can run at the
same time.

**Approved by the human on 2026-12-03.** T0 (the doc changes) is done.

**Revised 2026-12-03 after the first gate failed.** WebKitGTK cannot play video from a custom
scheme (proposal §4.3). Video now goes through a private local HTTP server (**T12**), and the
viewer gets Kova's own player controls ported from mnemee (**T13**). T1, T2, T3 and T5 are built
and committed; T2's range parser and positioned reads are reused by T12, and T12 removes the
video branch from `media://`. The human then asked for the whole implementation in one go, so the
orchestrator verifies playback itself in the native window (WebKit's GStreamer logs plus the
server's request log) instead of stopping at the gate; the human's hands-on check comes at the
end.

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
Wave 1 (done):      T1 media kinds and shared contract
Wave 2 (done):      T2 Range in media://   T3 header readers + metadata   T5 viewer playback
Wave 2b (parallel): T12 local video server (needs T2, T5)   T7 grid tiles + settings (needs T3)
                    T4 Linux frame backend (needs the GStreamer development headers)
Check:              the orchestrator plays and seeks real and synthetic clips in the native window
Wave 3 (parallel):  T13 player controls (needs T12)   T6 video thumbnails (needs T4)
Wave 4:             T8 hover to play (needs T7, T12, T13)
Later:              T9 Windows backend, T10 macOS backend (need T4; block only those releases)
Wave 5:             T11 measure, document, platform checklist (needs everything)
```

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

New workspace crate `crates/video-frames`. It depends on nothing in Kova and never on Tauri.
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

### Local video server (T12)

```rust
// src-tauri/src/video_server.rs
pub struct VideoServer { /* lazily started; see below */ }
impl VideoServer {
    /// Start if stopped (bind 127.0.0.1:0), and return "http://127.0.0.1:{port}/{token}".
    pub async fn base_url(&self) -> Result<String, ApiError>;
}
// command: `video_base_url() -> String`
```

```ts
// src/lib/video-server.ts
/** Cached base URL; re-asked after a request fails, since the server may have restarted. */
export function videoBaseUrl(): Promise<string>;
export function invalidateVideoBaseUrl(): void;
// src/lib/urls.ts
export function videoUrl(base: string, path: string, modifiedAtMs: number): string; // `${base}/${encodePathBase64Url(path)}?v=${modifiedAtMs}`
// src/lib/video.ts
/** "" from canPlayType for this kind + codec means "no"; unknown codec means "try". */
export function canPlayVideo(kind: VideoKind, codec: string | undefined): boolean;
```

- Bound to `127.0.0.1`, port 0 (the OS picks a free ephemeral port), never a fixed port. Started
  on the first `video_base_url` call; stopped after 5 minutes with no request and on exit; a new
  start gets a new port and token.
- Token: 32 bytes from `getrandom`, hex, the first path segment. Wrong token, or a `Host` other
  than `127.0.0.1:{port}`: `404`, empty body. Only `GET` and `HEAD` (`405` otherwise).
- The rest of the path is the same base64 key as `media://`; validation in `gallery-core`
  (canonical regular file, video extension). Photos are refused (`404`).
- `200` (no Range) or `206` (single Range) with `Content-Length`, `Content-Type`,
  `Accept-Ranges: bytes`, `Cache-Control: no-store`; `416` with `Content-Range: bytes */total`.
  Bodies are streamed in 256 KiB positioned reads; a whole file is never held in memory.
- CSP: `media-src 'self' http://127.0.0.1:*`.

### `media://` for video (T2; superseded for playback by T12)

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
resized to the bucket and encoded like a photo thumbnail. The frame is requested with `max_edge`
large enough for its shorter side to fill the bucket (from the header's displayed size, twice
the bucket when unknown, at most four times), as photo thumbnails fill theirs. No backend, or `Unsupported`, gives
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

### T4. Frame crate and the Linux backend — hard — done (f1634b4)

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
   path, including errors and cancel. *(Changed after review: software decoders only, and
   scaling before the conversion; see `docs/decisions.md`.)* Hardware decoders are used automatically when installed (VA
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

### T6. Video thumbnails — hard — done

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

Wave 4, needs T7, T12, T13. The preview gets its `src` from `videoBaseUrl()` + `videoUrl()` and skips files where `canPlayVideo` is false. Owns: `src/features/grid/HoverPreview.tsx` (new),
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

### T9. Windows backend — hard — written, not run on Windows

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

### T10. macOS backend — hard — written, not run on macOS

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

### T12. Local video server — hard

Wave 2b, needs T2 and T5. Owns: `src-tauri/src/video_server.rs` (new), `src-tauri/src/lib.rs`,
`src-tauri/src/commands.rs`, `src-tauri/src/state.rs`, `src-tauri/src/protocols.rs` (remove the
video branch), `src-tauri/Cargo.toml` (direct dependencies on crates already in the lock file:
`hyper` with `server`/`http1`, `hyper-util`, `http-body-util`, `getrandom`; tokio features only as
needed), `src-tauri/tauri.conf.json` (CSP), `crates/gallery-core/src/media.rs` (a public
`validate_video` and a reader suitable for streaming; drop the video path from the protocol
helpers), `src/lib/video-server.ts` (new), `src/lib/urls.ts`, `src/lib/video.ts` (new) and its
test, `src/lib/bindings.ts`, `src/features/viewer/VideoView.tsx` (the `src` only, plus the early
`canPlayVideo` check).

1. The contract above. Use hyper's HTTP/1 server on Tauri's tokio runtime; one task per
   connection; read the file with positioned reads in `spawn_blocking` chunks of 256 KiB fed to
   a streaming body (a channel-backed `StreamBody`), so a slow client never makes it buffer the
   file.
2. Idle shutdown: a watchdog stops the listener 5 minutes after the last request and clears the
   port and token; the next `base_url` starts a new one. Connections in progress finish.
3. The viewer asks for the base URL once per video load; on a media `error` it calls
   `invalidateVideoBaseUrl()` and retries once before showing the fallback.
4. `canPlayVideo`: map `h264` → `avc1.640028`, `hevc` → `hvc1.1.6.L120.90`, `vp9` →
   `vp09.00.10.08`, `vp8` → `vp8`, `av1` → `av01.0.08M.08`; MIME from the kind (`mov` asks as
   `video/mp4`, which is what WebKit and Chromium accept for QuickTime H.264/HEVC); an unknown
   codec returns true.

Tests: Rust integration tests that start the server on an ephemeral port and talk to it with a
plain `TcpStream`: wrong token, wrong Host, `POST`, a photo, a missing file, a traversal attempt
(all `404`/`405`, empty bodies); `200` length and bytes; `206` for start, middle, suffix and
open-ended ranges; `416`; `HEAD`; two servers in one process get different ports; idle stop and
restart give a new port and token (use a short idle timeout in the test). Vitest for `videoUrl`
and `canPlayVideo`.

Then, in the native window, the orchestrator checks the server: `GST_DEBUG=2,webkit*:4` shows no
loading failure, and the request log shows ranges being served, for a synthetic H.264 MP4, a VP9
WebM, an HEVC MOV and a long real recording with `moov` at the end.

### T13. Player controls ported from mnemee — standard

Wave 3, needs T12. Owns: `src/features/viewer/VideoPlayer.tsx` (new),
`src/features/viewer/VideoPlayer.test.tsx` (new), `src/features/viewer/video-visibility.ts` (new)
and its test, `src/features/viewer/VideoView.tsx`, `src/features/viewer/Viewer.tsx` (keys only),
`docs/interaction.md` (the video part of the Viewer section).

Source to port (read-only, in the human's other repo):
`~/Documents/code/mnemee/apps/web/src/components/board/video-asset-viewer/native-video-player.tsx`
and `video-visibility-playback.ts`.

1. Copy and adapt: Kova's tokens and motion curves (`src/lib/motion.ts`, `theme.css`), Kova's
   `Tip`/tooltip and button primitives, `lucide-react` icons as there. Drop the storyboard and
   everything mnemee-specific (asset types, upload previews).
2. Keys as in the proposal: Space/K, Shift+←/→ 5 s, J/L 10 s, ↑/↓ volume, M, F, Home. Plain ←/→
   are left to the viewer for stepping. Keys are ignored while Settings is open, as today.
3. Controls show and hide with the viewer toolbar; fullscreen fullscreens the player, not the
   window chrome; volume and mute persist through the store as in T5.
4. Keep T5's behaviour: thumbnail first, reveal on the first frame, resume time, teardown that
   frees the decoder, the fallback with Open in default app.

Tests: play/pause, every key, seek clamping, volume persistence, buffering spinner delay,
visibility pause and resume, controls hidden with the toolbar, teardown on step.

### T11. Measure and document — standard — done on Linux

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
You are implementing task <Tn> of Kova's video support.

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
