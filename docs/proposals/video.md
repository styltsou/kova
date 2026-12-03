# Proposal: video support

Status: **approved** (2026-12-03), with the recommendations in section 8 and hover playback
(section 2), which the human asked for. It targets Linux, Windows and macOS, with speed as the
main goal. Nothing is built yet. The task plan for agents is in [`video-plan.md`](video-plan.md).

## 1. Summary

Most photo folders also hold videos: phone clips next to the photos from the same day. Today
Folio hides them, so a folder can look emptier than it is, and the user has to go to another app
to see a clip taken between two photos.

**Video support** shows common video files in the grid next to the photos, gives them a real
thumbnail and their duration, and plays them in the viewer. Trash, undo, Show in Files and the
rest of the file actions work on them as they do on photos. Videos cannot be edited.

It targets **Linux, Windows and macOS** from the first version. Speed matters as much as it does
for photos: a folder of videos must scroll as smoothly as a folder of photos, and opening a video
must feel instant.

It stays folder-first: no import, no library, no transcoding, no copies. If a file cannot be
shown or played on this computer, Folio says so and offers to open it in the default app. It
never fails silently.

## 2. What the user sees

### Which files

- `.mp4`, `.m4v`, `.mov`, `.webm`, `.mkv`, matched by extension like the photo formats are.
  Phone and camera clips are almost all MP4 or MOV.
- Shown by default. **Settings → Show videos** (on by default) hides them everywhere. That covers
  folders where videos get in the way, such as screen recordings.
- Same skip rules as photos: hidden files, symlinks, `.nomedia` folders.

### In the grid (Folders and All photos)

- A video tile looks like a photo tile, with two additions: a small play glyph and the duration
  (`0:42`, `1:03:10`) in the bottom-right corner, on a soft dark pill so it reads on any frame.
- The thumbnail is a real frame (section 4.2). Until it arrives, the tile has the same quiet
  loading state as a photo tile. If no frame can be made, it shows a neutral placeholder with a
  film icon. It is never blank or broken.
- Duration and shape are known before the thumbnail exists (section 4.1), so tiles never jump
  when it arrives.
- Videos sort with photos by every key. For **Date taken**, a video uses the recording date
  stored in the file, or its modification time if there is none (as photos without EXIF do).
- In the Masonry layout, a video uses its real aspect ratio, with the rotation phones store
  applied, so a portrait clip is a tall tile.
- Selection, keyboard focus, Delete and Ctrl+Z work unchanged. **R / Shift+R** and **E** skip
  videos: on a single video they show "Videos can't be rotated or edited", and on a mixed
  selection the photos rotate and the toast says how many videos were skipped.

### Hover to play

Like YouTube's grid, resting the pointer on a video tile plays it in the tile.

- It starts after the pointer has rested on the tile for **400 ms**. A pointer just passing over
  the grid starts nothing.
- It plays **muted**, from the start, filling the tile the way the thumbnail did (same crop in
  Grid, same shape in Masonry), and loops at the end.
- It fades in over the thumbnail only once the first frame is actually playing: no black flash,
  no spinner. If playback has not started 1.5 s after the delay, it gives up quietly.
- While it plays, the duration badge counts down the time left and a 2 px progress line runs
  along the bottom of the tile.
- Leaving the tile stops it at once and frees the decoder. **Only one tile plays at a time**,
  across the whole app.
- **Clicking a playing tile** opens the viewer and carries on from the same moment, now with
  sound. Clicking with Ctrl or Shift selects as usual and does not stop the preview.
- It never starts while the grid is scrolling (or within 200 ms after), when content scrolls
  under a still pointer, from keyboard focus, while the viewer or Settings is open, or during a
  drag.
- A video that cannot be played here just keeps its thumbnail, and is not tried again this
  session.
- **Settings → Play videos on hover** (on by default) turns it off.

### In the viewer

- Opening a video first shows its thumbnail at full size (as photos do), then the video in its
  place, **playing, with sound**, at the volume and mute state used last time.
- Controls: the webview's built-in video controls (play/pause, scrubber, time, volume,
  fullscreen). They appear and hide along with the viewer toolbar.
- Keys: **Space** plays or pauses, **Shift+←/→** jumps 5 s, **M** mutes. **←/→**, Page Up/Down,
  Delete, `I`, Esc and Backspace keep their current meaning, so stepping through a folder works
  the same with videos in it.
- Zoom and pan do not apply to video. Wheel, pinch, `+`/`-`, `0` and double-click do nothing.
- Stepping away stops the video and frees its decoder at once. Neighbouring videos are not
  preloaded, only their thumbnails (preloading two videos each way would read hundreds of MB).
- The **info panel** shows name, size, modified, dimensions, duration, recording date when
  known, video codec, folder (in All photos), and Show in Files. No camera block.
