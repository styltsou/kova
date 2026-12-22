
## Viewer: 100 MP (2026-12-02)

Test: `gallery-core::media::tests::hundred_megapixel_image_opens_as_a_bounded_upright_rendition`
(`#[ignore]`; run with `cargo test -p gallery-core --release -- --ignored hundred_megapixel`).

Fixture: a generated 12,500 × 8,000 (100 MP) JPEG with EXIF orientation 6, so the viewer must
also rotate it upright. Release build, one machine (15 GB RAM, Linux).

| Measure | Result |
| --- | --- |
| Cold open (decode, rotate, downscale, encode) | 9.2 s |
| Re-open from the rendition cache | 57 µs |
| Rendition | 5120 × 8000 JPEG, 9.3 MB (long edge capped at 8,000, upright) |
| Peak RSS of the whole test process | 1.43 GB |

Notes and limits:

- The peak figure includes the test generating the 300 MB source image, so the service's own
  peak is lower. It was not measured separately.
- Decoding is serialized (one at a time) and only the last three renditions are cached, which
  bounds memory when stepping through several huge photos. The viewer shows "Loading image…"
  while a rendition is made, and the UI thread is never blocked.
- 9 s cold is slow next to the blueprint's sub-100 ms target for ordinary photos. It is the full
  decode of a 100 MP JPEG plus a software resize. The obvious next step, if this matters, is a
  JPEG decoder with DCT-domain downscaling (decode at 1/2, 1/4 or 1/8 scale), which avoids most
  of that work. Not done: only the correctness and memory bound were in M2's scope.
- Preloading a neighbouring 100 MP photo would start this same decode in the background; the
  single-decode lock means it queues behind the one being viewed.
- Not measured: TIFF of this size, and a real camera file opened through the installed app.

## Making photos appear instantly (2026-12-02)

Harness: `cargo run --release -p gallery-core --example decode -- photo.jpg …` (per-stage timings)
and the existing `bench` example. Fixtures: generated 12, 24 and 100 MP camera-sized JPEGs.

**Where the time went.** For a 24 MP JPEG the full decode took ~150 ms and the thumbnail resize
another ~180 ms: resizing, not decoding, was the larger cost.

**What changed.** JPEGs are now decoded at 1/2, 1/4 or 1/8 scale directly in the DCT domain
(`jpeg-decoder`), choosing the smallest scale whose *both* sides still cover the request, and large
reductions use a fast area-averaging filter. Other formats and unusual JPEGs (CMYK, 16-bit) fall
back to the full decode.

| Measure (release) | Before | After |
| --- | --- | --- |
| 16 × 24 MP thumbnails, cold | 5.28 s (≈ 330 ms each) | 0.51–0.59 s |
| 100 MP viewer rendition, cold | 9.2 s | 1.9 s |
| 100 MP peak RSS (whole test process) | 1.43 GB | 0.65 GB |

The 100 MP rendition now decodes at half scale (6,250 × 4,000) because that still covers the
4,096 px minimum view size; most of the remaining time is re-encoding it.

**Perceived speed in the viewer.** Thumbnails now keep their aspect ratio (shorter side = bucket;
the grid crops them with CSS), so the grid's already-cached thumbnail is shown at full size the
moment the viewer opens. The full image is loaded *and decoded* off screen and swapped in only when
it can be painted, so there is no blank frame and no half-drawn image. Preloaded neighbours are
decoded ahead too. Thumbnail cache format bumped to v2 (old square thumbnails are regenerated).

Metadata is not a bottleneck: about 3 ms per 24 MP file cold, 0.2 ms for 16 cached. An earlier
692 ms reading did not reproduce (47 ms on rerun); it was background build load.

Not measured: the same numbers on the user's machine, and inside the webview (decode of the full
image by WebKit is outside these timings).

## Video, Linux (2026-12-04, task T11)

Release build of `b835488` with a temporary measurement script in the page (not committed). One
machine: 16 threads, Intel Alder Lake graphics, 15 GB RAM, Ubuntu 26.04, GStreamer 1.28.2 with
libav and the bad set. A throwaway profile (its own `XDG_*` folders) and synthetic clips only,
without audio: 1080p H.264 MP4 (60 s), 1080p VP9 WebM (30 s), 4K HEVC MOV (20 s), 1080p H.264
MKV and a rotated 1080p MP4 (both 3 s). Folders were on `tmpfs`, so disk speed is not included.

