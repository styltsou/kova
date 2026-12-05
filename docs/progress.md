# Kova — Live Progress & Handoff

> **Purpose:** this file is the single handoff point for any agent or human picking up the work.
> Update it after every meaningful task. Do not mark a task complete unless its checks actually
> ran and passed.

Last updated: 2026-12-01 — start of M1

## Current milestone

M1, M2 and **M3 — Editing are functionally complete** (the human approved M3 on 2026-12-02).
**Do not begin M4 (polish) without approval.** The human is about to review the app and will
supply a list of UI/UX fixes for a final polish pass.

## Platform follow-ups (2026-12-02)

Linux is the first development and release target because the human uses Ubuntu and can test it
there. Windows and macOS releases are planned, with native behavior validated on each platform.

- [ ] Verify Documents in Places on Linux, Windows and macOS, including redirected or missing
      Documents folders. Resolution uses each platform's directory through the `dirs` crate.

Trackpad pinch must never magnify the whole interface. It should adjust the grid's thumbnail size
and column count, or the photo zoom when the viewer is open.

- [x] Linux implementation: consume native GTK touchpad pinch events before WebKit page
      magnification and forward scale changes to the grid/viewer (`src-tauri/src/pinch.rs`).
- [ ] Linux: confirm with a physical trackpad in the rebuilt native app. The earlier JavaScript
      guard alone did not prevent native WebKitGTK pinch magnification.
- [ ] Windows: implement or configure equivalent WebView2 pinch handling, then test on a precision
      touchpad (grid, viewer, and app chrome).
- [ ] macOS: implement or configure equivalent WKWebView pinch handling, then test on a trackpad
      (grid, viewer, and app chrome).
- [ ] On each platform, verify that two-finger scrolling works normally and window chrome stays
      at a fixed scale. Do not treat Linux test results as cross-platform validation.

Video (see `docs/proposals/video.md` §5). Each OS has its own frame backend and its own webview
codecs, so each needs its own run:

- [ ] Linux: the human checks video thumbnails, playback and seeking (local video server), the
      player bar and hover to play in a normal session. Automated and log checks pass.
- [ ] Windows: Media Foundation backend tests run on Windows (CI or a real machine); WebView2
      playback and seeking over `media://`; HEVC with and without the HEVC extension.
- [ ] macOS: AVFoundation backend tests run on a Mac; WKWebView playback and seeking over
      `media://`; WebM and MKV fall back cleanly.
- [ ] CI: Windows and macOS runners (needs a remote; CI is Ubuntu-only today).

## All photos (2026-12-02, approved by the human)

- [x] Tasks T0–T10 of `docs/proposals/all-photos-plan.md` are built and committed.
- [x] Full required checks passed once, on the tree that also held the uncommitted UI polish.
- [x] Logic checked in the real app on a generated tree (views, grouping, sorting, headers, viewer,
      live updates, trash and undo, skip rules). This found and fixed a bug where switching views
      cancelled the search, and one where the development build dropped the launch folder.
- [ ] Look and feel, large trees and speed are not judged. T11 (release-build measurements) was not run.
- [x] (2026-12-03) Changes made between the first search and live updates starting are picked up:
      once the tree is watched it is read one more time and the differences are applied.
- [x] (2026-12-03) Folders and files that could not be read are counted in the title bar. The
      count comes from the search; live updates do not change it, F5 does.
- Accepted limitation (human, 2026-12-03: nobody is expected to reach this scale; no work
  planned): above 10,000 folders live updates are off, so changes, including trash and edits made
  in Kova, stay stale until F5, and changes made during the first search are not re-checked. The
  limit is checked only when watching starts.

## Video (2026-12-03, approved by the human)

Spec `docs/proposals/video.md`, tasks `docs/proposals/video-plan.md`. Linux, Windows and macOS.

