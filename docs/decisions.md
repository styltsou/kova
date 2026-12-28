# Architecture Decisions

## 2026-11-30 — M0 uses native window decorations

**Decision:** Keep the native GNOME window decorations for M0. The in-app header is a normal
application header, not a custom title bar.

**Context:** The blueprint prefers a custom title bar visually but explicitly prioritises
reliability under GNOME Wayland/X11. M0 has no window-control implementation.

**Alternatives considered:** Implementing custom window controls immediately.

**Consequences:** No fake window buttons and no Wayland drag/accessibility risk. The custom
decoration decision remains open for a later milestone.

## 2026-11-30 — shadcn/ui theme lives in `src/styles/theme.css`

**Decision:** Use the shadcn `radix-nova` preset with CSS variables. The generated stylesheet was
moved to `src/styles/theme.css` without rewriting its tokens. One application accent token
(`--kova-accent`, `#0A84FF`) and one 6px tile radius token were added alongside the generated
semantic tokens.

**Context:** The blueprint requires one theme source of truth while the M0 instructions require
preserving shadcn's generated theming foundation.

**Alternatives considered:** Keeping `src/index.css` and maintaining a second theme file.

**Consequences:** One imported theme file with generated shadcn tokens plus two Kova-specific
application tokens. Future shadcn components should be added with `components.json` pointing at
this file.

## 2026-11-30 — The M0 gallery uses local SVG fixtures

**Decision:** The prototype uses curated local SVG artwork in `public/fixtures`. No remote images
are hotlinked and no filesystem access is implemented.

**Context:** M0 needs realistic, varied gallery content without pretending to scan files.

**Alternatives considered:** Remote placeholder services or real image files from the user's
machine.

**Consequences:** The app works offline and has no network dependency. Fixtures are development
prototype content and must not be presented as a shipped gallery in later milestones.

## 2026-11-30 — Prototype UI preferences use localStorage

**Decision:** Zustand persists sidebar state, theme mode, thumbnail size, and sort key to
localStorage under `folio-ui`. Selection and active view reset on launch.

**Context:** This is a static M0 shell. The blueprint requires one persistence decision before
real settings are implemented.

**Alternatives considered:** Rust-managed settings or the Tauri Store plugin.

**Consequences:** This is a frontend-only prototype convenience, not the production settings
architecture. The production settings store remains an open decision for a later milestone.

## 2026-11-30 — Static prototype navigation includes Library and Albums sections

**Decision:** The M0 sidebar includes All Photos, Recent, Favorites, Folders, and Albums, as
requested by the M0 task prompt. These map to static fixture views only.

**Context:** The v1 non-goals exclude albums, favorites, and a recursive All Photos timeline.

**Alternatives considered:** Showing only the blueprint's Places/Pinned/Recent sections.

**Consequences:** These are presentation shells with sample data, not implemented library
features. No favorites/albums persistence, indexing, or recursive scanning exists. They must not
be described as functional v1 features.

## 2026-11-30 — Tauri identifier and window defaults follow the blueprint

**Decision:** Set the identifier to `com.folio.gallery`, product name to `Folio`, and default
window size to 1280 × 820 with a 900 × 600 minimum. The scaffold used
`com.styltsou.folio` and 800 × 600.

**Context:** The blueprint specifies the identifier and recommended initial window.

**Consequences:** The app is treated as a new application identity for Tauri data paths. No
released data exists yet, so no migration is needed.

## 2026-12-05 — Use Kova cache paths

**Decision:** New metadata and thumbnail caches use the `kova` cache directory, and the
thumbnail fallback uses `/tmp/kova-thumbs`. The old cache is not moved or deleted; caches rebuild
on demand.

## 2026-12-05 — Use the Kova application identity

**Decision:** Use `com.kova.gallery` as the application identifier and `kova-ui` as the persisted
settings key. At the human's direction, existing preferences are not migrated; Kova starts with
fresh settings. Existing data under the previous identity is left untouched.

## 2026-12-03 — Rename the app to Kova

**Decision:** Rename the product, executable, package, launcher and interface to Kova. Keep the
existing `com.folio.gallery` application identifier, `folio-ui` settings key and `folio` cache
directory for compatibility with existing installs. The blueprint retains its original filename.
Installing Kova does not remove a previously installed Folio launcher or executable.

## 2026-11-30 — Production CSP is strict; development CSP is disabled

**Decision:** Configure a restrictive production CSP and set `devCsp` to `null` so the Vite dev
server is not constrained during M0 development.

**Context:** No custom protocols exist yet. M1 must extend `img-src`/`connect-src` for the
`thumb://` and `media://` protocols and then re-verify the production CSP.

**Consequences:** The production shell has a restrictive policy. Development remains convenient.
CSP must be reviewed again when custom URI protocols are added.

## 2026-12-01 — M1 moves filesystem and image work into `gallery-core`

**Decision:** Add a root Cargo workspace with `crates/gallery-core` (Tauri-independent) and
`src-tauri`. Scanning, metadata, thumbnail generation, caching, and watching live in
`gallery-core`; `src-tauri` only adapts commands, events, protocols, and state.

**Context:** The blueprint forbids filesystem logic in Tauri handlers and React, and requires a
core crate that can be tested without a desktop shell.

**Alternatives considered:** Implementing scanning and thumbnails directly in command handlers.

**Consequences:** Core behavior is covered by `cargo test` with temporary directories. The
frontend only sees typed listings, metadata, and URL helpers.

## 2026-12-01 — Thumbnails are served by `thumb://`, never over IPC

**Decision:** Use `thumb://localhost/{bucket}/{urlsafe-base64-path}?v={mtime}-{size}` with
256 px and 512 px buckets. The protocol handler resolves and validates the cache path, waits
for the bounded worker pool, and responds with JPEG (quality 82) or PNG for alpha images.

**Context:** Image bytes must not travel through Tauri IPC, and a cache-busting version is
required so replaced files never show a stale thumbnail.

**Alternatives considered:** Returning base64 payloads from a command; using `asset://`.

**Consequences:** The webview streams thumbnails directly from the custom protocol. Production
CSP allows `thumb:` in `img-src`. The same approach is reserved for `media://` in M2.

## 2026-12-01 — Thumbnail and metadata caches are filesystem stores

**Decision:** Keep generated thumbnails under `~/.cache/folio/thumbs`, read validated
freedesktop `large` thumbnails as a secondary source, and cache image metadata in
`~/.cache/folio/metadata.sqlite3` keyed by path, size, and modification time.

**Context:** Thumbnails are the dominant cold cost and metadata requires header parsing; both
must survive restarts without a library database.

**Alternatives considered:** In-memory caches only; storing metadata in the listing response.

**Consequences:** Warm starts are dominated by IPC and rendering rather than decoding. Cache
files are disposable and can be deleted at any time.

## 2026-12-01 — The watcher emits complete, sorted listings

**Decision:** `notify-debouncer-full` watches the active folder with a 250 ms debounce. On a
change, `gallery-core` re-scans the folder on the watcher thread and emits the complete,
already-sorted listing; the frontend replaces the cached listing in place.

**Context:** Incremental patch events duplicate sort and filter logic on both sides of the
boundary and are easy to get wrong.

**Alternatives considered:** Emitting per-file create/remove/rename events and patching state in
React.

**Consequences:** Changes are consistent and sorting happens once, at the cost of re-scanning a
folder that is already fast (9 ms for 5,000 entries). Watcher failure is surfaced in the status
bar but never breaks the initial listing.

## 2026-12-01 — Virtualization measures the scroll container when it attaches

**Decision:** `useElementSize` returns a callback ref and measures in `useLayoutEffect`. Before
the first measurement, the grid renders at most a fixed number of placeholder tiles instead of
every item.

**Context:** The scroll container only exists after the first listing arrives. A mount-only
observer never attached, so the grid silently rendered all 5,000 tiles and used hundreds of
megabytes. A plain effect also let that oversized tree paint once.

**Alternatives considered:** Measuring `window` and guessing the layout; always virtualizing
with an estimated viewport.

**Consequences:** Large folders mount only visible rows plus overscan (about 24–30 tiles at
1280×820), and the measured size corrects the initial estimate before paint. jsdom keeps the
bounded placeholder path because it never reports a height.

## 2026-12-01 — Backend data belongs to TanStack Query; interaction state to Zustand

**Decision:** Folder listings, metadata, and progress events are owned by TanStack Query.
Zustand owns persisted UI state (theme, thumbnail size, sort, folder history, pins) and
transient selection/focus.

**Context:** Mixing server data into a persisted store caused stale listings and duplicated
sorting in the prototype.

**Consequences:** A folder change never shows another folder's photos (`placeholderData` is
path-guarded), while a sort change keeps the current tiles visible until the re-query settles.

## 2026-12-02 — M2 viewer: partial slice, original bytes via `media://`

**Decision:** The viewer loads originals from `media://localhost/{urlsafe-base64-path}?v={mtime}`.
`gallery-core::media` decodes the key, canonicalizes to a regular file, allow-lists supported
image extensions, refuses files over 512 MiB, and reads the bytes on a blocking thread. The
webview decodes and displays them, which also applies EXIF orientation. Viewer state
(`viewerPath`) is transient and lives in the Zustand store; the grid stays mounted but `inert`
under the viewer so scroll position and selection survive.

**Context:** The human asked for "M2, or maybe not even all of it". This slice covers the
protocol, open/close, fit/zoom/pan, previous/next, neighbour preload, and a basic info panel.

**Alternatives considered:** Unmounting the grid while the viewer is open (loses scroll and
re-measures on return); a Rust-side decoded rendition for every image (slow, large IPC-free
payloads for no gain on ordinary files).