- **If the video cannot be played** (a codec this computer lacks, or a damaged file): the
  thumbnail stays up with "This video can't be played here" and an **Open in default app**
  button.

### Opening from outside

- Dropping a video on the window, or `folio clip.mp4`, opens its folder and shows the video, as
  for photos.
- Folio does **not** register itself for video types in the system's "Open with" lists. It is a
  gallery, not a video player, and claiming those types would clutter those menus.

## 3. What does not change

- Photos, editing, quick rotate, save safety and the Trash flow.
- No bytes over IPC: thumbnails still come through `thumb://` and video through `media://`.
- The metadata cache stays disposable. It only gains video duration, dimensions, codec and dates.
- The view keeps the name **All photos** (Google Photos and Apple Photos also say "photos" and
  include videos). Empty states change to "No photos or videos…".

## 4. How it works

The work splits into three jobs with very different costs. Each gets the fastest approach that
works on all three systems.

| Job | Cost per video | Approach |
| --- | --- | --- |
| Duration, size, rotation, date, codec | ~1 ms, reads a few KB | Our own Rust header readers, the same on every OS (4.1) |
| Thumbnail | 30–200 ms the first time, ~1 ms after | The OS's own video framework, in-process, hardware-assisted where available (4.2) |
| Playback | Streaming | The webview's `<video>` over `media://` with Range requests (4.3) |

### 4.1 Metadata: header readers in Rust, no decoder

The grid needs duration, width, height, rotation and date before any frame is decoded, so that
tiles have their final shape and the Date taken sort is right. All of that sits in small
structures near the start (or the end) of the file:

- **MP4, M4V, MOV:** `mvhd` (duration, creation time) and `tkhd` (size and the rotation matrix),
  plus the codec name from `stsd`. The reader seeks between top-level boxes, so files with `moov`
  at the end cost the same.
- **WebM, MKV:** the EBML `Info` (duration, date) and `Tracks` (pixel size, codec) elements,
  reached through `SeekHead`.

Both live in `gallery-core`, are a few hundred lines of plain Rust with no dependency, behave the
same on every OS, and plug into the existing parallel metadata loader and SQLite cache. Cost is
the same as EXIF reading for photos (`docs/perf.md`: ~3 ms cold, far less cached). A date of zero
or before 1990 counts as missing, because many cameras write 0.

For reference, `ffprobe` takes 33–39 ms per file on this machine, mostly process startup, which
is 10× too slow for a folder of hundreds of clips.

### 4.2 Thumbnails: the OS's own video framework, in-process

**Measured on this machine** (16 cores, Intel Alder Lake graphics, warm disk cache, best of 5,
512 px output, generated test clips). Each time includes starting a process, which an in-process
decoder does not pay:

| Method | 1080p H.264 MP4 | 4K HEVC MOV | 1080p VP9 WebM |
| --- | --- | --- | --- |
| `gst-video-thumbnailer` (what the Files app runs) | 177 ms | 513 ms | 141 ms |
| `ffmpeg`, exact seek | 131 ms | 347 ms | 108 ms |
| `ffmpeg`, keyframes only | 94 ms | 218 ms | — |
| Process start alone | 12–29 ms | | |
| For comparison: a 24 MP photo thumbnail today | ~30–35 ms | | |

What this says:

1. **Do not start a process per video.** A system thumbnailer subprocess costs 140–510 ms a
   video. The first draft of this proposal did that; this revision drops it.
2. **Decode only a keyframe.** Seeking to the nearest keyframe and decoding that one frame cuts
   the time by a third or more. An exact seek decodes every frame from the keyframe onward.
3. **Software 4K HEVC is the slow case** (≈ 200 ms here even without exact seeking). Phones
   record exactly that, so hardware decoding is worth having where the OS offers it.

**Approach: one Rust interface with one backend per OS,** each the framework that OS uses for its
own thumbnails and players. The backends live in a small crate of their own,
`crates/video-frames`, which `gallery-core` depends on. That keeps the unsafe platform code in one
place, and lets the Windows and macOS code be compile-checked from Linux, which `gallery-core`
cannot be (its bundled SQLite needs a C compiler for the target).

| OS | Backend | Fast path before decoding |
| --- | --- | --- |
| Linux | GStreamer, in-process (`gstreamer-rs`): `uridecodebin` → scale → `appsink`, keyframe seek | freedesktop cache (`~/.cache/thumbnails`), which Folio already reads |
| Windows | Media Foundation (`IMFSourceReader` with keyframe seek and output scaling), through the `windows` crate | Explorer's thumbnail cache (`IShellItemImageFactory`, cache-only flag) |
| macOS | AVFoundation (`AVAssetImageGenerator` with a maximum size and keyframe tolerance), through `objc2` | QuickLook (`QLThumbnailGenerator`), only if it measures faster than decoding |