- [x] T0: blueprint, decisions, AGENTS.md and this file updated.
- [x] Wave 1: T1 media kinds and shared contract (2026-12-03).
- [x] Wave 2: T2 Range in `media://`, T3 header readers, T5 viewer (2026-12-03). T3 checked
      against ffmpeg-made H.264 MP4, HEVC MOV, VP9 WebM, MKV, a rotated clip and `moov` at the end.
      Without a Range header, `media://` answers 206 with the first 4 MiB: Tauri's protocol
      responder cannot stream a body. Chunk size not yet measured in WebKitGTK.
- [ ] Gate: the human plays and seeks H.264 MP4, HEVC MOV and VP9 WebM on Linux.
      **Failed on 2026-12-03, by design of WebKitGTK, not a codec problem.** Logged with
      `GST_DEBUG`: WebKit's media player refuses custom schemes (`isProtocolAllowed: media
      (allowed: no)`). `WEBKIT_GST_ALLOWED_URI_PROTOCOLS=media` passes that check, but then
      `uridecodebin` reports `No URI handler implemented for "media"`: WebKit's media source
      element only loads http(s)/blob. Tauri's asset protocol is also a custom scheme on Linux,
      so the proposal's fallback fails the same way. Also fixed: the CSP had no `media-src`.
      Decided with the human the same day: a private local HTTP server for video (proposal
      §4.3), and Kova's own player controls ported from mnemee. Plan revised (T12, T13).
- [x] T12 local video server and T7 grid tiles + settings (2026-12-03). **Playback verified in the
      native window on Linux** with the human's 442 MB, 40-minute OBS recording (H.264 + AAC,
      `moov` at the end): WebKit fetched the index at the end over Range, logged `PAUSED to
      PLAYING` with sound. Known limitation: WebKitGTK copies a playing video into an unlinked
      `/var/tmp/WebKit-Media-*` file (on disk, deleted afterwards), so opening a large video
      writes that much to disk; not avoidable from the page (`preload="metadata"` is upgraded by
      `play()`).
- [x] T13 player controls ported from mnemee and T8 hover to play (2026-12-03). Full required
      checks pass (typecheck, lint, 280 frontend tests, build, fmt, workspace clippy, all Rust
      tests). In the native window, H.264+AAC MP4 (`moov` at the end), 4K HEVC MOV, VP9 WebM,
      H.264 MKV and a rotated portrait MP4 all reach `PLAYING`. Not yet judged by eye: the player
      bar's look, fullscreen, the hover preview's feel.
- [x] T4 frame crate with the Linux GStreamer backend and T6 video thumbnails (2026-12-03).
      Software decoders only (see `docs/decisions.md`). Thumbnails fill the bucket on their
      shorter side like photos, from the header's displayed size. Release build, bucket 256, one
      at a time, first visit: 1080p H.264 / VP9 / MKV 64–119 ms, the human's OBS recording
      133 ms, 4K HEVC 345 ms; a second visit 0.7–1.2 ms from the disk cache. In the native window
      the gate folder's seven clips got thumbnails at both buckets; the rotated clip is upright.
      Over the 150 ms target: 4K HEVC, because the pipeline then decoded the first frame to
      preroll and then the keyframe it seeks to (changed 2026-12-05, below).
- [x] Fixes from the human's first look (2026-12-03): hover previews froze on their first frame
      (a WebKitGTK race with muted video; see the next entry), the player layer covered the viewer's
      toolbar and previous / next buttons (`isolate` on the player), and a volume restored by the
      sound server was saved as the user's (0.0013 in the human's profile; store v6 resets it).
      Checked in the native window with logging: the preview's clock advances, the toolbar
      buttons are the top element while the chrome shows, the viewer starts at full volume.
- [x] Second look (2026-12-03): previews still hitched or froze. Cause found in WebKitGTK's
      suspension of invisible muted video; Kova now sets
      `WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS=1` on Linux and reveals a preview once its
      frames move (the 300 ms restart workaround is removed). Checked natively: sixteen previews
      in a row, every format, all in real time, no main-thread stalls.
- [x] Previews preload 100 ms after the pointer reaches a tile and play the moment the 400 ms
      rest ends: measured in the native window, 76–133 ms from the end of the rest to a moving
      picture (was 205–505 ms), starting about 0.07 s into the clip.
- [x] The human asked for a 300 ms rest instead of 400 ms. Measured again in T11: the shorter
      preload head start is still enough (4K HEVC moves about 170 ms after the rest).
- [ ] Windows and macOS: check whether WebView2 / WKWebView pause muted previews the same way.
- [x] `.deb` and `.rpm` require the GStreamer base and good plugins and recommend the codec
      packages (2026-12-04). Not yet tried on a fresh Ubuntu or Fedora system.
- [ ] AppImage: no GStreamer plugins are bundled; decide before a release.
- [x] T9 Windows and T10 macOS frame backends written (2026-12-04): **built, not run on Windows
      or macOS.** `cargo check` and `cargo clippy` pass for `x86_64-pc-windows-msvc` and
      `aarch64-apple-darwin` from Linux; nothing has been linked. Testing steps for friends are in
      `docs/video-backend-testing.md`.
- [ ] Windows, unverified: rotation of portrait clips, the Explorer thumbnail cache, the GPU path
      (a software fallback hides its failures), error codes for missing codecs, network shares,
      HDR colour.
- [ ] macOS, unverified: error codes for WebM/MKV, which keyframe is returned, cancel latency,
      HDR colour, Intel Macs (target not checked).
- [ ] Windows N editions without the Media Feature Pack lack `mfplat.dll`; the whole app would
      likely fail to start. Delay-load it or require the pack before a Windows release.
- [x] T11 measurements on Linux (2026-12-04), numbers in `docs/perf.md`. Met: cached thumbnails
      about 1 ms; 500 clips scroll as smoothly as 500 photos. Hover shows motion 60–170 ms after
      the 300 ms rest; the viewer shows a first frame in 150–290 ms. Missed: first-time 4K HEVC
      thumbnail 223 ms (target 150); 1080p H.264 62 ms (target 60).
- [x] The web process grew from 176 MB to 744 MB over 160 hover previews. Cause: a leak in
      GStreamer 1.28.0–1.28.2; worked around (2026-12-04, `docs/decisions.md`). It now levels off
      near 380 MB. Not yet checked: the real display, and an installed `.deb` or AppImage.
- [x] A thumbnail test could hang the whole test run under load: its helper joined the video
      worker without waking it. Fixed (2026-12-04).
- [x] `generates_distinct_images_with_a_progress_callback` could fail: a caller got its result
      before the job stopped counting as pending. Fixed (2026-12-04) by removing it first.
- [x] Making video thumbnails left the native process at about 1 GB after 150 clips. Fixed
      (2026-12-04): decoders thread inside a frame and freed memory goes back to the system. It
      now settles near 110 MB; numbers in `docs/perf.md`. Not yet checked: the real display.
- [x] First-time video thumbnails on Linux no longer decode the first frame before the one they
      seek to (2026-12-05). Release build in the app, headless, bucket 256, on mains power:
      4K HEVC 169 → 126 ms (target 150), 1080p H.264 60 → 44 ms (target 60): both met. On battery
      both are still missed (235 and 95 ms; `docs/perf.md`). Not yet checked: the real display, the
      human's own videos.
- [x] That change could crash Kova: cancelling the thumbnail of a clip that ends right after its
      keyframe segfaulted in GStreamer's libav plugin. Found and fixed the same day (2026-12-05);
      such clips are decoded twice.
- [x] Draining the decoder after the keyframe, to gain about 10 ms at 4K: tried and rejected, it
      crashed the same way (2026-12-05).
- [ ] Cancelling takes up to about 470 ms on a clip whose video starts after its sound (the wait
      for the picture does not look at the cancel flag). Older than the change above.
- [ ] Intra-refresh H.264 clips get a mostly grey thumbnail, before and after the change above.
- [x] Thumbnail memory cache lowered from 150 MB to 48 MB with approval (2026-12-04): 50–70 MB
      less for the whole app after browsing 5,000 photos.
- [x] The interface could freeze for good while stepping through large photos (a deadlock in Mesa
      under WebKit's GPU painting threads). Fixed (2026-12-04) by using none. Not yet checked: the
      real display, other graphics hardware.
- [ ] The web process is now the largest cost: about 170 MB idle, 290 MB after browsing, about
      1 GB at the peak of stepping through 24 MP photos, 300 MB after closing the viewer.
      WebKit's "document viewer" cache model is rejected.
- [x] Viewer preload distance stays at two each way, decided by the human (2026-12-04). Known
      cost: stepping unhurried through 24 MP photos takes about 310 ms, as with no preload, against
      135-165 ms with one neighbour (`docs/perf.md`). Why two helps so little is not confirmed.
- [ ] Not measured on the real display (the screen was locked): hover, viewer, scrolling, memory.

Checks by hand, on each OS (Linux: not yet confirmed by the human; Windows and macOS: not run):

- A folder of photos and clips: badges, thumbnails, Masonry shapes, portrait clips tall.
- Rest the pointer on a clip: it plays muted; move away, it stops; scroll past clips, nothing
  starts; click a playing clip, the viewer continues from that moment with sound.
- Viewer: play, pause, seek with the scrubber and Shift+arrows, M, step to a photo and back.
- An HEVC clip on a system without the codec: the fallback and Open in default app.
- Delete a clip, undo. R on a mixed selection. Settings: Show videos, Play videos on hover.
- All photos with videos, sorted by Date taken.
- [x] Two Linux backend bugs found while writing T9, reproduced and fixed (2026-12-04): a 1 px
      black edge on some scaled thumbnails, and a panic for an absurd seek target. Thumbnails
      already in the cache keep the line until their file changes or the cache is cleared.
- Seen while testing: launched from a terminal into the All photos view, the tree listing did
  not reach "ready" in the test window. Not reproduced in Folders view; check in the human's
  normal session.
- [ ] Wave 5: T11 measurements and the per-OS checks (Platform follow-ups above).

## UI polish (human review, 2026-12-02)

- [x] Grid outer padding 16px → 10px, equal to the sidebar's inner gutter on all four sides
      (`GRID_PADDING`); the scroll area's separate 24px bottom padding is now the same 10px.
      The right 10px is the scrollbar's reserved gutter (`scrollbar-gutter: stable`), so the
      visual inset matches the left even when no scrollbar is needed; the grid's own right
      padding is `GRID_RIGHT_PADDING` (0). `docs/interaction.md` updated. Layout tests updated.
- [x] Sidebar top inset 8px → 10px, dead equal with the grid's top padding.
- [x] New `SegmentedControl` (`src/components/shared/segmented-control.tsx`): one sliding thumb
      drawn as a clipped active-coloured copy of the control, so text colour flips at the moving
      edge. No hover fill on options. Used by the Folders | All photos toggle and the aspect
      presets. CSS `clip-path` transition (160ms, strong ease-in-out), no animation library. The
      hairline ring sits on the control, not the thumb.
- [x] One motion vocabulary across the app: `--ease-out`, `--ease-in-out`, `--ease-drawer` in
      `src/styles/theme.css` (overriding Tailwind's weak defaults) plus their JS mirrors in
      `src/lib/motion.ts`. Hovers use plain `ease`; menus, tooltips, toasts, overlays, the
      segmented thumb and the sidebar were all retuned to those curves and 100/150/200ms.
      `transition-all` removed from the button primitive.
- [x] Settings modal (`src/app/SettingsDialog.tsx`) opened from **Settings…** in the main menu
      or **Ctrl+,**, layered above grid, viewer and edit mode. Home is now the first Place. The
      title-bar appearance button was removed; appearance (System/Light/Dark) lives in Settings
      as a full-width segmented control. Viewer and edit-mode key handlers ignore keys while the
      modal is open, so Escape only closes Settings.
- [x] Places: Home leads the list; Screenshots uses the capture-frame (corner bracket) glyph
      instead of a monitor or camera.
- [x] Modal backdrop reworked: the frosted `background/40` veil was replaced by a dim scrim
      (`black/20` light, `black/50` dark) plus a 12px blur. The white bloom around the dialog was
      reproduced in a real WebKitGTK window and traced to `backdrop-filter` sampling the dialog
      (a later sibling) into the backdrop; nesting the dialog inside the filtered overlay removes
      it. The dialog surface now uses `background` (the app canvas) instead of `popover`.
- [x] Grid tiles share one hover ring: photos and folders both go `ring-black/5 → /20` (white in
      dark mode), faded over 150ms. The photo ring moved to `::after` because an inset ring on the
      button paints under the `<img>` — the hover and selected rings were both invisible before.
- Not yet judged in the native window; the human is reviewing spacing, the thumb and the motion.

## Speed and "Open with" (2026-12-02, requested by the human)

- [x] Scaled JPEG decoding for thumbnails and huge-image renditions (`gallery_core::fastdecode`)
- [x] Aspect-preserving thumbnails (cache v2) and an instant thumbnail placeholder in the viewer
- [x] Neighbours preloaded *and decoded*
- [x] "Open with": launch arguments, `file://` URIs, single instance, launcher `%F` + image MIME types
- Numbers in `docs/perf.md` (cold thumbnails ~9× faster; 100 MP open 9.2 s → 1.9 s)
- Installed 2026-12-02 after fixing a build memory blow-up (Tailwind was scanning `target/`).
- Not verified in the native window: the placeholder swap, and "Open with" from GNOME Files.

