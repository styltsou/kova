# Color T1 results: palette extraction

Date: 2026-12-12. Proposal: [color.md](color.md). **T1 is a gate:** no caching, info panel or
search work until the human has reviewed these palettes and timings.

## What was built

- `crates/gallery-core/src/color/`: OKLab conversion (`oklab.rs`), deterministic K-means and
  X-means (`cluster.rs`), and palette extraction with snapping (`palette.rs`), ported from mnemee's
  `services/image-palette` (extraction version 2). No new dependencies.
- `thumbs::photo_thumbnail_image`: the thumbnail's pixels before encoding, which the thumbnail
  renderer now uses too. Palettes are computed from the 512 px bucket.
- `crates/gallery-core/examples/palette_report.rs`: palettes and timings for a folder of photos,
  as an HTML page and a Markdown table. It only reads the photos.
- 18 tests. mnemee's extractor had none to port, so they are new: published OKLab values and round
  trips, X-means behaviour, coverage of flat colors, a small accent surviving, snapped colors being
  real pixels, alpha, ordering and bounds, sample-count stability, and the cached-thumbnail shift.

Default options: 4,000 coverage samples, 5,333 accent samples (from up to 65,536 candidates),
24,000 measurement samples, snapping to the nearest pixel.

## Corpus

No personal photos. Nine stock photos from the Kova website (JPEG, 0.4–1.5 MP), three images from
other project sites (WebP), and four 12 MP images: three generated (a noisy gradient, flat blocks, a
small red patch on gray) and one stock photo upscaled to 12 MP for decode timing. mnemee's own
TypeScript extractor ran on the same files for comparison.

## Timings

One thread, release build, median of five runs, on the human's 16-core Linux machine.

| Photo | Size | Thumbnail pixels | Kova default | mnemee counts (Rust) | mnemee (TypeScript) |
|---|---|---|---|---|---|
| coast.jpg | 1000×1505 | 41.5 ms | 6.6 ms | 26.8 ms | 184 ms |
| desert.jpg | 1100×729 | 20.4 ms | 5.9 ms | 23.2 ms | 172 ms |
| dunes.jpg | 800×534 | 14.1 ms | 5.6 ms | 18.4 ms | 109 ms |
| forest.jpg | 1000×666 | 25.6 ms | 7.9 ms | 26.4 ms | 185 ms |
| glade-autumn.webp | 768×512 | 12.6 ms | 6.6 ms | 24.8 ms | 159 ms |
| glade-spring.webp | 768×512 | 13.2 ms | 7.5 ms | 28.0 ms | 169 ms |
| lake.jpg | 1000×667 | 19.2 ms | 6.0 ms | 23.1 ms | 144 ms |
| leaf.webp | 373×560 | 7.6 ms | 6.3 ms | 22.5 ms | 175 ms |
| mountains.jpg | 1200×800 | 26.7 ms | 6.6 ms | 26.5 ms | 178 ms |
| mountains, upscaled | 4032×3024 | 42.2 ms | 6.8 ms | 24.1 ms | 180 ms |
| night.jpg | 1000×667 | 17.7 ms | 6.5 ms | 27.7 ms | 202 ms |
| ocean.jpg | 1100×733 | 17.3 ms | 6.7 ms | 25.3 ms | 189 ms |
| snow.jpg | 800×533 | 16.0 ms | 5.2 ms | 19.1 ms | 178 ms |
| wildflowers.jpg | 1000×667 | 17.6 ms | 6.8 ms | 24.6 ms | 197 ms |
| synthetic blocks | 4032×3024 | 17.7 ms | 4.6 ms | 16.1 ms | 197 ms |
| synthetic noisy gradient | 4032×3024 | 87.9 ms | 6.6 ms | 25.9 ms | 251 ms |
| synthetic small accent | 4032×3024 | 38.2 ms | 3.3 ms | 12.2 ms | 150 ms |

"Thumbnail pixels" is decoding, orienting and scaling. Thumbnail generation already pays it; a
palette computed later from a cached thumbnail pays a 512 px decode instead. The mnemee TypeScript
column includes its own decoding with sharp.

**Cost against AI Search:** extraction takes 3–8 ms per photo, against about 110 ms for SigLIP 2
inference (`local-retrieval/t1-results.md`), plus the hash and decode that AI Search also pays. A
palette costs about a fifteenth of an embedding, and close to nothing on top of a thumbnail that is
being made anyway. That supports palettes for every photo (proposal section 3).

## Findings

### 1. Fewer samples: same palettes, 3–4× faster in Rust