**Where it ran.** Thumbnail timings ran in the desktop session (scale 2, 512 px bucket). The
screen then locked, so everything else ran in a private headless GNOME Shell
(`gnome-shell --headless`, 1920×1080 at 60 Hz, scale 1, real GPU). **Hover, viewer, scrolling and
memory have not been measured on the real display.** The pointer was simulated with DOM events.

### Thumbnails

Time from asking `thumb://` to a decoded image in the page, one at a time.

| Clip | First time, median (30 files) | Target | From cache |
| --- | --- | --- | --- |
| 1080p H.264 MP4 | 62 ms | under 60 ms: **just over** | about 1 ms |
| 1080p H.264 MKV / rotated MP4 | 62 / 64 ms | | about 1 ms |
| 1080p VP9 WebM | 32 ms | | about 1 ms |
| 4K HEVC MOV | 223 ms | under 150 ms: **missed** | about 1 ms |
| The small test fixtures (320×180 and below) | 14–21 ms (5 files each) | | about 1 ms |

The cache target (under 5 ms) is met for memory and, after a restart, for disk. A five-file run
gave 76 ms for 1080p H.264 and 213 ms for 4K HEVC. The very first request of a fresh profile took
630 ms, which includes GStreamer building its plugin registry.

### Hover preview (five rounds per clip, all started)

| Clip | Pointer move to moving picture | After the 300 ms rest |
| --- | --- | --- |
| 1080p VP9 / MKV / rotated MP4 | 358–362 ms | about 60 ms |
| 1080p H.264 MP4 (60 s) | 441 ms | about 140 ms |
| 4K HEVC | 472 ms | about 170 ms |

The picture appears about 0.05 s into the clip and then plays in real time.

### Viewer: open to first presented frame (five rounds per clip)

| Clip | Median |
| --- | --- |
| 1080p H.264 MKV / rotated MP4 | 150 ms |
| 1080p H.264 MP4 (60 s) | 238 ms (first open of the run: 598 ms) |
| 1080p VP9 | 254 ms |
| 4K HEVC | 291 ms |

### Scrolling: 500 photos and 500 clips

Scripted scrolling of Grid view, one folder of each, from `make-stress-folder.ts` (tiny files, so
this tests the grid and the queues, not decode cost). No visible tile was seen without its image.

| Pass | Photos: fps, p95 frame, frames over 25 ms | Videos |
| --- | --- | --- |
| First time down, 2,000 px/s | 56.6, 32 ms, 34 of 566 | 58.6, 24 ms, 16 of 586 |
| Back up, 2,000 px/s | 60.1, 18 ms, 0 | 60.1, 18 ms, 0 |
| Down again, 4,000 px/s | 60.1, 18 ms, 0 | 60.1, 18 ms, 0 |

The target (videos scroll like photos) is met.

### Memory (PSS, all of Kova's processes)

| State | Total | Native process | Web process |
| --- | --- | --- | --- |
| Folder of 3 photos, idle | 290 MB | 93 MB | 173 MB |
| Folder of the 5 clips, thumbnails from disk cache | 277 MB | 85 MB | 165 MB |
| Same folder, thumbnails just made | 699 MB | **495 MB** | 180 MB |
| Previewing the 4K clip (peak 946 MB) | 872 MB | 475 MB | 368 MB |
| 15 s after leaving that one preview | 712 MB | 476 MB | 217 MB |
| Viewer on the 4K clip (peak 1,005 MB) | 969 MB | 475 MB | 475 MB |

Two open problems:

1. **Making video thumbnails leaves the native process large** (fixed the same day, "Memory
   after thumbnails" below). It reached 740 MB at most over
   150 clips and did not keep growing, but it does not give the memory back. With
   `MALLOC_ARENA_MAX=2` and `MALLOC_MMAP_THRESHOLD_=131072` it ended at 196 MB instead of 641 MB
   (peak 589 MB), with first-time thumbnails about 10–20 % slower. So most of it is freed memory
   the allocator keeps. Releasing it after the video queue empties is the likely fix (not tried).
2. **The web process kept growing with repeated hover previews** (fixed the same day, below).
   Idle, 15 s after each block of 40 previews over the five clips: 176 MB at the start, then 343,
   399, 596 and 744 MB. No plateau within 160 previews.

### Hover preview memory, fixed (2026-12-04)

Cause: GStreamer 1.28.0–1.28.2 never frees the buffer pool made for each video decoded on the
processor; one `video-dmabuf-pool` thread was left per preview. This machine has no hardware
video decoding in GStreamer, so every preview was affected. Kova now preloads a small library
that switches off that upload path (`docs/decisions.md`). Headless session, same clips.

| Web process after | 0 | 40 | 80 | 120 | 160 previews |
| --- | --- | --- | --- | --- | --- |
| Kova before | 176 | 343 | 399 | 596 | 744 MB |
| Kova with the workaround | 169 | 285 | 340 | 385 | 378 MB |

No pool threads were left over. A longer run in a bare WebKitGTK test page with the same library
read 86, 198, 251, 268 and 274 MB after 0, 80, 160, 240 and 320 previews: growth slows to almost
nothing.

What it costs, against no workaround:

- Playback in the test page: the same frame rates and dropped frames, processor use within the
  run-to-run spread. Colours and rotation look the same in screenshots.
- Kova, hover to moving picture: 359–490 ms (before 358–472).
- Kova, viewer first frame, 20 opens per clip, on and off in turn: 1 to 14 ms slower with it.

The rejected alternative, `WEBKIT_GST_DISABLE_GL_SINK=1`, ended lower (194 MB after 160 previews
in the test page, against 290) but used 126 % of a core for 4K HEVC playback instead of 75 %.

### Memory after thumbnails (2026-12-04)

Causes: libav's video decoders threaded across frames, holding one picture per core; glibc then
kept the freed buffers. Changes in `docs/decisions.md`. Headless session, 1920×1080 at scale 1
(256 px bucket), same machine, both builds measured one after the other. PSS.

| App state | Before: total / native | After: total / native |
| --- | --- | --- |
| Idle on 3 photos | 274 / 84 MB | 262 / 72 MB |
| Browsing a folder of 150 clips, peak | 1,486 / 1,192 MB | **619 / 319 MB** |
| 20 s after that | 1,265 / 985 MB | **393 / 113 MB** |
| 5 clips, thumbnails just made | 694 / 498 MB | **305 / 109 MB** |
| Previewing the 4K clip | 864 / 487 MB | 477 / 98 MB |
| Viewer on the 4K clip | 970 / 486 MB | 578 / 98 MB |
| Browsing 5,000 photos (1600×1200), peak | 551 / 164 MB | 536 / 148 MB |
| 20 s after that | 482 / 162 MB | 447 / 130 MB |

Speed:

| | Before | After |
| --- | --- | --- |
| 4K HEVC first thumbnail, in the app, one at a time, median of 30 | 340 ms | 242 ms |
| 1080p H.264 MP4 / MKV / rotated | 120 / 119 / 115 ms | 106 / 107 / 104 ms |
| 1080p VP9 (not a libav decoder) | 80 ms | 86 ms |
| Scrolling through the 150 clips until all are shown | 10.8 s | 7.9 s |
| Scrolling through the 5,000 photos until all are shown | 36.2 s | 38.2 s |

The absolute thumbnail times are higher than T11's, which ran in the desktop session with a
512 px bucket and no memory sampling; compare only within this table.

A probe of `ThumbnailService` alone, with every worker busy:

| | Time | Peak | Settled |
| --- | --- | --- | --- |
| 150 clips, before | 15.6 s | 1,495 MB | 1,320 MB |
| 150 clips, after | 10.6 s | 280 MB | 53 MB |
| 120 photos of 24 MP, before | 4.5 s | 159 MB | 159 MB |
| 120 photos of 24 MP, after | 4.5–4.9 s | 87 MB | 13 MB |

Single thumbnails for the five synthetic clips were byte-identical before and after. Handing
memory back took under 1 ms. Hover and viewer timings were not re-measured, and nothing here was
measured on the real display.

Still large: the web process, about 170 MB idle, 300 MB after browsing 5,000 photos and 370 MB
after playing 4K video.

### Thumbnail memory cache, 150 MB against 48 MB (2026-12-04)

Headless session, 5,000 photos of 1600×1200, large thumbnails (512 px bucket, median 39 KB, 198 MB
for all), scrolled down and then back up. Three runs of each size, order changed between runs.
PSS, all of Kova's processes.

| | 150 MB | 48 MB |
| --- | --- | --- |
| Peak while generating (down) | 687–697 MB | 593–605 MB |
| Peak scrolling back up | 723–755 MB | 664–679 MB |
| 20 s after | 600–603 MB | 532–552 MB |
| of which the native process | 269 MB | 171–181 MB |
| of which the web process | 312–316 MB | 342–360 MB |

The web process ended 30–60 MB higher with the smaller cache in all three runs; the difference is
in its anonymous memory and the cause is not known. Scrolling back up showed no waiting in either
(46 s of scripted steps, median wait 0 ms). The time to generate on the way down varied from 62 to
117 s between runs and says nothing about the cache.

One lookup in `ThumbnailService`, median / 99th percentile, 500 files:

| | Time |
| --- | --- |
| From the memory cache | 7–8 / 11–18 µs |
| Dropped from memory, file still cached by the system | 14–23 / 24–43 µs |
| Dropped, file read from the SSD (ext4) | 0.19–0.20 / 0.43–0.44 ms |

Spinning and network disks were not measured.

### Interface freeze with GPU painting threads (2026-12-04)

Scenario, headless session: a folder of 40 photos of 24 MP and 1,500 smaller ones; large
thumbnails; scroll to the end and back; then step forward 29 and back 19 photos in the viewer.

| WebKit painting | Runs that froze |
| --- | --- |
| Default (two GPU threads) | 9 of 12, including the build from before today |
| One GPU thread | 0 of 2 |
| No GPU threads (Kova's setting now) | 0 of 7 |
| Processor rendering | 0 of 3 |

Cost of no GPU painting threads, against the default:

- 500-photo folder, 3 runs each: 56.8 against 56.5 fps on the first pass down, 60 fps on the
  others. Video opening, 4 runs each, medians per clip within 12 ms; the 90th percentile was higher
  for the 4K clip (483 against 342 ms) and the rotated one, lower for 1080p H.264.
- 1,540-item folder, 4 runs each: first pass down 32 against 35 fps, back up 46 against 52 fps,
  fast pass down 48 fps both. The web process used less processor time (86–91 against 107–122 s for
  the whole scroll run, 2 runs each with memory sampling).

Not measured on the real display, and not on other graphics hardware.

### Web process memory (2026-12-04)

The same scenario with Kova's painting setting, PSS of the web process. "Base" is today's code;
each variant was run twice.

| | Idle | After browsing | Viewer, peak | Viewer, resting | 20 s and 70 s after closing |
| --- | --- | --- | --- | --- | --- |
| Base | 226–234 | 288–291 | 958–1,057 | 375–377 | 296–297 |
| WebKit cache model "document viewer" | 206–234 | 225–229 | **2,062–2,320** | 984–1,292 | 789–1,290, then 315–335 |
| One neighbour preloaded each way | 217–231 | 290–292 | 860 | 373–379 | 292–298 |
| Both | 230–233 | 226 | 1,587–1,768 | 621 | 620–621 |

The idle figure is for a first screen of 24 MP photos' thumbnails; with 3 small photos it is about
170 MB, of which about 80 MB is shared libraries. The viewer's peak is mostly decoded pictures: a
24 MP photo is about 96 MB decoded.

| Viewer step, median ms | Two neighbours (now) | One neighbour |
| --- | --- | --- |
| After looking at a photo for a second | 115–229 | 44–46 |
| Flicking, 120 ms apart | 24–33 | 69–77 |

Rejected: the "document viewer" cache model saves about 60 MB after browsing and doubles the
viewer's peak. Not changed: the preload distance, which the blueprint and `docs/interaction.md` set
to two.

### Viewer preload distance: none, one or two (2026-12-04)

40 JPEGs in one folder, headless session, 2 runs per row. Milliseconds from the arrow key until the
sharp photo is painted, median (90th percentile). "Flicking" steps back 15 photos, 120 ms apart.

| Photos | Preloaded each way | After 3 s | After 1 s | Flicking | Web process peak, MB |
| --- | --- | --- | --- | --- | --- |
| 24 MP | none | 343 (375) | 311 (358) | 313 (345) | 606-610 |
| 24 MP | one | 165 (197) | 135 (165) | 135 (177) | 789-791 |
| 24 MP | two (now) | 311 (343) | 310 (327) | 146 (310) | 896-899 |
| 12 MP | none | 164 (242) | 100 (182) | 88 (104) | 505-511 |
| 12 MP | one | 66 (98) | 51 (54) | 56 (57) | 601-602 |
| 12 MP | two (now) | 115 (131) | 100 (116) | 56 (90) | 646-648 |

When stepping at an unhurried pace, two neighbours are about as slow as none (24 MP) or sit between
none and one (12 MP). Likely, but not confirmed: WebKit does not keep five large photos decoded and
decodes the next one again. These flicking figures are better for one neighbour than the earlier
ones above, which were taken after browsing a large folder; that difference is not explained.

## Video thumbnails: seeking before the preroll (2026-12-05)

The Linux backend decoded the first frame of a file to preroll and only then sought. It now seeks
while the video decoder still holds its first compressed picture (`docs/decisions.md`). Synthetic
clips without audio, made again to T11's description, on `tmpfs`, T11 machine. Bucket 256, one at a
time, first visit, 30 files per clip (5 for the small fixtures); each figure is the median of three
rounds' medians, old and new release builds alternated.

**On mains power**, in the app, from asking `thumb://` to a decoded image in the page (private
headless GNOME Shell, 1920×1080 at scale 1, temporary measurement script, not committed):

| Clip | Before | After | Target |
| --- | --- | --- | --- |
| 4K HEVC MOV | 169 ms | 126 ms | under 150 ms: **met** |
| 1080p H.264 MP4 | 60 ms | 44 ms | under 60 ms: **met** |
| 1080p H.264 MKV / rotated MP4 | 57 / 58 ms | 41 / 42 ms | |
| 1080p VP9 WebM | 40 ms | 33 ms | |
| The small test fixtures (320×180 and below) | 23–27 ms | 24–28 ms | |

The three 4K rounds read 150–184 ms before and 117–128 ms after. From cache: about 2 ms in both.
"After" here is the build without the end-of-stream rule below, which does not touch these clips.
With it, `ThumbnailService` alone read 203 → 108 ms for 4K HEVC and 60 → 39 ms for 1080p H.264 MP4,
with other programs loading the machine.

**On battery** (`powersave`), the same in-app measurement misses both targets: 4K HEVC 317 → 235 ms,
1080p H.264 121 → 95 ms, VP9 94 → 79 ms. `ThumbnailService` alone: 288 → 209 ms and 101 → 77 ms.

**Clips that end right after the keyframe** (fewer pictures left than the decoder holds back) are
decoded twice. `ThumbnailService`, mains: a one-frame 4K clip 80 → 102 ms, a 4K clip cut off after
its keyframe 121 → 199 ms.

**A crash, found and fixed the same day.** On such clips the first version of the early seek let the
end of the stream reach the sought decoder, and cancelling then could segfault inside
`libgstlibav.so` (GStreamer 1.28.2). Cancel stress, 600 decodes a run, on a one-frame 4K clip and
one with a keyframe last: that version crashed in 5 of 10 runs, the original code in none of 10. With
the end stopped at the decoder: no crash in 8 runs on those and a cut-off clip, 6 runs on ordinary
clips and 5 across all the awkward files (12,300 decodes).

**Draining the decoder after the keyframe: tried, rejected.** H.264 and HEVC decoders put out the
first picture only after taking in three. Forcing it out gained about 10 ms at 4K on mains (97–106
→ 87–96 ms in `ThumbnailService`), decoded interlaced MP4 twice, and crashed in the same place in
5 of 14 cancel-stress runs on ordinary clips. Not in the code.

**Same frames as before.** Original and new backend, ten seek targets and two sizes each, over the
clips above, the committed fixtures and awkward synthetic files (truncated, no index, fragmented,
trimmed, alpha, audio longer or shorter than the video, video starting late, two video tracks,
subtitles, AV1, VP8, MPEG-2, MPEG-4, MJPEG, ProRes, interlaced, open GOP, intra refresh, deep and no
frame reordering, rotations, non-square pixels, randomly damaged bytes): 2,640 results. The same
ones succeed and fail, with the same messages. Pixels differ only in damaged files, where a keyframe
cannot be decoded whole: the original filled the gap with what was left of the first frame, the new
code shows plain green there, not always byte for byte the same between runs.

**Cancel and memory.** Cancel latency matched the original's across the awkward files; both take up
to about 470 ms on a clip whose video starts after its sound. 3,200 decodes eight at a time took the
same time and threads as before, and 20,000 sequential seeking decodes left the process at about
66 MB with no upward trend (both measured before the end-of-stream rule).

Not measured: the real display, the 512 px bucket, and in-app memory.

## Video decoding on the human's laptop (2026-12-09)

i7-1260P (16 threads), Intel Alder Lake graphics, GStreamer 1.28.2, WebKitGTK 2.52.6, Wayland.
Synthetic 4:2:0 clips (noise, so harder to decode than real footage), decoded as fast as possible
with `gst-launch-1.0 … decodebin ! fakesink sync=false`; processor time is user plus system.

| Clip | Software decoder | VA-API (`intel-media-va-driver-non-free`) |
| --- | --- | --- |
| 1080p H.264, 10 s, 13 Mb/s | 1.3 s | 0.35 s |
| 4K H.264, 5 s, 38 Mb/s | 2.5 s | 0.9 s |
| 4K HEVC, 5 s, ~100 Mb/s | 31 s (about six cores in real time) | 0.5 s |

Before the driver was installed `gst-inspect-1.0 va` listed no elements, so all playback was on the
processor. After it, opening a 4K H.264 clip in the installed Kova (throwaway profile,
`GST_DEBUG=GST_ELEMENT_FACTORY:4`) created `vah264dec` and `webkitglvideosink` in the web process;
the native process created `avdec_h264` for the thumbnail, as designed. An H.264 4:4:4 clip still
decodes in software: Intel's decoder does not take that profile.

Not measured: hover and viewer timings, and scrolling, on the real display after the change.

## Hover previews froze the page: the `loop` attribute (2026-12-09)

The human reported Kova freezing after hovering one or two videos, with hardware decoding on. A
stand-alone page in WebKitGTK 2.52.6 (Python GTK, Kova's environment variables and udmabuf shim,
clips served over loopback HTTP with ranges) ran the hover preview's lifecycle: a muted `<video
preload=auto loop>` created 100 ms in, `play()` at 300 ms, held 2 s, then `pause()`, source removed,
`load()`. A 10 ms timer measured how long the page's main thread was blocked. Runs on a private
headless GNOME Shell except the first few.

- Synthetic 10 s clips: no stall. The human's own folder of 34 phone clips (H.264, 720p–1080p,
  4 s to 4 min): teardown blocked the main thread for 2.1 s at the median and **52 s** at worst,
  the same per file every run (a 13 s clip 6.6 s, a 36 s clip 16.5 s, a 4 min clip 52 s; clips of
  about 4 s none). The main thread slept on a futex all along; GStreamer's log shows the source only
  unlocked for a seek at the end of it.
- Software decoding instead of VA-API, and no udmabuf shim: identical stalls. Not the cause.
- Teardown by `pause()` alone, by `src = ""`, `preload=metadata` or `preload=none`: identical. The
  blocking call is `pause()` itself.
- **Without `loop`: 13–15 ms.** Looping by hand (on `ended`, `currentTime = 0` and `play()`):
  short clips looped as before (13–15 ms for the restart, no stall while playing), teardown
  8–15 ms on short and long clips.

Fixed in `HoverPreview.tsx`: no `loop` attribute, a manual loop instead. The viewer never looped.
Not measured: the fix inside Kova itself on the real display (the stand-alone page uses the same
engine and settings).

## Seeking, the spinner and hover flicker, read off the screen (2026-12-09)

The human reported, with hardware decoding on: glitches while seeking, a spinner stuck over the
video, and flicker in hover previews. A stand-alone WebKitGTK 2.52.6 page (Kova's environment and
player logic, `GDK_SCALE=2`) ran on a private headless GNOME Shell. Mutter's ScreenCast API with
`pipewiresrc` recorded the video's area, and the frame number was read off each recorded picture:
one of the human's clips (716×1080, 60 fps, keyframes every 4.2 s, H.264 High) re-encoded with its
frame number drawn as blocks, same size, rate, keyframe spacing and bitrate. A `<canvas>` copy is no
use for this: with the VA decoder it keeps returning the same stale picture, and `requestVideoFrameCallback`
reports the asked-for time, not the frame shown.

- **Dragging the scrubber of a playing video** (70 steps over 1.75 s, a 400 ms rest halfway):
  hardware decoder, every seek showed a fully black picture between frames (19–22 per drag), and
  after the rest the picture had played on and jumped back 0.3 s. Paused for the drag: 2–3
  unreadable pictures in the whole run (start and end), no jump back. `fastSeek` or exact seeks:
  the same.
- **Clicks on the bar while playing:** clean on the hardware decoder.
- **Spinner:** in every run on both decoders, `waiting` came during the seeks and then no `playing`
  or `canplay`; readyState stayed 2 while the video played. Kova's spinner was up 3–10 s per run.
  Once (one run of about twenty) the 60 fps clip really did stop after a drag, `stalled` 2 s later.
- **Software decoding with the udmabuf shim:** after every seek, frames from about 0.2 s earlier
  were mixed into playback for as long as it was recorded (45–50 jumps back per run, e.g. 8.02,
  7.82, 8.07, 8.10, 7.87 …). Without the shim: clean. With the shim and
  `WEBKIT_GST_DMABUF_SINK_DISABLED=1`: still mixed. With `WEBKIT_GST_DISABLE_GL_SINK=1` instead of
  the shim (which also stops the 1.28.0–1.28.2 leak): clean on both decoders. The hardware decoder
  is clean with the shim.
- **Cost of `WEBKIT_GST_DISABLE_GL_SINK=1`** (web process, % of one core, 6 s of playback; synthetic
  low-detail clips, so decoding is cheap and the sink's copy dominates):

  | | 4K HEVC | 1080p H.264 | 716×1080 60 fps |
  |---|---|---|---|
  | VA, shim (as shipped) | 10 | 10 | 14 |
  | VA, GL sink off | 111 | 42 | 41 |
  | software, shim | 55 | 25 | 35 |
  | software, GL sink off | 130 | 41 | 46 |

- **Hover flicker: not reproduced.** Eight Kova-like hovers each (fade-in, manual loop, a glass
  pill updated every second, a progress line every frame, 2× scale) on the synthetic clip and on
  the human's clip, hardware decoder: every frame in order, none blank. WebKit bug 253807
  ("VA+DMABuf videos flicker", frames from ±2 s) was still reported on 2.52.1 with Intel graphics in
  2026-04 and may need the real display's timing.
- All 34 videos in the human's test folder are 8-bit 4:2:0 H.264, which the VA decoder takes, so on
  that machine the shim's software-path problem does not arise.

## The leak workaround per machine, checked (2026-12-10)

- Kova's debug build started on the hidden display with empty settings folders: with the VA decoder
  its web process got `LD_PRELOAD=…/kova-udmabuf-off.so`; with the VA decoders ranked out
  (`GST_PLUGIN_FEATURE_RANK=vah264dec:NONE,…`) it got `WEBKIT_GST_DISABLE_GL_SINK=1` and no shim.
- Six looping hover previews each on software decoding, recorded as above: with the shim, 4 jumps
  back, 4 skips and 4 blank pictures around the loops; with the GL sink off instead, none.
- The question itself: GStreamer starts in 8.7 ms with a current registry and adds no thread;
  `fork`, the start and the 2 ms polling make it about 10 ms. Not measured on a machine whose
  registry has to be rebuilt.

## Judder after a seek: the audio sink's clock (2026-12-22)

The human reported video lagging after clicking on the progress bar, mostly where the buffered range
had not reached yet. Release build of `2d234f2` on the hidden display (private headless GNOME Shell,
its own D-Bus, empty settings folders), driven and measured inside Kova's page through WebKit's remote
inspector (`WEBKIT_INSPECTOR_HTTP_SERVER`). Playback speed is media time over wall time per second;
frames are `requestVideoFrameCallback` calls.

- **Seeking itself is fine.** On three of the human's files (H.264, 720p30 832 MB and a 1072×1904
  phone clip, both with their index at the end or the start, and the 442 MB OBS recording) copied to
  the SSD and evicted from the page cache, with no audio output: a seek past the buffered range took
  117–261 ms, then 24/30/60 fps at exactly 1.00× with nothing dropped. Inside the buffered range a
  seek takes 20–300 ms, depending on how far it lands from the previous keyframe (5–10 ms on one).
- **WebKit's copy of the file** (`/var/tmp/WebKit-Media-*`, the buffered range) runs at
  170–340 MB/s here; Kova's server alone serves 2.5 GB/s. Throttled to 40 MB/s in a stand-alone page,
  a seek past the copy froze playback for over 10 s, and nothing like that without the copy. The copy
  cannot be turned off from the page: a `loop` attribute skips it, but the next `play()` brings it
  back. Not the cause on this machine; it would be on slow storage.
- **The cause: `pulsesink`.** With a sound output (synthetic clips with silent soundtracks, so
  nothing was audible), every seek was followed by about 3 s at 0.96–0.97× and 55–58 fps, then
  about 2 s at 1.03–1.04×, settling after about 7 s. The same in a stand-alone WebKit page, and not
  with a clip that has no soundtrack or with no reachable sound server. WebKit's audio sink was
  `pulsesink` (PipeWire's PulseAudio server). With `GST_PLUGIN_FEATURE_RANK=pipewiresink:MAX` it
  became PipeWire's own `pipewiresink`: 1.00× and 59–61 fps after every seek.

| After a seek, per second | 1 | 2 | 3 | 4 | 5 | 6 |
| --- | --- | --- | --- | --- | --- | --- |
| `pulsesink` | 0.96× | 0.97× | 0.97× | 1.01× | 1.04× | 0.99× |
| `pipewiresink` | 1.00× | 1.00× | 1.00× | 1.00× | 1.00× | 1.00× |

**`pipewiresink` checked for regressions** (19 kHz tone at −29 dBFS, routed only to a temporary
null sink and recorded from its monitor): volume 1 gave −29.0 dBFS, muted and volume 0 digital
silence, volume 0.25 −41.1 dBFS (−12 dB), paused silence. Teardown 26 ms. With PipeWire unreachable
(`PIPEWIRE_REMOTE` pointing nowhere) the sound went through `pulsesink` at full level. Eight
hover-like muted videos created, played and torn down: starts 71–91 ms, teardowns 9–18 ms, main
thread blocked at most 28 ms (`pulsesink`: 86–107 ms, 15–22 ms, 32 ms); no stream left behind.

Not measured: the real display, real speakers or headphones (Bluetooth adds latency and may differ),
and the human's clips with their sound on (their sound was blocked throughout, and no frame of them
was looked at).

## Floating glass (2026-12-22)

The floating glass was reworked (`src/lib/glass.ts`): blur 12 → 20 px, saturation 1.5 → 1.8, a
backdrop brightness of 1.04 (0.85 in dark mode), a fill of 50% instead of 60% (55% in dark mode)
and a grain image. Measured in the release build on the hidden display (1600×1000 virtual monitor,
window 1280×856), against the previous build:

- **Text contrast** of the controls' text colour against the median of the fill behind it, worst
  case over five generated pictures (near-white, black, busy fractal, colour bars, vivid
  gradient), each control half over the photo and half over the canvas:

  | Control | Light, old | Light, new | Dark, old | Dark, new |
  |---|---|---|---|---|
  | Zoom island | 5.5 | 4.6 | 5.5 | 4.9 |
  | Back button | 9.4 | 8.7 | 10.9 | 10.1 |
  | Next arrow | 8.8 | 8.2 | 10.3 | 10.1 |

  A first try at 50% in dark mode with brightness 0.9 gave 4.2 on the island over the colour bars,
  below 4.5, so the dark fill went to 55% and the brightness to 0.85.
- **Playback** of a 1080p60 clip with the player bar, back and arrow buttons showing (pointer
  movement kept them up), 6 s from a fresh start each, three runs per build: 0 dropped of 360
  decoded frames and 59.5–60.2 fps in both builds, both themes. The larger blur did not cost frames
  on this machine (Intel Alder Lake, VA-API).
- Not measured: a 4K clip, the rail (off in these runs), slower GPUs, HiDPI.
- **Folder cards** (front blur 6 → 10 px, same saturation, brightness and grain): a folder of 36
  folders (30 cards mounted), scrolled 12 px per frame for 5 s, several runs per build and theme:
  59.4–60.2 fps, 95th percentile frame 18–21 ms, in both builds. One run in about four, in both
  builds, had a single ~8.6 s gap in frame callbacks on the run after the page's theme class was
  switched; it is the same with the old glass, so not the glass. Whether it happens outside the
  hidden display, or with the app's own theme switch, was not checked.