## M3 status (2026-12-02)

- [x] Edit operation algebra (D4 matrices) in Rust and TypeScript, with parity tests
- [x] Crop geometry: normalized rect, clamping, zero-pixel rejection, defined rounding, tested
- [x] Preview transforms (CSS from the same `quarterTurns`/`mirrored`/`crop`)
- [x] Undo/redo within an edit session, Reset
- [x] Save as copy (`-edited`, `-2`, … never overwrites)
- [x] Safe replace (temp, fsync, validate, Trash original, link into place, restore on failure)
- [x] Metadata: EXIF (Orientation → 1, dims updated), ICC, XMP (JPEG)
- [x] Quick rotate: R / Shift+R, multi-select, progress, Undo, per-file outcomes
- [x] Failure-injection tests at every stage; original intact; no leftover temp files
- [x] Process-kill test: original recoverable after a crash mid-save
- [x] Restore tokens issued and validated by Rust (`RecoveryLedger`)
- [ ] JPEG lossless transform: **not feasible here** (needs libjpeg-turbo + cmake/nasm); JPEG
      rotate/flip re-encodes at q95. See `docs/decisions.md`.
- [ ] Lossy WebP at quality 90 (written lossless instead), XMP for non-JPEG, EXIF thumbnail removal

### Not yet verified in the real app