Why the OS frameworks, not bundled FFmpeg:

- **Fastest on each OS.** They use the GPU decoder when there is one (VideoToolbox on macOS, DXVA
  on Windows, VA-API on Linux when its GStreamer plugin is installed). They can also scale during
  decoding, so a 4K frame is never fully converted on the CPU.
- **Thumbnail and playback agree.** On Linux and macOS the webview plays video through the same
  framework, so a tile with a real frame is a video that will play. A bundled FFmpeg would make
  thumbnails for files the viewer then cannot play.
- **Nothing to ship or license.** Codec patents (H.264, HEVC, AAC) are covered by the OS vendor.
  No extra 10–20 MB per platform, no LGPL relinking obligations, and no copy of a large media
  parser for us to keep patched, since the OS updates its own.
- **Linux costs no new runtime dependency.** WebKitGTK already loads GStreamer for playback.
  Building needs the GStreamer development headers, added to the setup in blueprint §6.1.
- **Flathub works.** The GNOME runtime ships GStreamer, and the standard codec extension covers
  H.264 and HEVC. The first draft's host-thumbnailer approach would not have worked in the
  sandbox.

The cost is three backends instead of one, two of them on systems the human cannot test locally
(section 5).

**Rules shared by every backend:**

- A **separate video queue**, 2 workers by default, so videos never hold up photo thumbnails.
  Like the photo queue it serves on-screen tiles first and drops jobs for tiles scrolled far
  past.
- **One keyframe** near 10% of the duration, capped at 3 s in. If that frame is almost black
  (fade-ins, lens caps), try one later keyframe, never more.
- **Decode straight to the largest bucket needed**, in the decoder when the backend can, and
  never decode audio.
- Results go into **Folio's existing memory and disk thumbnail caches**, keyed by path, size and
  modification time like photos, so a second visit costs about 1 ms per tile.
- Failures are remembered per file version, so a broken file is not retried on every scroll.
- A hard **5 s timeout** per video. A stuck decoder costs one tile, not the queue.

**Targets** (to be measured on each OS in the release build, as `docs/perf.md` does for photos):
first-time thumbnail under 60 ms for 1080p H.264 and under 150 ms for 4K HEVC with hardware
decoding; cached under 5 ms; scrolling a folder of 500 clips stays at the same frame rate as a
folder of 500 photos.

### 4.3 Playback: `media://` learns HTTP Range

Today `media://` reads the whole original into memory, with a 512 MB cap. That is fine for
photos and wrong for video: webviews stream video by asking for byte ranges, and seeking depends
on it. For video files, `media://` will:

- answer `Range: bytes=a-b` with `206 Partial Content`, `Content-Range` and `Accept-Ranges`,
  reading only that slice from disk, in chunks of at most a few MB (the size is tuned per OS in
  the spike);
- never read a whole video into memory, and have no size cap for video;
- keep the same path validation as today (canonical, regular file, supported extension).

Each OS's webview decides what it can play:

| | Linux (WebKitGTK) | Windows (WebView2) | macOS (WKWebView) |
| --- | --- | --- | --- |
| H.264 MP4 / MOV | If GStreamer's libav or openh264 plugin is installed | Yes | Yes |
| HEVC (iPhone default) | If the libav plugin is installed | Only with hardware support and Microsoft's HEVC extension | Yes |
| VP9 / AV1 WebM | Usually | Yes | Recent versions |
| MKV | Depends on the codecs inside | Partly | No |

That is why "can't be played here" with **Open in default app** is part of the first version and
not polish. Folio will not transcode.

**This is the main risk.** Whether each webview streams video smoothly from a custom URI scheme
with Range responses, including seeking, has to be proven in the real window **on each OS**
before anything else is built. The first task is that test (section 6). If it fails on one OS,
the fallback there is serving videos through Tauri's asset protocol, limited to the open folder.
That changes the app's capabilities, so I would come back to you before using it.

### 4.4 Model changes

- `ImageKind` becomes `MediaKind`, with video variants. `FileEntry`, scan, tree, the watcher,
  launch and trash accept both. The DTO's `kind` string gains `mp4`, `mov`, `webm`, `mkv`.
- The UI decides "is this a video" from `kind` alone. Edit, rotate and zoom check it once each.
- Metadata gains `durationMs` and `codec` (absent when unknown). Width and height for video are
  the displayed size after rotation.

## 5. Testing on three systems

The human tests on Ubuntu. Windows and macOS need more than that to be called supported:

- **CI on all three.** Today CI runs on Ubuntu only. Add Windows and macOS runners that build
  and run the Rust tests, including each video backend against real clips. This needs the repo
  on a host with such runners (it has no remote today).
- **Committed test clips.** The project rule is fixtures generated at test time, but there is no
  video encoder available on every OS at test time. Proposal: a script that generates tiny
  synthetic clips (test pattern, 1–2 s, under 100 KB each: H.264 MP4, HEVC MOV, VP9 WebM, MKV,
  portrait-rotated, `moov` at the end, zero date, truncated) is checked in with its output.
  They are not user data and never appear in the app. Header-reader tests still build their
  inputs in code.
- **Hands-on check per OS** before release: grid scrolling, thumbnails, playback and seeking,
  the can't-play state, trash and undo. Added to the platform checklist in `docs/progress.md`,
  next to the existing pinch-zoom items.

## 6. Order of work

1. **Playback test on all three OSes (gate):** Range support in `media://` and a bare `<video>`
   in the viewer, checked in the native window with H.264 MP4, HEVC MOV and VP9 WebM: plays,
   seeks, and memory stays flat on a 2 GB file. Linux first (human), then Windows and macOS.
   Stop and report if one fails.
2. Model: `MediaKind`, scan/tree/watcher/trash/launch accept videos, Show videos setting.
3. MP4/MOV and WebM/MKV header readers, and the metadata cache fields.
4. `VideoFrames` interface, the video queue, caching, timeouts and failure memory, with the
   **Linux GStreamer backend**. Measure against the targets.
5. **Windows** (Media Foundation) and **macOS** (AVFoundation) backends, built and tested on CI
   runners or real machines.
6. Grid: duration badge, placeholder, masonry aspect, rotate/edit skipping.
7. Viewer: playback, keys, can't-play state, info panel rows, freeing the decoder on step.
8. Hover to play in the grid.
9. Docs and contract updates (section 7), measurements in `docs/perf.md`, then a hands-on check
   on each OS.

The exact waves, file ownership and contracts are in [`video-plan.md`](video-plan.md).

## 7. Changes to the blueprint and interaction contract (apply on approval)

`Folio_Implementation_Blueprint_v2.md`:

- §2.2: remove "Video" from "Out of scope for v1" and add a **Video** entry: MP4, M4V, MOV,
  WebM, MKV; thumbnail, duration and playback on Linux, Windows and macOS; no editing.
- §2.5: replace "Video browsing." with "Video editing, trimming, transcoding, or frame export."
- §5.2 / §6.1: GStreamer (Linux), `windows` (Windows) and `objc2` AVFoundation bindings (macOS)
  as platform dependencies, and the GStreamer development packages.
- §9.2 / §9.5: `MediaKind`, and `durationMs` and `codec` in metadata.
- §11.2: Range requests for video, with no whole-file read.
- §12: the video queue, the per-OS frame backends and cache fast paths, and their limits.
- §29 Roadmap: replace "Video thumbnails/playback" with "Video: a custom player bar".

`docs/interaction.md`: video tiles (badge, placeholder), hover to play, R/E skipping videos,
viewer keys for video (Space, Shift+←/→, M), no zoom on video, the can't-play state, Show videos
and Play videos on hover in Settings, and that Folio does not claim video types.

`docs/decisions.md`: OS frameworks instead of bundled FFmpeg (with the measurements above), the
in-house header readers, Range in `media://`, and the committed test clips.

## 8. Decisions for you

| Question | Recommendation |
| --- | --- |
| Do this now, before M4 polish and the All photos speed run (T11)? | Your call. It is independent of both. |
| Thumbnail engine | Each OS's own video framework, in-process; not bundled FFmpeg |
| Formats | MP4, M4V, MOV, WebM, MKV |
| Testing Windows and macOS | CI runners on both (needs a remote with runners) plus a hands-on check on a real machine before release |
| Committed synthetic test clips | Yes, generated by a checked-in script, under 100 KB each |
| Shown by default | Yes, with Settings → Show videos to hide them |
| Opening a video in the viewer | Plays immediately, with sound, remembering volume and mute |
| Hover to play (requested by the human) | 400 ms rest, muted, loops, one at a time, a Settings switch, on by default |
| Player controls | The webview's built-in controls for now; a custom bar later if they look out of place across the three OSes |
| Seek keys | Shift+←/→ (5 s), keeping ←/→ for stepping |
| Register Folio for video types in "Open with" | No |
| View name | Keep "All photos" |

## 9. Not in scope

- Trimming, rotating, muting or any other video edit, and frame export.
- Transcoding, or playing codecs the computer cannot play.
- Sound in hover previews, a filmstrip of frames, subtitles, audio-only files.
- Live Photos / motion photos pairing (a photo and a short clip shown as one item). Worth its own
  proposal later.
