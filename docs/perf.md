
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