- The whole editing UI (crop dragging with a real pointer, handle feel, preview/saved agreement)
  has only been exercised in jsdom; the crop math is unit-tested but the interaction is not.
- Saves against real photos from a camera, including CMYK and very large files, and the
  Trash/replace/undo round trip against the real home Trash (tests use `/tmp`'s own mount).
- Behaviour on filesystems without hard links (the code falls back to check-then-rename).

Checks run 2026-12-02: typecheck, lint, 127 Vitest tests, `cargo fmt --check`, clippy `-D warnings`,
95 Rust tests (67 unit, 26 editing, 2 crash), plus the ignored 100 MP test run separately.

## M2 status (2026-12-02, completed earlier)

- [x] `media://` protocol (`gallery-core::media`, `src-tauri/src/protocols.rs`, CSP `media:`)
- [x] Open / close; grid state preserved; viewing never changes the selection
- [x] Fit, zoom 10%–800%, pointer-anchored zoom, drag pan
- [x] Previous/next with no wraparound; two neighbours preloaded each way
- [x] Info panel (I): file facts plus camera, lens, focal length, aperture, shutter, ISO
      (`gallery_core::read_details`, read on demand; absent fields are not shown)
- [x] **Trash and undo**: Delete in the viewer (advances to the next photo, else the previous,
      else closes) and in the grid (selected photos only; folders are never trashed). Undo
      toast for 6 s; Ctrl+Z keeps working afterwards (up to 20 actions). Restore never
      overwrites a file that has appeared at the original path.
- [x] **TIFF and images over 8,000 px**: served as an upright, downscaled rendition
      (`MediaService`, at most one decode at a time, 3 cached). Ordinary images are still
      served byte-for-byte.
- [x] **100 MP test** (`hundred_megapixel_image_opens_as_a_bounded_upright_rendition`, `#[ignore]`,
      run in release; numbers below)
- [x] Missing/deleted file while open → recoverable state (core and UI tests)
- [ ] Shared-element transition (a plain fade is used, as the blueprint allows)

### Not yet verified

- Native trash/undo against the real home Trash was not exercised in the app; the core tests use
  `/tmp` fixtures (their own mount, so they never touch the home Trash).
- A real 100 MP *file* opened through the installed app, and TIFF display in WebKit.

### 100 MP measurement

See `docs/perf.md` ("Viewer: 100 MP").

## UI changes after M2 slice (2026-12-02)

- Selection mode (see `docs/interaction.md`): plain click opens without checking; Ctrl+click checks; once anything is checked, plain clicks toggle and unchecked tiles show empty checks; Esc clears; viewing never selects.
- (superseded wording) Plain click opens photos and folders; Ctrl/Shift+click selects. The repeat click of a
  double-click is ignored (`event.detail > 1`).
- **Frameless window with Kova's own title bar** (`src/app/TitleBar.tsx`, same approach as
  Glade): `decorations: false`, drag by the bar, double-click maximizes, minimize/maximize/close
  buttons, edge resize via `window-resize-handles.tsx`. Capabilities added in
  `src-tauri/capabilities/default.json`. Window controls only render inside Tauri.