**Consequences:** Not done in this slice: trash and undo, EXIF camera/lens/exposure fields,
decoded renditions for TIFF and images over 8,000 px (TIFF currently shows the "can't be
displayed" state), the 100 MP test, and the shared-element transition (a plain fade is used).
The viewer's keyboard handler runs in the capture phase and stops propagation, because the
grid's window shortcuts re-register as the listing changes and their order is not stable.

## 2026-12-02 — M2 completed: Trash via the `trash` crate, renditions for TIFF and huge images

**Decision:** Trash and restore use the `trash` crate (freedesktop.org Trash spec, per-mount
trash directories). This is a new dependency, accepted as part of finishing M2. Kova still never
deletes permanently. `gallery_core::trash` only accepts an absolute path to a regular,
non-symlink file with a supported image extension; folders are never trashed. A receipt carries
the original path and the item's `.trashinfo` id, found by diffing trash ids before and after
(`time_deleted` is unreliable on Linux without extra features). Restore refuses to overwrite
anything at the original path and checks that the receipt matches the trashed item.

TIFF and images whose long edge exceeds 8,000 px are served by `MediaService` as a decoded,
EXIF-upright, downscaled rendition (JPEG q90, or PNG when there is transparency). The decision
is made from the header only. Decoding is serialized (one at a time) and the last three
renditions are cached, which bounds memory when stepping through very large photos.

**Alternatives considered:** Implementing the Trash spec by hand (cross-device moves and
`.trashinfo` handling are easy to get wrong); letting the webview decode 100 MP originals
(stalls the UI); caching all renditions on disk (extra invalidation surface, not needed yet).

**Consequences:** The viewer shows at most 8,000 px, so 100% zoom on a larger original is not
pixel-exact; the blueprint's future full-resolution-on-zoom path remains open. Undo history is
in memory only and is lost on quit. Trashing from the grid skips folders silently with a toast.

## 2026-12-02 — M3: edit algebra, safe save, recovery tokens

**Edit algebra.** The eight rotate/flip states are the dihedral group D4, stored as signed 2×2
matrices in `gallery_core::edit::Transform` and mirrored in `src/features/edit/transform.ts`.
Composition, inverses and "four quarter turns = identity" hold by construction and are tested,
including that every sequence of up to four operations agrees with applying the pixel operations
directly. Across IPC an edit is `{ quarterTurns, mirrored, crop }` (mirror first, then rotate).
The crop is a normalized rectangle in the rotated/flipped space. **Rounding rule:** each *edge*
is rounded to the nearest pixel (halves away from zero) and the size is the difference of the
rounded edges, so adjacent crops tile exactly; a crop that rounds to zero pixels is refused, never
widened. Rust and TypeScript share test cases for this.

**Save pipeline** (`gallery_core::save`). Encode to a hidden temp file in the same directory, fsync,
re-open and decode to validate size/format/orientation, then either link it to `name-edited.ext`
with a no-clobber hard link (copy) or, for replace, trash the original and link the temp into its
path, restoring the original if that fails. Permissions are carried over. A save is refused if the
file changed since editing began. Every stage has a fault-injection point; tests inject a failure at
each and assert the original is intact and no temp file remains. A test also kills the process
(`abort`) between "original trashed" and "edit in place": the original is then in the Trash and
restorable, and the finished edit is in a hidden `.kova-tmp` file. **The Trash move and the
rename are two operations, so replace is not atomic**; that window is documented and tested, not
claimed away. Stale temp files from a crash are left in place, not auto-deleted.

**Recovery tokens.** Undo is by opaque token from a Rust-side `RecoveryLedger`, per the blueprint
(§17): the frontend cannot name a file to restore, forged or reused tokens do nothing, and a
failed undo keeps its token so it can be retried. This replaced the earlier receipt-passing trash
API. Undoing a replace trashes the edited file and restores the original, and puts the edit back if
the restore fails.

**Deviations from the blueprint, deliberately:**
- *No lossless JPEG transform.* It needs libjpeg-turbo (`turbojpeg`), which needs cmake and nasm at
  build time and packaging of a native library; neither is available here and installing system
  build dependencies was out of scope. JPEG rotate/flip-only edits re-encode at quality 95 (the
  blueprint's fallback quality), crops at 92. `save::SaveRequest` and `EditState::is_transform_only`
  are the seam where a lossless path can be added. Consequently the "lossless JPEG pixel equivalence"
  and "non-MCU-aligned fallback" tests do not apply; four-rotation identity is tested on lossless
  formats instead.
- *WebP is always written lossless.* The `image` crate only has a lossless WebP encoder; lossy
  sources therefore grow in size but lose nothing further. The blueprint's quality-90 lossy WebP
  needs libwebp.
- *XMP is preserved for JPEG only* (standard single-segment packets; extended XMP is dropped).
  EXIF (with Orientation reset to 1 and pixel-dimension tags updated) is carried for every format
  `little_exif` can write; the ICC profile for JPEG, PNG, WebP and TIFF. An embedded EXIF
  thumbnail is not removed (blueprint P1). Anything not kept becomes a warning in the save result.
- *GIF cannot be edited* (it would flatten animations).
- *Dependencies:* `little_exif` moved from dev- to runtime dependency. (`trash` was added in M2.)

## 2026-12-02 — Instant-feeling photos and "Open with"

**Scaled JPEG decoding.** Added `jpeg-decoder` (pure Rust, image-rs project) for DCT-domain 1/2,
1/4 and 1/8 decoding, used for thumbnails and huge-image renditions. Its `scale()` picks the
smallest scale covering the request in *at least one* axis, which is wrong for panoramas, so
`fastdecode` chooses the divisor itself and verifies both sides. `fast_image_resize` was measured
and rejected: the built-in area-averaging filter was close or faster and needs no new dependency.

**Aspect-preserving thumbnails** (cache format v2): the shorter side is the bucket and small images
are never upscaled. The grid crops with `object-fit: cover`; the viewer reuses the same file as an
instant placeholder, then swaps in the decoded full image.

**Renditions** are decoded to at least 4,096 px on the long edge (enough for 4K/5K screens) and
capped at 8,000. Zooming past 100% on a huge photo is therefore not pixel-exact (unchanged policy).

**"Open with".** `kova <file-or-folder>` and `file://` URIs (as `%U`) are resolved and validated
in Rust (`gallery_core::launch`); a photo opens its folder and shows the photo once the listing has
loaded. `tauri-plugin-single-instance` (new dependency, as in Glade) forwards a second launch to
the running window instead of opening another. The launcher passes `%F` and lists Kova for
JPEG/PNG/WebP/GIF/BMP/TIFF; it does not set defaults and does not claim folders.

## 2026-12-02 — Tailwind scans only the app sources

**Decision:** `src/styles/theme.css` imports Tailwind with `source("../")` plus `@source` for
`index.html`, and `.gitignore` lists `target`.

**Context:** Automatic source detection walked the whole project, including Cargo's `target/`
(23 GB, 223,000 files by then). `vite build` reached about 11 GB of memory and the kernel's OOM
killer took down the build along with the application it was launched from, repeatedly.

**Consequences:** The frontend build went from 19 s or more to under 1 s, peaking around 0.55 GB.
Class names used outside `src/` and `index.html` are no longer picked up; add an `@source` line if
that is ever needed.

## 2026-12-02 — All photos view (recursive listing, bounded)

**Decision:** Kova gains an "All photos" view: every supported photo under the open folder, at
any depth, in one grid, as a persisted global toggle next to the existing Folders view
(`docs/proposals/all-photos.md`, plan in `docs/proposals/all-photos-plan.md`). Limits: 200,000
photos, 50,000 folders, and live updates only up to 10,000 watched folders (beyond that, live
updates are off, the UI says so and F5 refreshes). Defaults: Folders is the default view for new
users; group by folder is on; All photos has its own persisted sort, defaulting to Name A-Z when
grouped; the toggle is a segmented control in the title bar left of the sort button; Ctrl+1 is
Folders and Ctrl+2 is All photos; `.nomedia` folders, `node_modules` and `__pycache__` are
skipped (hidden entries and symlinks as before), with user exclusions deferred.

**Context:** Deep trees need many clicks through folders that hold no photos. The blueprint
listed a recursive timeline as a non-goal and forbade recursive scans. Measurements in the
proposal show a tree walk is cheap (300,000 photos in about 83 ms on 8 threads, warm cache); the
cost is EXIF reading and UI-side sorting, which the design avoids.

**Alternatives considered:** A library database or import index (rejected: the filesystem stays
the library); a timeline spanning folders the user did not open (still a non-goal); a persistent
on-disk tree index (deferred); no limits (rejected: UI memory is about 250 bytes per photo, and
unbounded watchers exhaust system watch limits).

**Consequences:** Blueprint sections 2.4, 2.5, 9.4, 13.3, 13.3b, 13.4, 24 and 29 were updated.
Recursive scans are allowed only in All photos view, only under the open folder, never follow
symlinks, and are bounded and cancellable. Rust owns sorting and grouping; rows stream in compact
chunks over a Tauri `Channel`; image bytes still use only `thumb://` and `media://`.
`docs/interaction.md` is updated by the later UI tasks together with their tests.

## 2026-12-02 — Light build profiles

**Decision:** Dev builds carry no debug info and no incremental cache. Release builds drop
whole-program LTO and single codegen unit. Cargo runs 4 jobs at most.

**Context:** `target/` had grown to 12 GB and builds ran the 15 GB development machine out of
memory. The human asked for builds to be kept as light as possible.

**Alternatives considered:** Environment variables per command (easy to forget); thin LTO.

**Consequences:** Less memory and disk, and faster release builds. Expected costs: a somewhat
larger installed binary, no symbols in a debugger, and a recompile of both workspace crates on
each Rust change.

## 2026-12-03 — Video support (all three OSes, OS frameworks, no FFmpeg)

**Decision:** Kova lists MP4/M4V, MOV, WebM and MKV next to photos, with real thumbnails, a
duration badge, muted hover-to-play in the grid (requested by the human) and playback in the
viewer, on Linux, Windows and macOS (`docs/proposals/video.md`, plan in
`docs/proposals/video-plan.md`). Videos cannot be edited or rotated. Thumbnails are decoded
in-process by each OS's own video framework in a new crate, `crates/video-frames`: GStreamer on
Linux, Media Foundation (plus the Shell thumbnail cache) on Windows, AVFoundation on macOS.
Duration, size, rotation, date and codec come from Kova's own MP4/MOV and EBML header readers in
`gallery-core`. `media://` serves video with HTTP Range responses and never reads a whole video
into memory. Defaults: videos shown (Settings → Show videos), hover to play on (Settings → Play
videos on hover), the viewer autoplays with sound and remembers volume, the webview's built-in
controls, Shift+←/→ seeks 5 s, Kova does not register for video types in "Open with", the view
keeps the name All photos. Small synthetic test clips are generated by a checked-in script and
committed, because no video encoder is available on every OS at test time.

**Context:** Phone folders mix photos and clips. The human asked for all three OSes and the best
achievable speed. Measured on the development machine (warm cache, 512 px output, including
process start): a system thumbnailer subprocess takes 141–513 ms per video, ffmpeg decoding one
keyframe 94–218 ms, `ffprobe` 33–39 ms for metadata, against ~30–35 ms for a 24 MP photo
thumbnail today.

**Alternatives considered:** A system thumbnailer subprocess per video (rejected: process start
and framework init per video; Linux only; unavailable inside Flatpak). Bundled FFmpeg (rejected:
10–20 MB per platform, LGPL relinking and codec patent exposure, a large parser to keep patched,
mostly software decoding, and thumbnails for files the webview then cannot play). `gstreamer-rs`
on every OS (rejected: heavy outside Linux). Frame grabs in the webview (rejected: bytes would
have to cross IPC to be cached). `ffprobe` for metadata (rejected: 10× slower than a header
read).

**Consequences:** Blueprint sections 2.2, 2.4, 2.5, 5.2, 6.1, 9.2, 9.5, 11.2, 12.4 and 29 were
updated. `ImageKind` becomes `MediaKind`. Three platform backends must be verified on their own
OS; until then `docs/progress.md` marks them as not run. Which codecs play depends on the OS and,
on Linux, on installed GStreamer plugins; files that cannot play show a fallback with **Open in
default app** (a new Rust-side `open_default` command; no new webview capability). The protocol
behaviour for Range requests is proven in the native window before UI work starts (the gate in
the plan); if a webview cannot stream from a custom scheme, using Tauri's asset protocol needs the
human's approval first.

## 2026-12-03 — Video over a private local HTTP server, and Kova's own player

**Decision:** Video reaches the webview from a small HTTP server inside `src-tauri`, not from
`media://`. It binds `127.0.0.1` on a port the OS chooses (never a fixed port), starts when a
video is first needed, stops after 5 minutes idle and on exit, and requires a random 256-bit
token per start in every URL. It serves only validated video files, `GET`/`HEAD`, streaming
`200`/`206` bodies. It is built on `hyper`, `hyper-util`, `http-body-util` and `getrandom`, all
already in the dependency tree through Tauri. The viewer's controls are Kova's own, ported from
the human's mnemee app (`native-video-player.tsx`, plain `<video>` plus `motion`), not the
webview's built-in controls. A `canPlayType` check on the codec read from the file shows the
"can't be played here" fallback at once.

**Context:** The Linux playback gate failed. WebKitGTK's media player refuses custom schemes
(`isProtocolAllowed: media (allowed: no)`); `WEBKIT_GST_ALLOWED_URI_PROTOCOLS=media` passes that
check but `uridecodebin` then has no handler for `media`: WebKit's source element only loads
http(s)/blob. Tauri's asset protocol is also a custom scheme. Tauri custom-protocol responses are
fully buffered, so they could not stream large files anyway. The human asked whether the
approach itself was right (comparing VLC) and pointed at mnemee's player, and raised port
conflicts with developer tools.

**Alternatives considered:** A native engine (libVLC/libmpv) on a native surface (rejected: UI
compositing differs per OS, no hover previews in a web grid, ships FFmpeg). Blob or MediaSource
fed from JavaScript (rejected: whole files in memory, remuxing). A fixed port (rejected: can
collide with dev servers). Starting the server at launch (rejected: holds a port in sessions
with no video). Built-in `<video controls>` (rejected: different on each OS's webview).

**Consequences:** Blueprint §11.2 and a new §11.4, AGENTS.md's architecture rules, and the CSP
change. `media://` keeps serving photos only; T2's range parser and positioned reads are reused.
A local process that learns the token could read video files the user can read; the token is
never logged and changes on every start. A sandboxed Mac App Store build would need the
`network.server` entitlement.

## 2026-12-03 — Linux video thumbnails decode in software

**Decision:** The GStreamer frame backend (`crates/video-frames/src/gst.rs`) sets
`uridecodebin`'s `force-sw-decoders` and asks for plain `video/x-raw`. It scales before the
colour conversion and the rotation, so both work on the small frame.

**Context:** T4 as planned left hardware decoders to autoplugging. A VA decoder opens a GPU
device for every short-lived pipeline and outputs GPU memory, which `videoflip` cannot take, so
the frame would need another element to copy it back. This machine has no VA plugins, so that
path could not be tested. One keyframe at thumbnail size decodes in software in tens of
milliseconds; converting after scaling saves about 30 ms per 4K frame.

**Alternatives considered:** Let autoplugging pick hardware decoders, with `vapostproc` to copy
the frame out (rejected for now: untested here, and the per-pipeline device setup costs more
than it saves on one frame). Keep converting before scaling (rejected: slower on large frames).

**Consequences:** Playback in the webview still uses hardware decoding when it is installed. The
4K HEVC thumbnail target in `docs/proposals/video.md` §4.2 is measured with software decoding on
Linux (T11). Windows and macOS keep their OS thumbnail APIs, which choose the decoder themselves.

## 2026-12-03 — WebKitGTK: allow invisible muted video, and Kova owns the volume

**Decision:** On Linux, `run()` sets `WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS=1` before Tauri
starts (unless already set; `src-tauri/src/webkit_env.rs`). The hover preview is revealed once its
frames move, not at `playing`. The stored video volume is written only by Kova's controls; the
viewer puts it back on the element at `loadeddata` and `playing`, and undoes outside volume
changes until 2 s after the first frame. The UI store moves to version 6, which resets the saved
volume once.

**Context:** The human saw hover previews freeze on their first frame. Logged in the native
window: WebKitGTK reported `playing` but `currentTime` stayed put. Its GStreamer log showed the
muted player marked "no longer visible in viewport" and visible again within 2 ms of the
re-render that reveals the preview. WebKitGTK suspends the pipeline of a muted video it thinks is
invisible and loses the pending PLAYING state on resume. Unmuted players are exempt. A first
workaround (restart a muted video whose clock had not moved after 300 ms) left a visible hitch and
missed videos that had moved one frame; with the variable set, sixteen previews in a row over
H.264, HEVC 4K, VP9, MKV and the human's 442 MB recording all played in real time. The same
investigation found `videoVolume` saved as 0.0013 in the human's profile: WirePlumber restores a
volume per stream role (`media.role:Movie`, shared by every WebKit app), WebKit reports it as the
element's own, and `volumechange` saved it.

**Alternatives considered:** The restart workaround (replaced, above). Previews unmuted at
volume 0 (rejected: WirePlumber would save 0 for the Movie role, and new streams in Kova and other
WebKit apps would start silent). Persisting every `volumechange` (the old behaviour; rejected for
the reason above).

**Consequences:** WebKit no longer pauses a muted video scrolled out of view; Kova's previews
exist only under the pointer and the viewer pauses itself when the window is hidden, so nothing
plays unseen. The variable is WebKitGTK's and could be renamed in a later version; the frozen
preview would then come back and is worth checking after WebKitGTK upgrades. During the first 2 s
of a video, a change made in the system mixer is undone; after that it is shown but not saved.

## 2026-12-04 — Linux packages recommend the video codec plugins

**Decision:** The `.deb` and `.rpm` packages depend on the GStreamer base and good plugin sets and
recommend the codec packages: libav and the bad set on Debian and Ubuntu; libav, OpenH264 and
`bad-free` on Fedora. The AppImage is unchanged.

**Context:** WebKitGTK only *suggests* `gstreamer1.0-libav` on Ubuntu, so a fresh install could
lack an H.264 or HEVC decoder: no thumbnail, and "can't be played here". The human approved adding
the packages.

**Alternatives considered:** Hard dependencies (rejected: the packages are in `universe` on
Ubuntu, and Kova works without them). Bundling GStreamer in the AppImage with
`bundleMediaFramework` (not done: it grows the file and means shipping codecs ourselves).

**Consequences:** `apt` and `dnf` install recommended packages by default; a user who turns that
off still gets a working app with placeholders for the affected videos. On Fedora, which codecs
libav decodes depends on the installed FFmpeg build. `bun run install:local` installs no system
packages.

## 2026-12-04 — Windows and macOS frame backends, written without those systems

**Decision:** Both backends are in `crates/video-frames` (`mf.rs`, `avf.rs`) and count as "built,
not run" until someone runs their tests on the real system.

- **Windows:** the video processor's rotation is switched off and Kova rotates the frame itself.
  Blocking Media Foundation calls cannot be interrupted, so each decode runs on a short-lived
  thread that is abandoned on cancel or timeout (at most 32 alive). The pixel handling is in
  `pixels.rs` and is tested on Linux.
- **macOS:** both seek tolerances are infinite, so the frame may be a keyframe *after* the target,
  unlike the contract and Linux. `cached` returns nothing; QuickLook waits for measurements.

**Context:** The human asked for T9 and T10 now, with friends testing later.

**Alternatives considered:** Waiting until a test machine exists. A zero "after" tolerance on
macOS (rejected for now: the allowed window can then hold no frame).

**Consequences:** Expect fixes after the first real run. New dependencies, for their own target
only: `windows` on Windows; the `objc2` family and `block2` on macOS.


## 2026-12-04 — Linux: preload a library into WebKit to stop a GStreamer video leak

(Changed 2026-12-10: the shim is now used only where H.264 is decoded in hardware; see "The video
leak workaround is chosen per machine".)

**Decision:** When the system GStreamer is 1.28.0, 1.28.1 or 1.28.2, Kova preloads a few lines of C
(`src-tauri/native/udmabuf_off.c`) into WebKit's web process. It reports that there is no udmabuf
allocator, so GStreamer's udmabuf upload path is skipped. `build.rs` compiles the library, the
binary embeds it, and `webkit_env.rs` writes it to `$XDG_RUNTIME_DIR` and adds it to
`LD_PRELOAD` before Tauri starts. If it cannot do that, it sets `WEBKIT_GST_DISABLE_GL_SINK=1`
instead. Other GStreamer versions get nothing.

**Context:** The web process grew with every hover preview. Each video decoded on the processor
left behind a buffer pool, its thread and its file descriptors: in those releases the pool's
thread holds a reference to the pool, so it is never freed. GStreamer 1.28.3 removed that
reference. Ubuntu 26.04 ships 1.28.2. The human asked that machines without hardware decoding,
which are the ones affected, work as well as possible.

**Alternatives considered:** `WEBKIT_GST_DISABLE_GL_SINK=1` for everyone (rejected as the main fix:
it also stops the leak and uses less memory, but 4K HEVC playback took 126 % of a core instead of
75 %). `GST_DISABLE_UDMABUF` (only exists from GStreamer 1.28.9). Reusing one video element
(still leaks). Hardware decoding (the human's choice: do not depend on it). Waiting for the
distribution to update GStreamer.

**Consequences:** Programs started by Kova ("Open in default app") inherit `LD_PRELOAD`; the
library answers only inside `WebKitWebProcess` and passes every other program to the real
function. A distribution that backports the fix without changing the version number keeps the
workaround, which costs nothing measurable. Building on Linux needs a C compiler, which GStreamer
already requires. Remove the workaround once no supported distribution ships 1.28.0 to 1.28.2.

## 2026-12-04 — Lower memory: decoder threading, and freed memory goes back to the system

**Decision:** Three changes, none of which alters a thumbnail's pixels.

1. Thumbnail pipelines set libav video decoders to `thread-type=slice` (threads inside a frame).
2. At startup on glibc, `gallery_core::tune_allocator` fixes `M_MMAP_THRESHOLD` at 4 MiB, so large
   buffers are returned as soon as they are freed. A threshold set by the user through the
   environment wins.
3. Two seconds after the last thumbnail job, the service calls `malloc_trim(0)` once.

**Context:** The human wants Kova as light to run as possible. After a folder of videos the native
process held about 1 GB, nearly all of it freed memory. libav's default threads across frames: one
picture per core in flight, all decoded before the first comes out, which a one-frame thumbnail
never needs. glibc also raises its own threshold up to 32 MiB as such buffers are freed, then keeps
them in a pool per thread.

**Alternatives considered:** `MALLOC_ARENA_MAX=2` (little gain once the threshold is fixed, and
threads would contend). A 1 MiB threshold (settles lower without the trim, but video thumbnails
were 9 % slower against 2 to 4 % at 4 MiB, beside the same decoder change). Raising
`M_TRIM_THRESHOLD` as well (more memory kept, no clear gain in speed). The trim alone (full speed, but the peak stays, and in the
photo test it freed almost nothing). The environment variables instead of `mallopt` (WebKit and
programs started from Kova would inherit them). Another allocator (a new dependency, and GStreamer
would still use glibc's). One decoder thread (slower for 4K HEVC than slice threading).

**Consequences:** Cold photo thumbnails with every worker busy measured 0 to 6 % slower across
runs, because pages are faulted in again; video thumbnails are faster. The thumbnail memory cache (about 150 MB,
blueprint §12.1) is unchanged. `libc` becomes a direct dependency of `gallery-core` on glibc
systems; it was already in `Cargo.lock`. Windows and macOS keep their allocator defaults.

## 2026-12-04 — The thumbnail memory cache holds 48 MB, not 150 MB

**Decision:** The in-memory LRU of encoded thumbnails is capped at 48 MB. Blueprint §12.1 is
updated to match.

**Context:** After long browsing it was the largest cost left in the native process that Kova
chooses itself. The disk cache holds the same bytes, and the operating system usually keeps those
files in memory anyway. The human approved the change as part of making Kova light.

**Alternatives considered:** Keeping 150 MB. A cap that depends on the machine's memory (more
code and a second case to test, for little gain).

**Consequences:** Scrolling back past about a thousand large thumbnails reads them from disk again,
about 0.2 ms each from an SSD. After browsing 5,000 photos the native process is about 95 MB
smaller, but the web process measured 30 to 60 MB larger, for a reason not yet known, so the whole
app saves 50 to 70 MB once settled (`docs/perf.md`).

## 2026-12-04 — Linux: no GPU painting threads in WebKit, because they can freeze the interface

**Decision:** `webkit_env.rs` sets `WEBKIT_SKIA_GPU_PAINTING_THREADS=0` unless the variable is
already set.

**Context:** The web process froze for good while stepping through large photos after browsing a big
folder: no JavaScript, no repaint, every thread asleep. The stacks showed the main thread waiting
inside Mesa (`libgallium` 26.2.4) while two of WebKit's `SkiaGPUWorker` threads were stuck inside it,
one on a mutex and one on a fence. WebKitGTK 2.52.6, Intel Alder Lake graphics. It happens without
Kova's other changes of this day: the version before them froze too. Intermittent: 9 of 12 runs
with the default of two threads froze, none of 7 with none.

**Alternatives considered:** One painting thread (2 of 2 runs passed; scrolling a large folder was
less smooth than with none). `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1` (3 of 3 passed; the most
processor time of the options). Preloading fewer neighbours in the viewer (would make the deadlock
rarer at most). Waiting for a fix in Mesa or WebKit.

**Consequences:** Applies to every Linux system, though only this one is known to be affected.
Programs started from Kova inherit the variable. Scrolling a folder of 500 photos and opening videos
measured the same as before in the median; see `docs/perf.md` for the passes that were slower.
Remove it once the deadlock is fixed upstream.

## 2026-12-05 — Linux video thumbnails seek before the pipeline prerolls

**Decision:** When a thumbnail needs a seek, `gst.rs` puts a blocking probe on the video decoder's
sink pad. At the first compressed buffer it asks the demuxer for the duration and sends the seek
upstream from that pad; the flush releases the decoder, which then decodes the keyframe at the
target first. The pipeline is prerolled first and sought afterwards, as before, when the file has
more than one video stream, when the demuxer refuses the seek, and when the pipeline prerolls before
its decoder is given any data. After an early seek the end of the stream is never passed to the
decoder: if it arrives before a picture is out, it is dropped there and the file is decoded again,
prerolled first. A request cancelled at that point reports cancelled, not a failure.

**Context:** A preroll needs a decoded picture, so seeking afterwards decoded the start of the file
only to discard it. Not doing so takes a quarter or more off a first-time 4K HEVC thumbnail
(`docs/perf.md`). With several video tracks, an early seek made which track got linked depend on
timing. The end-of-stream rule is there because a decoder that is made to give up its held pictures
after an early seek can crash the process, in GStreamer 1.28.2's libav plugin, if the pipeline is
closing at that moment: a cancel on a clip with a frame or two after the keyframe did it.

**Alternatives considered:** Seek the whole pipeline before ASYNC_DONE (rejected: that goes through
the sink, which is not linked to the demuxer until the decoder has settled its output format).
Drain the H.264 or HEVC decoder right after the keyframe, so it need not take in two more pictures
(rejected after trying: about 10 ms at 4K on mains power, and the crash above on ordinary clips).
Skip the early seek for short durations (rejected: a cut-off file ends early whatever its header
says).

**Consequences:** Clips that end right after the keyframe are decoded twice. A damaged keyframe that
decodes only in part shows green where it used to show remains of the first frame. Draining a libav
decoder in this pipeline needs great care; do not add it without cancel stress on a debugger. Linux
only; the Windows and macOS backends are unchanged.

## 2026-12-05 — Linux video thumbnails ignore the demuxer's gap markers

**Decision:** `gst.rs` drops every gap event on a demuxer's video pads, so a thumbnail pipeline
prerolls only on a picture (or on the end of the stream).

**Context:** Where a file's picture starts seconds after its sound, qtdemux and matroskademux send
gap markers until it does. The pipeline prerolled on the first one, had no picture to show, and
failed after waiting 500 ms for it, during which a cancel went unnoticed. Matroska's markers also
reached the VP9 parser before any data and ended in a failed negotiation, and a late HEVC MKV
sought past a marker could decode to a mostly grey picture.

**Alternatives considered:** Drop the markers just before the sink (rejected: it leaves the VP9
failure, and took about 360 ms against 130 for a clip with ten minutes of sound first).
Set matroskademux's `max-gap-time` to 0 (not tried: it says nothing about the markers qtdemux sends
for an empty edit, so MP4 and MOV would still need the above).

**Consequences:** The thumbnail of such a clip is its first picture. The demuxer reads through to
it, within the usual 15 s deadline. A file that ends without any picture now reports a missing
decoder instead of a decode failure; both show the same placeholder. Decoders are no longer told
of gaps. Linux only; the Windows and macOS backends are not checked for such files.

## 2026-12-07 — The accent is the website's violet, not system blue

**Decision:** `--kova-accent` is `#7437f5` (the kova-website violet), replacing the blueprint's
`#0A84FF`. A second token, `--kova-accent-text`, is the accent where it is *words* (the toast's
Undo, links in the info card, the selection count): `#6427df` (the website's link colour) on
light and `#a07cff` on dark. In the dark theme the accent itself is also lighter, `#9061ff`
(4.6:1 on the dark sidebar instead of 3.1:1; the light theme keeps `#7437f5`, 5.6:1 on its
sidebar). The blueprint (§ colours, "One blue accent") is left as written; this
entry is the deviation, approved by the human.

**Context:** `#0A84FF` is macOS's system blue and looked borrowed on Linux; the website's identity
is the violet. By contrast, `#0A84FF` as text is 3.6:1 on white, under the 4.5:1 that small text
needs, while `#7437f5` is 5.8:1 on white. On the dark background `#7437f5` is only 3.4:1, fine for
rings, checks, fills and switches (3:1) but not for words, hence the lighter text token.

**Alternatives considered:** A single violet for everything (fails for dark-mode text); the site's
lime highlight `#d7ff32` (a marketing highlight, loud in a gallery, so not used in the app).

**Consequences:** One accent, two tokens, all in `src/styles/theme.css`. New text that uses the
accent must use `text-kova-accent-text`, not `text-kova-accent`. The website's app preview
(`hero-app-preview.css`, `--kova-accent`) still shows the blue and needs the same change in the
kova-website repo to match; that repo was not touched.


## 2026-12-07 — Drag to move: pointer events, and a move that cannot overwrite

**Decision:** In-app dragging is built on pointer events, not HTML drag and drop, because Tauri's
handler for files dropped from outside takes those events. `gallery_core::relocate` links the file
to its new name before removing the old one; across filesystems it copies, compares the bytes, and
only then removes the original. A taken name refuses the move. Undo is a ledger token.

**Consequences:** Photos cannot be dragged out of Kova into other apps. On filesystems without hard
links the name check and the rename are separate steps.

## 2026-12-07 — Folder cards preview the newest arrivals

**Decision:** A folder card's own previews are its most recently added photos (else videos), not
the first by name, so a photo moved or copied in shows on the card at once. Linux has no "date
added"; the inode change time is the closest: set when a file is created, copied or moved in, but
also by an in-place rewrite, a rename or a permission change. The card's order is its own and
does not follow the grid's sort. Folders with no media of their own keep showing the first photos
below them in All photos' order.

**Consequences:** One stat per file when a card is summarised. Windows and macOS use the later of
creation and modification time, which a move within one volume keeps, so a moved photo does not
come to the front there until a better source is found (docs/progress.md).


## 2026-12-07 — Full-height sidebar and fixed leading title bar buttons

**Decision (approved by the human):** The sidebar surface reaches the window's top edge with
its rounded top-right corner. Main menu and sidebar toggle stay fixed above it. Back/forward
slide to its far right with a 6px inset when expanded, returning beside the toggle when collapsed
(human correction, 2026-12-07).
The breadcrumb moves to the panel's edge; right-side tools stay fixed. This is the requested
layout change only, not approval to begin the broader M4 polish milestone.

**Motion:** Spatial consistency: one simultaneous 200ms drawer transition using the existing
`--ease-drawer`. CSS transforms carry the panel and its already-visible rows, the gallery and
the breadcrumb; the history arrows translate together to their expanded position. No stagger,
bounce or animated layout dimensions. Destination widths update once,
so the virtual grid and path fitting do not recalculate every frame. This means column count/path
folding changes at the start of the slide. Transitions retarget from their current positions on
interruption. Reduced motion uses the existing near-instant CSS override. Sidebar content stays
mounted to preserve scrolling but is inert when collapsed or covered by the viewer.

The elements start together; the panel carries its rows without a second entrance:

| Element | Role | Starts | Duration | Motion | Relationship |
| --- | --- | --- | --- | --- | --- |
| Sidebar surface and rows | Lead | 0ms | 200ms | Horizontal translation | One container |
| Gallery | Support | 0ms | 200ms | Horizontal translation | Together with panel |
| Breadcrumb | Support | 0ms | 200ms | Horizontal translation inside clipped slot | Together with panel |
| Header hairline | Support | 0ms | 200ms | Follows gallery's left edge | Together with gallery |
| Back/forward pair | Support | 0ms | 200ms | Horizontal translation to panel's right edge | Together with panel |
| Toggle glyph's pane | Support | 0ms | 200ms | Existing horizontal scale | Together with panel |

Menu and sidebar toggle stay still so the panel opens beneath them. Right-side tools stay still so window
controls remain predictable. Navigation rows have no independent motion because the panel carries
them. Native feel check: reverse halfway through a slide and watch the panel/gallery seam, then
check a column-count change and breadcrumb folding with a populated folder.

**Alternatives considered:** Animating sidebar width (the previous implementation) continually
reflows the virtualized gallery. Scaling a gallery layer would distort photographs and text.

**Consequences:** No new dependencies or native platform changes. Browser shell checks do not
substitute for a native Linux feel check with populated folders, or WebView2/WKWebView checks.


## 2026-12-07 — Resizing uses the sidebar's existing border

**Decision (requested by the human):** Drag the right border to set a width between 200px and
400px, default 224px. Keep the existing hairline and highlight it in the accent colour on hover,
tracking or keyboard focus; an invisible 8px hit area adds no visible divider. Back/forward keep
6px from the resized edge. The min/max are implementation choices within the requested bounds.

**Persistence:** Add `sidebarWidth` to the existing `kova-ui` preferences. No version bump is needed
for this additive preference: existing merge defaults cover older settings. Validate numeric,
finite and bounded values on restore. Persist on release or each keyboard step, not pointermove.

**Motion:** Resizing is direct manipulation, so the open/close transitions are disabled while
tracking. One animation frame updates the relevant elements' widths/transforms directly, avoiding
an app-shell render and inherited CSS-variable update on each pointer event. Real resizing must
reflow the grid and fit the breadcrumbs; nothing is scaled. Commit updates the shared width token
once, then removes previews before re-enabling transitions. Escape, cancellation, lost capture,
window blur and unmount restore the starting width. Reduced motion keeps direct tracking.

**Accessibility:** A focusable vertical separator exposes bounds and current width, with 10px
Left/Right steps, 50px Shift steps and Home/End for the bounds. Its focus indicator is the accent
border. Pointer capture keeps tracking outside the hit area; a second pointer cannot steal it.

**Validation:** Browser drag, accent border, title-bar hit area, 400px maximum at the 900px minimum
window width, 200px minimum, keyboard steps and reload persistence checked. Native Linux feel with
a populated gallery remains for the human; the broader M4 gate is unchanged.


## 2026-12-08 — Browse in the main menu and one shortcut per setting

**Decision (requested by the human):** Move Folders / All photos from the title bar into a
Browse radio group above Layout in the main menu. Use Ctrl+1 to toggle Browse and Ctrl+2 to
toggle Grid / Masonry, with each shortcut beside its section heading. This replaces the old
Ctrl+1 = Folders / Ctrl+2 = All photos mapping. The numeric assignment is the implementation
choice for the requested single shortcut per two-option setting.

**Context:** The human preferred quieter title-bar chrome, matching the existing layout menu.
Keep explicit radio choices in the menu so the chosen mode remains inspectable. Browse keeps
its persisted preference, selection clearing and per-view scroll restoration. It is disabled in
the viewer and leaves search when selected; Layout can change search results without leaving.

**Consequences:** No dependency, data-format, backend or platform-specific changes. Held keys
and Shift/Alt variants do not trigger either toggle, nor do text fields, the viewer, Settings
or search setup. Native Linux keyboard and menu feel still need a hands-on check. This is the
requested narrow UI change; the broader M4 gate remains unchanged.


## 2026-12-08 — Folder actions and readable undo toasts

**Decision (requested by the human):** Folder tiles have Rename, Flatten and Move to Trash in
their context menu. New folder is available from the main menu and empty gallery space. Flatten
lifts only direct children into the selected folder's parent; subfolders remain intact. Trash
requires a shadcn AlertDialog with Cancel initially focused. All these dialogs use larger text
and buttons (16px titles, 14px descriptions, 36px buttons), concise copy, a secondary Cancel
button and no action divider, following the human's live feedback.

**Safety and ownership:** `gallery-core::folders` validates and canonicalizes boundaries,
refuses final symbolic-link folders and roots, checks every destination before flattening and
uses atomic no-replace renames. Linux GNU uses `renameat2(RENAME_NOREPLACE)`, macOS
`renamex_np(RENAME_EXCL)`, and Windows `MoveFileExW` without replacement/copy flags. There is no
check-then-overwrite fallback. Other targets (including Linux musl) currently refuse these moves.
New folders use `create_dir`; whole folders use the existing Trash adaptation, without extending
the media-only Trash shortcut. No production operation permanently removes user files.

**Recovery:** The Rust ledger records folder rename/flatten receipts as single opaque tokens.
Flatten includes hidden files, non-media files, subfolders and links as entries. It refuses all
known conflicts before moving; a later failure returns a warning and a token for the completed
subset. Undo checks entry identities, never overwrites, and retains incremental progress when a
conflict interrupts it. The original container goes to Trash only after an empty check; if a new
item appears before that check it remains in place. Concurrent arrivals between the check and
Trash remain recoverable with the folder in Trash. Undo history is in memory, like existing file
actions. New-folder creation does not offer Undo.

**Integration:** Add typed folder commands and a flatten preview, plus path changes on undo.
React remaps only paths Rust actually moved, preserving references across rename, flatten and
undo without remapping unrelated siblings. Existing search reconciliation is woken; search
registrations stay path based, so a renamed registered root must be selected again. In
particular flatten never silently enables indexing of the broader parent folder. No dependency
or persisted preference/catalog-format changes; official shadcn AlertDialog and ContextMenu
components were generated with the existing installed CLI, keeping the button primitive.
AlertDialog content is nested in its overlay like the established Dialog component, so WebKitGTK
does not sample the content into the scrim blur.

**Toast surface:** Use the existing `GLASS` constant for all toasts, matching dropdowns and
context menus. Error toasts keep their red icon and dismiss button; shape, Undo duration and
motion are unchanged. The earlier more transparent `FLOATING_GLASS`/`ERROR_GLASS` fills remain
for photo controls and viewer errors, not toast backgrounds.

**Platform validation:** Rust fixture tests exercise the Linux path only. Native Linux dialog,
context-key and end-to-end file-action checks remain manual; Windows/macOS implementations
require native validation before release. The broader M4 and local-search T7 gates remain.


## 2026-12-08 — Center folder dialogs and split actions equally

**Decision (requested by the human):** Center the content of New folder, Rename, Flatten and
Trash dialogs, including name-field labels and text. Both buttons span the content width in
equal columns, separated by 12px. Keep Cancel secondary. Replace the name label's block/space-y
layout with a flex column and a real 12px label/input gap: the inline label text did not receive
the intended vertical margin. Keep the larger typography and buttons and omit action dividers.

**Destructive hierarchy:** The Trash confirmation uses the shadcn destructive variant with a
solid destructive fill and contrasting theme text. The fill is scoped to this primary action;
other destructive controls retain their existing treatment. Dialog/AlertDialog, Button and Input
remain the generated shadcn components, with feature-level layout wrappers. No backend,
interaction flow, dependencies or global primitive changes.


## 2026-12-08 — Rename alignment and explicit dialog close controls

**Decision (clarified by the human):** Rename's title, field label and input text align left,
with no description. The earlier request for centering did not mean centering this text.
Rename and Flatten have a top-right close button; both are disabled while the operation is
pending. Equal-width action buttons, secondary Cancel, larger typography and the 12px field
gap remain. Other dialogs keep their existing alignment and descriptions.

**Implementation:** Keep the existing shadcn Dialog/AlertDialog and use shadcn icon Buttons for
the close controls. Rename omits aria-describedby when it has no description. Modal focus and
file-action behavior are preserved; tests verify both new controls close without submitting.


## 2026-12-08 — Compact folder-dialog spacing

**Decision (requested by the human):** Reduce dialog padding from 20px to 16px, label/input
spacing from 12px to 6px, heading/field spacing from 20px to 16px and name input/action spacing
from 24px to 12px. Confirmation dialogs also use 16px padding and 12px content/action spacing.
Keep the existing typography, button sizes, alignment and equal-width action columns.


## 2026-12-08 — Content-sized confirmations and Mnemee's primary danger palette

**Decision (requested by the human):** Confirmation width follows the title and the natural
space needed by two equal buttons, plus padding. Long descriptions, loading and error messages
wrap without determining the width. Only the viewport caps the width; there is no arbitrary
fixed baseline or minimum. Names in the Rename/Create input dialogs keep their existing sizing.

**Reference:** Inspected Mnemee's alert-dialog, collection/folder delete dialogs, button
variants and `apps/web/src/index.css`. Its alerts use capped widths and equally flexible footer
buttons; Kova follows the human's content-width request while retaining its approved centered
confirmation text, secondary Cancel, equal action columns and borderless action area.

**Danger styling:** Add Mnemee's exact `destructive-primary` palette to Kova's existing
`theme.css`: top #dc302b, bottom/edge #c52222, hover top #d22b27, hover bottom #b91f1f, white
foreground. Inherit those values in dark mode rather than using the lighter contextual-error
red with dark text. Add one Button variant for this gradient, edge and subtle shadow; other
destructive controls retain their existing styles. No new dependencies or primitive library
migration.

**Implementation:** AlertDialog gains a `content` size variant. Descriptions/status/error text
are excluded from intrinsic width and fill the final content width. During an operation the
button label keeps its layout space and a centered spinner replaces it visually, preventing
the content-sized dialog from resizing.


## 2026-12-08 — Title-only folder confirmations

**Decision (requested by the human):** Remove explanatory descriptions from Flatten and Move
to Trash. The normal confirmation shows its title and action buttons; loading, conflicts and
errors appear when relevant. Flatten still completes its Rust preflight before enabling the
action. Keep content sizing, equal-width buttons, focus/cancellation and the Mnemee danger
palette. Omit aria-describedby rather than leaving a reference to a nonexistent description.


## 2026-12-08 — Flatten is a direct action; whole-folder Trash still confirms

**Decision (approved by the human):** Flatten runs on context-menu selection without a dialog
and offers Undo afterward. Keep the confirmation for whole-folder Trash, which also removes
hidden and non-media contents. The Flatten label no longer has an ellipsis.

**Implementation:** Use the existing Rust flatten command, whose own preflight refuses known
destination collisions before moving anything. Remove the frontend preview query and Flatten
modal branch. Keep the existing backend, receipts, partial-failure warnings and Rust-issued undo
tokens. A transient per-path guard survives tile unmounting and disables duplicate Flatten and
Rename/Trash actions on that folder while it runs. The modal request type excludes Flatten.

**Feedback:** A loading toast (spinner, no automatic expiry) reports work, then the existing
result/error toast takes its place. Completed and partial moves offer Undo; an outright refusal
shows its error. Dismissing the loading toast does not cancel the filesystem operation.


## 2026-12-08 — Separate dismiss island for Undo/action toasts

**Decision (requested by the human):** Keep the message and Undo together in the toast pill.
For toasts with an action, place Dismiss in a separate 40px circular GLASS surface, 8px to the
right and vertically centered. Use the same restrained menu-glass fill as the message pill,
including on hover. Non-action toasts retain their inline dismiss control.

**Motion/layout:** Both surfaces use the existing shared entrance/exit parent, with no new
independent motion. The main pill retains its size morph. Reserve the circle and gap in the
message's responsive max width; wrap long words. Timers, Undo, dismiss semantics and focus
accessibility are unchanged.


## 2026-12-08 — Image tile context actions

**Decision (requested by the human):** Image/video tile context menus provide Rename, Copy and
Move to Trash for the clicked item. Copy means the image file on the system clipboard, not a
duplicate or decoded pixels. Rename keeps the file extension, refuses collisions with atomic
no-replace, and records the existing Rust undo receipt. Trash follows the existing media path.

**Platform:** Linux uses GTK clipboard ownership on the main thread with `text/uri-list` and
`x-special/gnome-copied-files`, canonical regular supported media validated by gallery-core.
No file bytes travel through IPC and no new dependencies or capabilities are introduced.
Clipboard ownership is tied to the running app unless a clipboard manager persists it. Windows
and macOS currently return a clear unsupported error; native implementations and validation
are required before release. Actions apply to the clicked tile; selected others remain selected.


## 2026-12-08 — Bound names in toast messages

**Decision (requested by the human):** Shorten user-supplied file and folder names only when
formatting toast messages. Names longer than 32 Unicode code points show the first 20 and last
11 with an ellipsis between, retaining recognizable beginnings and common extensions. Short
names remain unchanged. Full paths, disk operations, other UI and error messages are not cut.
The toast's existing width cap and wrapping continue to handle long non-name messages.


## 2026-12-08 — Shorter toast visibility

**Decision (requested by the human):** Show informational/success toasts for 3 seconds, errors
for 4 seconds, and toasts with an actionable Undo for 5 seconds, including partial-error toasts.
Loading remains until completion or dismissal; Ctrl+Z retains the existing undo history. These
values are implementation judgment: the `emil-design-eng` skill discusses toast timing and
handling but does not specify exact visibility durations.


## 2026-12-08 — Shorten non-action toasts further

**Decision (requested by the human):** Informational/success toasts stay for 2 seconds and
errors for 3 seconds. Action toasts remain at 5 seconds; loading remains until completion or
dismissal. Ctrl+Z continues to work after the action toast disappears.


## 2026-12-08 — Accent borders for text input focus

**Decision (requested by the human):** Text inputs use the Kova accent as their border on focus
from keyboard or pointer, with no external focus ring. Invalid inputs keep a destructive border.
Text selection uses a 30% accent/background mix with normal foreground text in both themes.
Apply to shared folder-dialog text fields and the search field; keep the generated shadcn Input
unchanged via a small wrapper. Focus treatment for buttons and other controls remains as before.
Native WebKitGTK appearance remains for manual verification.


## 2026-12-08 — Stronger accent text selection

**Decision (requested by the human):** Replace the muted accent/background text selection with
a native-like, stronger highlight: 90% of the current Kova accent mixed with black, with white
text. This maintains at least 4.7:1 text contrast for the current light and dark accents.
Focus borders and other control focus treatments are unchanged.

## 2026-12-08 — Command palette, built on cmdk

Approved by the human: a palette like Glade's, for global search and actions. Adds `cmdk` (as in
Glade) for the list and its keyboard behaviour; Kova ranks and filters itself. Photo results come
from the existing `search_photos` command with no folder, so the palette shares the folder
search's request counter (Rust drops older requests). Filename search would need Rust work and is
not included.

## 2026-12-09 — Palette: name search and close-match floor instead of chips and RRF

Approved by the human. The Folders/Photos chips (2026-12-08) were removed: they only hid one
section. Search now combines name and meaning without a mode. Reciprocal rank fusion was considered
and rejected: names and meaning rarely rank the same photos, and RRF ignores scores, so a certain
name match and a weak guess by meaning would weigh the same. Instead the results come in fixed
groups (strong names, close meaning, other names, loose meaning only when nothing else; loose
meaning removed on 2026-12-10), and the
close-match floor decides which meaning results count, so a filename-like query shows names and a
descriptive one shows meaning. The floor is a field of each model in the catalog
(`ModelSpec::close_match_floor`), because scores mean different things per model (SigLIP 2 now,
EmbeddingGemma 2 later); a floor on the raw score is equivalent to one on SigLIP's calibrated
probability, which is monotonic in it. Name search reads the catalog's file list in memory
(`retrieval::names`), so it needs no model and works before setup finishes.

## 2026-12-09 — Duplicate and paste

Approved by the human. Paste and Duplicate share one operation, `gallery_core::copy_media`: the file
is written under a hidden temporary name in the destination, compared byte for byte, and only then
given a free name (never overwriting), so a failure leaves nothing behind. Undo moves the copy to
the Trash instead of deleting it, and refuses when the copy no longer matches what was made
(size and modified time), so an edited copy is never lost to an undo. The frontend never names a
path to undo; it holds the ledger token. Paste reads the clipboard in Rust (`request_uris` on
Linux) and copies only supported media, so the webview does not handle clipboard file paths.
Pasting raw image data (an image copied from a browser) and cut-and-paste as a move were left out:
the first has no file to copy, and dragging a photo onto a folder already moves it. Ctrl+C is not
bound yet; Copy is in the context menus and the palette.

## 2026-12-09 — "All photos" becomes Flat view

Approved by the human. The view that shows every photo under the folder is named **Flat view**, the
term file managers and photo tools use (Bridge's Flat View, Lightroom's "Show Photos in
Subfolders"), and it is a checkbox instead of a Browse radio group with Folders and All photos.
Layout follows suit as a **Masonry layout** checkbox. Only the labels changed: the persisted
`viewMode: "allPhotos"` and the code names stay, so saved settings carry over.

## 2026-12-09 — Performance pass: scrubbing, grid renders, resize, thumbnail priority

Approved by the human after an investigation of lag on their laptop (i7-1260P, 16 GB, Intel Alder
Lake graphics, Wayland, 125 % on the built-in screen). The frosted glass on tiles was found to be a
likely cost too (every `backdrop-filter` is redrawn on every scroll frame); the human chose to keep
it for now.

- **The system had no hardware video decoding.** No VA-API driver was installed, so GStreamer's `va`
  plugin had no elements and every video, hover previews included, was decoded on the processor
  (4K HEVC took about six cores to play in real time). Installing `intel-media-va-driver-non-free`
  fixed it: `vah264dec` and `vah265dec` rank above libav, and Kova's web process picks them. Not a
  code change; see `docs/perf.md`. Video thumbnails stay on software decoders on purpose
  (`crates/video-frames/src/gst.rs`).
- **Scrubbing.** The scrubber set `currentTime` on every input event, so dragging started an exact
  seek every few milliseconds and the decoder restarted from a keyframe for each: the picture
  stuttered back and forth. Now one seek runs at a time and only the newest waiting one follows.
  Quick J / L presses add up from where the last one is going. (The `fastSeek` drag first chosen
  here was replaced the same day: see "Scrubbing pauses the video" below.)
- **Grid renders.** TanStack Virtual re-rendered the whole grid synchronously inside every scroll
  event (`useFlushSync`, on by default), and no tile was memoized, so every visible tile with its
  context menu rendered on every scroll event. `useFlushSync` is off (React renders once per frame;
  the two overscan rows cover the gap), tiles are memoized with stable props (each gets its own
  `meta`, and a fixed `onSelect` that calls the latest handler), and scrolling only stops a hover
  when there is one. The folder metadata query's `select` was an inline function, so React Query
  built a new map on every render of the app shell, which re-sorted the folder and re-laid-out the
  grid; it is a module-level function now.
- **Resize.** The window and webview now take the page's background colour (`syncWindowBackground`,
  run whenever the theme is applied), so the strip WebKitGTK has not painted yet during a resize is
  no longer the toolkit's grey. This adds the `core:window:allow-set-background-color` and
  `core:webview:allow-set-webview-background-color` permissions. `useWindowState`, read at the top of
  the app, set a new object on every resize event and so re-rendered everything each frame; it now
  keeps one read in flight and changes state only when a value changed.
- **Thumbnail workers at nice 5** (`gallery_core::priority`, Linux): opening a folder of new photos
  keeps ten workers busy at normal priority beside the web process. Nice 5 keeps them below the
  interface and above search indexing (nice 10, now set through the same helper); with idle cores
  they run at full speed. Porting gap: Windows and macOS have no equivalent yet.

**Not measured yet:** frame rates in the human's real window before and after. The earlier scroll
measurements ran headless at scale 1 with tiny files.

**Packaging (same day, chosen by the human over an in-app hint).** A user without a VA-API driver
still gets every video, decoded on the processor. Most such users are on Intel graphics, whose
driver Ubuntu does not install by default (AMD's comes with Mesa). So the .deb recommends
`va-driver-all` (Ubuntu and Debian's metapackage for the Intel drivers, old and new) and the .rpm
recommends `libva-intel-media-driver` (Fedora's own build). apt and dnf install recommended packages
by default, and either can be left out; on other graphics hardware the driver is simply unused.
Fedora strips H.264 and HEVC from Mesa's AMD driver, and NVIDIA's proprietary driver has no VA-API
by default; neither can be fixed from a package. An AppImage cannot help at all.

## 2026-12-09 — Hover previews loop by hand, not with `loop`

The human reported freezes after hovering one or two videos. In WebKitGTK 2.52, `pause()` on a video
with the `loop` attribute blocks the page's main thread for seconds, longer for longer clips (52 s
for a four-minute one), and every hover preview is paused when it ends. Decoder, udmabuf shim,
preload mode and the way the source is dropped made no difference; removing `loop` did. The preview
now restarts itself on `ended`, which looks the same. See `docs/perf.md`. If a later WebKitGTK fixes
this, the attribute can come back, after measuring with the same page.

## 2026-12-09 — Scrubbing pauses the video; the spinner trusts moving time

**Decision:** Dragging the scrubber pauses a playing video for the drag and plays it again once the
last seek has landed; the bar keeps showing it as playing, and Space / K just after letting go
pauses for good. Seeks during the drag are exact, one at a time (no `fastSeek`). The buffering
spinner ends when the video's time moves on, not only on `playing` or `canplay`, and a paused video
never shows it.

**Context:** The human still saw frame glitches when seeking and a spinner stuck on a playing
video. Measured on a hidden display, reading frame numbers off a screen recording of the human's
own clip with the numbers drawn in (`docs/perf.md`): with the hardware decoder, every seek of a
playing video showed a black frame, and when the pointer rested mid-drag the video ran on and then
jumped back. Paused during the drag: neither. `fastSeek` gained nothing (the human's clips have a
keyframe every 4–8 s, and exact seeks kept up). WebKitGTK 2.52 sends `waiting` during a seek and,
in every run, no `playing` or `canplay` afterwards (readyState stays HAVE_CURRENT_DATA while the
video plays), so the spinner stayed up for seconds over a moving picture.

**Alternatives considered:** Keyframe seeks while dragging, playing or paused (no better than exact
ones here). Hiding the spinner after a fixed time (would hide a real stall).

**Consequences:** The picture stops while the pointer drags, as in most players. A real stall still
shows the spinner. Software decoding with Kova's udmabuf shim mixed frames from about 0.2 s earlier
into playback after every seek; fixed on 2026-12-10 (next entry).

## 2026-12-10 — The video leak workaround is chosen per machine

**Decision:** On GStreamer 1.28.0–1.28.2, `webkit_env.rs` first asks whether the decoder GStreamer
ranks first for H.264 is a hardware one (`video_frames::h264_decoder_is_hardware`, by rank and then
name as decodebin orders them; legacy `vaapi*` decoders, which WebKitGTK leaves out, do not count).
It asks from a forked copy of the process, so Kova itself starts nothing before Tauri and still has
one thread when it sets variables; the copy is killed after 3 s. Hardware: preload the udmabuf shim,
as before. Software: set `WEBKIT_GST_DISABLE_GL_SINK=1` and preload nothing. No answer: the shim.
`src-tauri` now depends on `libc` (already used by gallery-core) for `fork` and `waitpid`.

**Context:** Approved by the human on 2026-12-10, after the measurements in `docs/perf.md`
(2026-12-09): with the shim, video decoded on the processor showed frames from about 0.2 s earlier
among the current ones after every seek and every hover loop; with the GL sink off instead, which
also stops the leak, it was clean on both decoders. But the GL sink off costs 4–10 times the
processor time with a hardware decoder (10 % → 42–111 % of a core), and the shim costs nothing
there, since hardware-decoded video takes neither path.

**Alternatives considered:** The GL sink off everywhere (wastes the hardware decoder). Dropping the
shim on hardware machines (software fallbacks there would leak again). Starting GStreamer in Kova's
own process to ask (about 9 ms and no new thread today, but nothing guarantees that before the
variables are set). A command-line probe through `gst-inspect-1.0` (not installed by default).

**Consequences:** Machines without a hardware H.264 decoder use more processor time for video
(1080p H.264 25 % → 41 % of a core, 4K HEVC 55 % → 130 %, synthetic clips) and get correct frames.
On a hardware machine, a video that falls back to software (a codec the chip cannot decode) still
has the shim's problem. Startup on the leaking releases costs one fork and a GStreamer start, about
10 ms; the first start after plugins change can take up to the 3 s limit. Other GStreamer versions
are unaffected.

## 2026-12-10 — Menus show real shortcuts, and tile menus act on the selection

**Decision:** Every menu shows an item's real shortcut (Ctrl+C, F2, Del, Ctrl+O…), and only that
exact shortcut runs the item while the menu is open; the bare keys of 2026-12-09 (C, R, T, O…)
are gone, and items without an app-wide shortcut (Copy path, Show in Files, Flatten folder, New
folder) show none. A right-click on a tile outside the selection makes it the whole selection; on
a tile inside it, the selection stays; on empty space, the selection is cleared. Tile menus act on
the selection: several items get Copy, Duplicate, Copy paths, Show in Files and Move to Trash for
all of them, with counts in the labels, and Rename greyed out. Ctrl+C now copies every selected
photo and video, not only a single one. `copy_media_files` and `reveal` take several paths.

**Context:** Approved by the human on 2026-12-10. Bare keys that ran an item only inside its menu,
alongside different shortcuts in the grid (C in the menu, Ctrl+C in the grid), were confusing, and
a menu that ignored the selection disagreed with the shortcuts as soon as several items were
selected.

**Alternatives considered:** Real shortcuts only in the main and empty-space menus (two rules, and
the same mismatch on tiles). Selecting the right-clicked tile without making the menu act on the
selection (the menu and Ctrl+C would still disagree for several items).

**Consequences:** A right-click with nothing selected checks the tile and enters selection mode,
so the next plain click toggles instead of opening, until Esc. Showing several items in the file
manager uses `org.freedesktop.FileManager1.ShowItems` on Linux; Windows and macOS go through the
opener plugin's own multi-item reveal (not yet checked there).

## 2026-12-10 — One pause for AI Search; Settings gets a sidebar

**Decision:** Searchable folders can no longer be paused one by one. The single **Pause/Resume**
in Settings → AI Search stops all background preparation, as before. `SearchFolders::set_paused`,
`SearchService::set_folder_paused`, the `search_set_folder_paused` command, `FolderState::Paused`
and the `paused` field on folders are gone. The folder list file keeps its format: new lists write
only `E` records, and an old `P` (paused) record loads as an active folder, so no folder is left
stuck. In the same change Settings became a sidebar dialog with dropdowns, the section was renamed
**AI Search**, and each folder shows its own preparation progress (`docs/interaction.md`).

**Context:** Requested by the human on 2026-12-10 while reviewing the Settings layout: a pause on
every folder next to the global Pause was confusing ("pause what?"). Code indexers such as
Cursor's show one index with one progress bar, a re-sync and a delete, and no per-folder pause.
Per-folder pause had been approved with T6; the human approved removing it.

**Alternatives considered:** Keep both and explain them in text (still two pauses that look alike);
hide the per-folder pause behind a menu (keeps code for a rare case: a folder on a slow drive,
which removing and adding later, or the global pause, also handles).

**Consequences:** A folder that was paused before resumes preparing after the update. Per-folder
counts cost one more range count per searchable folder when status is read (cached when a folder's
range is also a search prefix); status is read at most every 2 s during a pass.

## 2026-12-10 — Automatic search maintenance; consent follows verified root moves

**Decision:** Normal search maintenance should run automatically while Kova is open, using successful
Kova actions, filesystem notifications and fallback reconciliation. Manual checking is a recovery
tool. Consent follows a verified move of a selected searchable folder, including outside its previous
path. This does not enable arbitrary individual files moved outside searchable folders. Derived data
for missing selected folders may be reclaimed after a 30-day grace, but **disconnected drives are
never eligible for that automatic expiry**. Unknown availability cannot prove deletion.

**Context:** The human approved this direction and requested an implementation plan, with no code,
on 2026-12-10. Currently an unavailable root retains its index indefinitely and its saved path does
not automatically follow a move. Existing gallery watchers do not maintain all searchable folders.

**Alternatives considered:** Expire every unavailable root after a calendar timeout (loses unplugged
drive indexes); require manual checks for external changes (leaves routine maintenance to the user);
follow matching names or search the whole computer (cannot safely establish identity or scope).

**Consequences:** The [maintenance plan](proposals/local-retrieval/automatic-maintenance-plan.md)
defines AM1–AM9, identity/source feasibility gates, preserving migrations, relocation replay,
incremental updates and protected cleanup. It proposes conservative eligible-time accounting, so
unknown time while closed or disconnected does not mature cleanup; exact engineering defaults and
native evidence remain review-gated. These are approved product decisions and a planning artifact,
not an implementation claim or authorization to begin AM tasks, T7, M4 or other-platform releases.

## 2026-12-10 — No loose matches; the close-match floor stays at 0.08

**Decision:** Approved by the human. Search never shows photos below the model's close-match floor.
The Loose matches fallback (the nearest meaning results, 24 in the folder search and 4 in the
palette, when nothing else turned up) is removed. When nothing turns up, both say "No results
available" and invite a better query (wording revised the same day: see "Search empty state"
below). SigLIP 2's floor stays at 0.08, and no caption template is added to queries.

**Context:** A folder search for "smoking" showed 23 loose matches in a folder of about 23 photos:
the whole folder, sorted, of which one photo was relevant. Scores measured with `search-dev` on a
copy of the human's catalog (80 photos, mostly screenshots), dot products of unit vectors:

| Query | Top score | Note |
|---|---|---|
| "smoking" | 0.071 | a screenshot; the photo of a person smoking 2nd at 0.067, screenshots 0.062–0.071 |
| "a person smoking" | 0.093 | the photo of a person smoking, then photos of people at 0.078–0.080 |
| "snow", "a snowy forest" | 0.120, 0.121 | snow photos |
| "a sunset over a city", "a selfie" | 0.140, 0.114 | |
| "a screenshot of a code editor" | 0.156 | the highest score seen |
| "giraffe", "dog", "food" (not in the library) | 0.049–0.051 | |

Clear matches scored 0.09–0.16 and absent subjects at most 0.051; the highest irrelevant score was
0.071. 0.08 sits in that gap (about 0.01 above the noise, 0.013 below the weakest clear match). A
one-word query for an action ("smoking") does not separate the right photo from screenshots at any
threshold; a few descriptive words do. Screenshots score moderately for most queries (the model
reads text in images).

**Alternatives considered:** Keep loose matches (they look like results but carry no information;
in a small folder they are every photo). Lower the floor (lets screenshots in). Raise it (cuts real
matches). Wrap queries as "this is a photo of …" (lifts unrelated photos as much as matches:
"this is a photo of a dog." put screenshots at 0.084, above the floor). Loose matches only when the
best result stands well above the rest (needs calibration data a library of 80 photos cannot give).

**Consequences:** A vague or one-word query can now find nothing where it used to show something;
the line under "No results available" says how to search better, as the PRD asks ("invite
refinement when results are weak"). The floor is measured on one small library and should be
checked again on a larger one, and per model when a second model is added. Rust still returns
hits below the floor with `close: false`; the frontend leaves them out.

## 2026-12-10 — Search models listed by name; removing is a trash button

**Decision:** Requested by the human. Settings → AI Search lists every model Kova offers as its own
row, downloaded or not, so a model that is not installed can still be found and downloaded. Each
model is called by its own name ("SigLIP 2 Base") with its trade-off under it ("Quick to index;
best with everyday photos"); the catalog's `label` ("Fast") became `name` and `summary`
(`ModelSpec`). Rows follow the searchable folder rows: a status dot after the name, the action at
the far right. **Remove model…** became a red trash button that asks once in the row.
`search_status` gains `models` (every catalog entry with its install state and an `active` flag)
beside `model` (the one in use).

**Alternatives considered:** A dropdown to choose the model. With one model in the catalog it
would have a single entry, and choosing another needs model switching, which does not exist yet
(PRD §2.2: build the new index alongside the old one, then remove the old). Rows show every model
now and can gain a "Use" action when switching is built.

**Consequences:** The list has one row until a second model (EmbeddingGemma 2) is added with its
own runtime and switching; until then only the model in use has actions, and a row for any other
model would show its state without a button. Not yet checked in the native window.

## 2026-12-10 — Search empty state: a still of both ways to search; no count at zero

**Decision:** Requested by the human after using it. When the folder search finds nothing, the grid
area shows "No results available" (16px) and a line naming both ways to search (14px): "Try part of
a file name, or describe the photo in a few words." Under them (text first, at the human's request
the same day), a still: two small cards, one typing a file name ("IMG_2034") and showing that file,
one describing a scene ("sunset over the sea") and showing three photos of it. The field shows no count when nothing turned up ("0 matches" repeated the empty
state); its live region says "No results for <query>". The clear button moves to a 32px slot 4px
from the right edge, so it centres under the window's Close button as the search icon already
centres under the main menu button. The row shrinks from 52px to 42px and the field from 36px to
32px: measured in the preview, the text went from 24px under the title bar's rule and 26px above
the first tiles to 20px and 20px. Matching the side inset exactly (the icon centred 22px below the
rule, a 44px row) was considered and rejected: the text would sit 16px under the rule and 26px
above the results, reading as part of the title bar. The field must fit the row's 32px: at 36px
it overhung the clipped row, and focusing it scrolled the row up 2px.

**Context:** The earlier line spoke only of describing a photo, though search also finds file
names. The human asked for the still with the stageshow skill: in the app, still (not animated).
The still is not gallery data (AGENTS.md: everything shown is read from the filesystem): its only
words are two example queries and one file name, the photos are gray shapes in the theme's own
tones (a sun over the sea, a sun over two ridges), and it is hidden from screen readers. The
description example changed from "a dog on a beach" to "sunset over the sea" so the gray art can
show what it says.

**Alternatives considered:** The stageshow kit itself (its `Stage`, parts and `--ss-*` tokens):
not copied in, because a second token system goes against keeping tokens in `theme.css`; the still
follows the skill's framing and restraint rules with Kova's tokens, Tailwind and lucide icons. An
animated version (typing the two queries once): declined by the human. A mockup to review first:
declined in favour of building it in the app.

**Consequences:** `SearchEmptyState` (`src/features/search/SearchEmptyState.tsx`) draws it; the
art's tones are CSS variables with `dark:` overrides, so both themes keep a photo's light (sky mid,
sun brightest, water and land darker). Checked in a browser preview of the app with mocked
commands at 780, 900 (sidebar open) and 1260 wide, light and dark; not yet in the native window.
The palette's Search tab uses the same component when a typed search finds nothing (asked by the
human the same day; it had kept the older, smaller muted lines), with its title as a paragraph,
since the palette's list is a listbox.

## 2026-12-12 — Switching search models: one choice file as the journal; complete means indexed

**Decision:** Plan approved by the human on 2026-12-10 ("Approve as recommended",
`docs/proposals/local-retrieval/model-switching-plan.md` §6): EmbeddingGemma 2 at 140 image tokens
and 768 dimensions (D1, D2); unavailable folders do not hold a switch up (D3); the model in use keeps
indexing new photos during a switch (D4); its floor is measured on the human's Pictures folder,
read-only (D5); wording as proposed (D6). Built as planned, with these details:

- The model choice is one small file, `<config>/kova/search-model` (`active`, `incoming`, and
  `remove` lines), written atomically. It is also the journal: Kova deletes only a model a `remove`
  line names, and drops the line only after the files and vectors are gone, so a crash anywhere
  leaves either the old state or a cleanup that finishes at the next start. A damaged file stops
  AI Search with a message and deletes nothing; choosing a model in Settings rewrites it.
- A switch is complete when a pass ran the incoming model's stage to its end. Photos that could not
  be read and folders that are unavailable do not hold it up (D3), the same rule a normal pass uses
  to call a folder up to date.
- One pass checks and identifies photos once, then indexes the model in use first (new photos stay
  searchable, D4) and the incoming one second. At most two models are in memory; a model unused
  during a pass unloads after the idle time.
- A search uses one model from embedding the query to ranking. If the switch completes meanwhile,
  the search runs again with the new model (up to three tries), so a result never mixes models.
  Reading never creates a model's vector profile, so a late reader cannot bring a deleted one back.
- **Use** switches at once, with no index to keep, when the model in use has no vectors (not set
  up, or nothing indexed yet); then the old model is deleted straight away.

**Context:** PRD §2.2 asks that the old index keeps answering until the new one is complete and is
then removed. Writing the journal into the same file as the choice makes "which model answers" and
"what may be deleted" change together in one atomic rename.

**Alternatives considered:** A table in the search catalog (the catalog can be rebuilt when its
schema changes; the choice must outlive that). Completion as "every photo has a vector" (an
unplugged drive would block a switch forever). Indexing the incoming model only (new photos would
not be searchable for hours).

**Consequences:** Opening a new catalog from two connections at once could fail with "database is
locked": setting WAL mode ignores SQLite's busy timeout. Kova now retries that step for up to 5 s,
and creating a model profile is insert-or-keep. Found by a switching test that failed about one
run in 30; a test now opens a fresh catalog from eight threads at once.

## 2026-12-12 — EmbeddingGemma 2's close-match floor is 0.665 (provisional)

**Decision:** Measured as decision D5 of the model-switching plan asks, the way SigLIP 2's 0.08 was
set. Needs the human's review at the S4 gate, because it shows a weakness SigLIP 2 does not have.

**Context:** The human's Pictures folder, read-only, catalog in a scratch folder: 69 images (mostly
screenshots). Real download over HTTPS (517 MB, 298 s), pass 241 s (~3.5 s per image), 851 MB peak
memory, 96 MB after idle unload. Top scores (dot products of unit vectors), next to SigLIP 2's on
the same images:

| Query | EmbeddingGemma 2 | SigLIP 2 | Note |
|---|---|---|---|
| "a snowy forest", "a sunset over a city", "snow" | 0.695, 0.708, 0.679 | 0.121, 0.117, 0.120 | same photos first; next unrelated result 0.627–0.641 |
| "a city skyline at dusk", "a colorful gradient wallpaper" | 0.738, 0.766 | 0.127, 0.154 | same photos first |
| "a screenshot of a code editor", "a table comparing features", "a breadcrumb path in a file manager" | 0.712, 0.704, 0.692 | 0.156, 0.104, 0.125 | screenshots |
| "giraffe", "dog", "food", "a car", "an airplane" (not in the library) | 0.633–0.660 | 0.049–0.080 | always a screenshot |
| "a selfie" | 0.653 (screenshots) | 0.114 (a selfie) | the selfie photos rank 5th and 8th at 0.62 |
| "a person smoking" | 0.631 | 0.080 | the photo SigLIP ranks first is not in the top 10 |

Clear matches scored 0.67–0.77 and subjects not in the library at most 0.660. 0.665 sits in that
gap, which is narrower than SigLIP's: EmbeddingGemma 2 gives every text query a high baseline
score for screenshots (it reads text in images), so noise lands just under real matches.

**Alternatives considered:** A lower floor (about 0.62) would show the selfies, but also show
screenshots for every subject that is not in the library. A floor relative to each query's scores
(how far the best result stands above the rest) separates better here, but cannot be calibrated
on 69 images; it is a later option for both models.

**Consequences:** With EmbeddingGemma 2, short queries about people ("a selfie", "a person
smoking") find nothing in this library where SigLIP 2 finds the right photo; scenes, gradients and
screenshots work, as in T1. T1's Hit@5 of 1.00 came from longer queries written from the images.
The human should try such queries at the S4 gate before EmbeddingGemma 2 is offered without
caveat; its summary in Settings says it is best with screenshots and text in photos.

## 2026-12-22 — Linux: WebKit plays sound through PipeWire's own sink

**Decision:** Before Tauri starts, `webkit_env.rs` adds `pipewiresink:MAX` to
`GST_PLUGIN_FEATURE_RANK`, after any ranks already set. If the variable already names
`pipewiresink`, it is left alone.

**Context:** The human reported video lagging after clicking on the progress bar. WebKit's audio
sink was `pulsesink`, talking to PipeWire's PulseAudio server. After every seek its clock ran 3–4%
slow for about 3 s and then as much fast, and the video, which follows that clock, juddered for
about 7 s. PipeWire's own `pipewiresink` stays at real time (docs/perf.md, "Judder after a seek").
GStreamer ranks it "none" by default, so `autoaudiosink` never picks it on its own.

**Alternatives considered:** Keyframe seeks while dragging (dragging was not the complaint). Turning
off WebKit's on-disk copy of the file (not possible from the page; slower storage would make it
worth another look). Keeping `pulsesink` with another clock-slaving method (not settable from
outside WebKit).

**Consequences:** On a system without a PipeWire server the sink fails to start and `autoaudiosink`
falls back to `pulsesink` (checked). Mute and volume behave as before; `pipewiresink` has no volume
property, so playbin scales the samples itself. A per-app volume that WirePlumber restores for
Kova's stream now applies on top of Kova's own instead of showing up as the element's volume. The
native process inherits the variable; it builds no audio sinks. Linux only; WebView2 and WKWebView
have their own audio paths.

## 2026-12-23 — Videos have no color palette

**Decision:** Palettes are for photos only. The palette command refuses videos, the background filler
skips them, and a video's info panel has no Colors row.

**Context:** The human asked for it: a palette of one thumbnail frame says little about a whole
video. Color search never matched videos, so those palettes served only the info panel.

**Alternatives considered:** Palettes from several frames (more decoding for a feature nobody asked
for). Hiding the row but still computing the palette (work with no reader).

**Consequences:** Color search stays photos only. If videos are ever to be found by color, that needs
its own design rather than the thumbnail frame's palette.

## 2026-12-28 — Video support is a build option, off by default

**Decision:** The Cargo feature `video` decides whether Kova supports videos, and it is off unless
asked for. `src-tauri/tauri.video.conf.json` turns it on together with the GStreamer package
requirements. Nothing was removed.

- `MediaKind::from_extension` returns None for video files without it, so every scan, count, preview,
  command and protocol treats them like any other unsupported file.
- `video-frames` builds its GStreamer, Media Foundation and AVFoundation backends only with its
  `native` feature, which `video` turns on. The shared types and the rest of the video code always
  compile, so they cannot rot unnoticed.
- Rust tells the page through an initialization script (`window.__KOVA_VIDEO__`, read by
  `src/lib/features.ts`). The interface has no switch of its own that could disagree.
- The video-only WebKit settings moved to `webkit_env/video.rs`. `WEBKIT_SKIA_GPU_PAINTING_THREADS=0`
  stays in every build: it prevents a freeze while stepping through large photos.

**Context:** The human reported lag and complete freezes, mostly in folders with many videos, and
wants to use and ship Kova without videos for now. The cause of the freezes is not known; they
suspect video loading and hover to play.

**Alternatives considered:** Settings → Show videos off by default (it only filters the grid: folder
cards still count and preview videos, and GStreamer is still required). A hidden runtime setting (the
same packaging cost). A branch without the video code (would drift).

**Consequences:** Without videos, a folder that holds only videos counts as empty, and is hidden
unless empty folders are shown. Moving a folder to the Trash or flattening it still takes the videos
in it along, as with any other file Kova does not show. The AppImage plugin question and `mfplat.dll`
on Windows N only matter for a build with videos. The required checks run with and without the
feature.
