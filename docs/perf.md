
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

1. **Making video thumbnails leaves the native process large.** It reached 740 MB at most over
   150 clips and did not keep growing, but it does not give the memory back. With
   `MALLOC_ARENA_MAX=2` and `MALLOC_MMAP_THRESHOLD_=131072` it ended at 196 MB instead of 641 MB
   (peak 589 MB), with first-time thumbnails about 10–20 % slower. So most of it is freed memory
   the allocator keeps. Releasing it after the video queue empties is the likely fix (not tried).
2. **The web process keeps growing with repeated hover previews.** Idle, 15 s after each block of
   40 previews over the five clips: 176 MB at the start, then 343, 399, 596 and 744 MB. No plateau
   within 160 previews. The cause is not known; seen only in the headless session.