- One bar, left to right: main menu (open folder, refresh, grid zoom, sidebar), sidebar toggle,
  back/forward, plain breadcrumb (folder name is the `h1`, no hover background), a separate pin
  button, then activity, sort, theme, window controls. "Up one folder" is gone (breadcrumbs).
- The status bar is gone. `Activity` shows only transient state in the title bar: selection
  count, background work (spinner + tooltip), and a live-update failure.
- Folder cards show "N photos · M folders" (or "Empty") via the lazy `folder_summary` command
  (`gallery_core::summarize_folder`, shallow, same rules as scanning). No photo count in the
  folder view itself.
- Glass surfaces: `src/lib/glass.ts` is shared by tooltips (no arrow, `Tip` helper replaces
  native `title`) and dropdown menus.
- Grid zoom: Ctrl+scroll / pinch, Ctrl `+`/`-`, Ctrl `0`, main menu.
- **Bug fixed:** resizing the window (or changing zoom) left tiles overlapping or gapped,
  because TanStack Virtual caches row offsets and `measure()` was never called when the tile
  size changed with the column count unchanged. Fixed with a layout effect; regression test in
  `src/features/grid/GalleryView.test.tsx` (verified to fail without the fix).
- Not visually checked in the native window.

## M1 task checklist

- [ ] **M1.1 — Rust workspace**
  - [ ] Root Cargo workspace with `crates/gallery-core` and `src-tauri`
  - [ ] `gallery-core` builds without any Tauri dependency
  - [ ] Typed errors and domain models
  - [ ] Unit-test structure