The largest distance from a broad color (over 5 % coverage) of mnemee's sample counts to the nearest
color at Kova's counts is at most 0.044 in OKLab, and at most 0.004 on half the corpus. Doubling to
8,000 samples does not reduce it (also up to 0.044), so the remaining difference is not sampling
noise. It comes from finding 2. For scale, a 5-step change of red on mid gray is 0.007. Search
tolerates far more (Gaussian σ 0.075, matches up to 0.12). The defaults stay at 4,000.

In TypeScript the reduction was 16×; in Rust it is 3–4×. The TypeScript port's per-split array
filtering likely made large sample counts disproportionately slow there (not profiled).

### 2. X-means always uses every cluster on real photos

mnemee's code says each split must improve the Bayesian information criterion, "which prevents the
palette from adding visually redundant colours". On real photos it does not: splitting a noisy
color region always halves its error, which outweighs the penalty, so X-means fills all six (and
four) clusters. A test now records this. Redundancy is in fact bounded by the merge step (colors
within 0.04 become one) and the coverage floor.

Visible effect: a large smooth region, such as a sky, can appear as two neighbouring shades, and
where the region is cut is unstable. That is the drift in finding 1. Both mnemee and Kova
behave this way. For search it does no harm; for display it is a question for the review.

### 3. Snapping: nearest is faithful, vivid is punchier

Distance from each cluster mean to its snapped color, over the whole corpus:

| Mode | Median | 90th percentile | Largest |
|---|---|---|---|
| Nearest pixel (default) | 0.002 | 0.009 | 0.056 |
| Most vivid pixel within 0.03 | 0.029 | 0.030 | 0.056 |

On natural photos a cluster's mean is almost always very close to a real pixel already, so
nearest-pixel snapping guarantees a real color without visibly changing the palette. The muddy
averages the proposal worried about appear only on the generated noisy gradient, where one mean lies
0.056 from any pixel. **Vivid** moves nearly every color by its full radius toward saturation: the
palettes look richer, but each swatch is about four 5-step changes away from the area it
represents. **Decided at the review (2026-12-12): nearest.**

### 4. Fresh pixels versus the cached thumbnail differ by up to 0.067

The same thumbnail's palette, computed before and after JPEG encoding (quality 82), differs by up
to 0.067 on real photos (wildflowers, coast, night), again through finding 2. This is within
search tolerance, but a swatch would not be byte-identical across paths. **For T2:** always compute
the palette from the *decoded* thumbnail. The thumbnail worker decodes its own just-encoded bytes
(a 512 px JPEG decode: a few ms, not yet measured), so every path (worker, info panel, search filling) gives the identical palette.

### 5. The smoothed thumbnail adds faint edge colors on hard synthetic edges

mnemee sampled accents from a nearest-neighbour resize; Kova uses the thumbnail's smooth resize.
On the generated images, blended pixels along hard edges become accents: the flat blocks gain a
maroon at 1.3 %, and the small red patch gains two fringe reds at under 0.1 %. **None of the real
photos has an accent under 0.1 % coverage.** A minimum accent coverage (for example 0.05 %) would
remove the fringes; it is not added, pending real photos with fine vivid detail.

### 6. Color management: no evidence yet

Every JPEG in the corpus carries an sRGB profile, so the gap in proposal section 6 neither showed
nor was ruled out. It needs phone photos (Display P3).

## Not covered

- Real personal photos, full-resolution camera and phone files, HEIC, and Display P3 profiles. Run
  the report on a folder of the human's choosing (it only reads):

  ```bash
  cargo run --release -p gallery-core --example palette_report -- ~/Pictures/some-folder /tmp/palettes.html
  ```

- Timings with other work running, and on Windows and macOS.
- The mnemee comparison script ran outside the repository: it imports mnemee's extractor directly.
  The report runs without it.

## For the review

1. **Snapping:** decided 2026-12-12, nearest pixel (faithful). Vivid stays only as a report variant.
2. **Two shades of one region** (finding 2): acceptable in the info panel, or should display merge
   more aggressively than search? A wider merge for the top six only would keep the round trip,
   since displayed colors would still be stored colors.
3. **Fringe accents** (finding 5): leave, or add a minimum accent coverage?
4. Whether to check a folder of real photos before T2.

## Checks

- `cargo fmt --check`, `cargo clippy --all-targets --workspace -D warnings`: pass.
- `cargo test --workspace`: pass (gallery-core 352 passed, 4 ignored; all crates pass).
- `bun run typecheck`, `bun run lint`, `bun run build`: pass.
- `bun run test`: 583 of 584 passed in each of two runs, with a *different* integration test timing
  out each time (a search test at 2.9 s, a move test at 8.3 s). The search file passed 23 of 23 when
  run alone. The frontend is untouched by T1. Another agent's uncommitted viewer work shares this
  checkout and the machine was under load, which fits timeouts.