- [ ] **M1.2 — Folder scanning**
  - [ ] XDG special directories
  - [ ] Non-recursive direct-child scan
  - [ ] Supported image extension filtering
  - [ ] Natural sort
  - [ ] Typed folder listing
  - [ ] Temporary-directory tests
- [ ] **M1.3 — Metadata**
  - [ ] Header-level dimensions
  - [ ] EXIF orientation and date taken
  - [ ] SQLite metadata cache
  - [ ] Name sort does not wait on EXIF
  - [ ] Orientation fixtures 1–8
- [ ] **M1.4 — Thumbnail pipeline**
  - [ ] Decode and resize
  - [ ] Bounded worker queue with visible-item priority
  - [ ] Deduplication of in-flight work
  - [ ] In-memory LRU
  - [ ] Freedesktop thumbnail cache integration
  - [ ] Corrupt-file handling
- [ ] **M1.5 — Tauri integration**
  - [ ] Typed folder commands
  - [ ] Asynchronous `thumb://` protocol
  - [ ] Progress events
  - [ ] Path validation
  - [ ] No image bytes over IPC
- [ ] **M1.6 — Frontend grid**
  - [ ] Connect real folder listing
  - [ ] Virtual rows via `@tanstack/react-virtual`
  - [ ] Placeholder and thumbnail loading
  - [ ] Tile sizing
  - [ ] Sorting
  - [ ] Selection and keyboard focus
  - [ ] Folder navigation, breadcrumb, recent/pinned places
- [ ] **M1.7 — Folder watcher**
  - [ ] Watch active folder
  - [ ] 250 ms debounce
  - [ ] Live listing update
  - [ ] Thumbnail invalidation on modification
  - [ ] Preserve scroll and selection where possible
- [ ] **M1.8 — Stress and performance**
  - [ ] `scripts/make-stress-folder`
  - [ ] 5,000-image cold and warm runs
  - [ ] `docs/perf.md` with real measurements
  - [ ] Wayland and X11 notes
- [ ] **M1 acceptance validation** (all boxes in blueprint §21)
- [ ] **M1 final report and stop**

## Additional work requested

- [ ] UX and visual refinement: cleaner, more minimal, higher-craft shell
- [ ] Replace M0 fixture prototype with real folder browsing
- [ ] Keep this handoff document current after every task

## Architecture decisions made in M1

Record new decisions in `docs/decisions.md`. Current M1-relevant decisions:

- `thumb://localhost/{bucket}/{urlsafe-base64-path}?v={mtime}-{size}`; no image bytes in IPC.
- Paths crossing the Tauri boundary are UTF-8 strings, canonicalized and re-validated in Rust.
- Thumbnail buckets: 256 and 512, selected from tile CSS size × device pixel ratio.
- Own thumbnail cache under `~/.cache/folio/thumbs`, with a validated freedesktop `large` cache
  lookup as a secondary source.
- Listing is non-recursive; name sort never waits for EXIF.
- Metadata is loaded separately from listing (`list_folder` → `load_metadata`).
- Frontend state: TanStack Query owns server/backend data; Zustand owns interaction/persisted UI.

## Environment and commands

```bash
bun install
bun run typecheck
bun run lint
bun run test
bun run build
cargo fmt --check --manifest-path Cargo.toml
cargo clippy --manifest-path Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path Cargo.toml
bun tauri dev
bun run tauri:build
```

- Use Bun only for JS/TS.
- Use `/tmp/opencode` for temporary test data and logs.
- Never point destructive tests at a real photo directory.
- The workspace is **not a git repository**; do not claim a git diff was reviewed.
- If port 1420 is occupied, identify the owning project before doing anything; use a temporary
  Tauri config override on another port rather than killing it.
- Wayland session available: `WAYLAND_DISPLAY=wayland-0`, `DISPLAY=:0`.

## Known constraints / gotchas

- Production CSP must add `thumb:` to `img-src` (and any needed `connect-src`) when the protocol
  lands.
- Tauri capabilities must stay minimal; only add dialog permissions actually used.
- Do not put scanning, metadata, thumbnail, watcher, or cache logic in `src-tauri`.
- Avoid adding empty milestone directories.
- Vite currently warns about a ~570 kB chunk; acceptable until code-splitting is justified.
- `.agents`, `.claude`, `.aider-desk`, `skills-lock.json` are agent-tooling artifacts, not app code.
- The M0 static fixture views/artwork must be removed or clearly retired once real browsing lands.

## Current state / next action

**Current state:** M1 approved; workspace and progress tracking being set up.

**Next action:** create the Cargo workspace and `gallery-core` skeleton (M1.1), then implement
scanning and tests (M1.2).

## Validation log

| Date | Command | Result |
| --- | --- | --- |
| 2026-12-01 | M0 full check suite | Pass (9 frontend tests, native dev + bundle) |
