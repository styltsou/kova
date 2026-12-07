# T1 — Inference feasibility results

Status: **complete and reviewed** (2026-12-07). Decision: interchangeable models from a short
tested list. Ship **Fast** (SigLIP 2 base) first and add **Best quality** (EmbeddingGemma 2) once
installation and switching work. See the PRD, §2.2.

Spike code: [`spikes/embedding-t1/`](../../../spikes/embedding-t1/), outside the Cargo workspace, not
shipped. Model files are not in the repository.

## 1. What was tested

| Item              | Value                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| Model             | EmbeddingGemma 2, ONNX export `onnx-community/embeddinggemma-2-ONNX`, revision `daa72c5` (Apache-2.0)      |
| Components        | Text model + vision encoder only; the audio encoder is never downloaded                                   |
| Variants          | 8-bit (`quantized`) and 4-bit (`q4`); vision budgets 70, 140 and 280 (default) tokens                     |
| Comparison model  | SigLIP 2 base patch16-224, `onnx-community/siglip2-base-patch16-224-ONNX`, revision `dedd1e3` (Apache-2.0), 8-bit |
| Rust runtime      | `ort` 2.0.0-rc.15 (ONNX Runtime 1.31, CPU, statically linked by `download-binaries`), `tokenizers` 0.23.2 |
| Image resize      | `fast_image_resize` 6.2 Catmull-Rom convolution (PIL-style antialiased bicubic)                           |
| Reference         | transformers.js 4.3.2 with onnxruntime-node 1.30, run with Bun outside the repository                     |
| Machine           | Intel i7-1260P (4P + 8E cores, 16 threads), 14 GB RAM, NVMe SSD, Ubuntu; ~2.4 GB RAM free during tests    |
| Evaluation photos | The human's Pictures folder, read-only: 69 images (12 photos, 56 screenshots, 1 webcam shot)              |

## 2. How the model works (what Rust has to do)

EmbeddingGemma 2 is not CLIP-shaped. There is no standalone image-to-vector tower:

1. **Image preprocessing:** resize keeping the aspect ratio so each side is a multiple of 48 px and
   the image has at most 280 × 9 = 2,520 patches of 16 × 16 px (about 800 × 800 px); scale to 0–1
   (no mean/std); cut into patches in (row, column, channel) order; pad with zero patches and
   position −1.
2. **Vision encoder:** patches + (column, row) positions → one 512-wide soft token per 3 × 3 patches
   (up to 280).
3. **Text model:** the token sequence `<bos><|image><|image|>×N<image|>` with the soft tokens placed
   at the `<|image|>` positions. The export itself mean-pools, projects to 768 and L2-normalizes, so
   its `sentence_embedding` output is the final vector.
4. **Queries** go through the same text model, prefixed `task: search result | query: `.

So every image costs a vision-encoder run **and** a text-model run over ~270 tokens. A query costs
one text-model run over a handful of tokens.

SigLIP 2 is CLIP-shaped: every image is squashed to 224 × 224 (196 patches) and one vision run
gives the vector; queries are lowercased and padded to exactly 64 tokens.

## 3. Results

### 3.1 Correctness of the Rust port

| Check                                                          | EmbeddingGemma 2                    | SigLIP 2               |
| -------------------------------------------------------------- | ----------------------------------- | ---------------------- |
| Query token ids vs transformers.js (8 queries)                 | identical                           | identical              |
| Query vectors vs transformers.js                               | cosine 1.000000                     | cosine 1.000000        |
| Same image patches fed to the Rust graphs                      | cosine 1.000000, image ids identical | —                      |
| Full image pipeline vs transformers.js (6 images)              | cosine 0.995–0.999                  | cosine 0.964–0.993     |
| Full image pipeline vs PIL-resized input (the Python processor) | cosine 0.999–1.000                  | cosine 0.979–0.997     |

The remaining image differences are the resize filter. The Rust port uses antialiased
convolution, which is what PIL (and so the Python processors the models were trained with) does;
transformers.js on Node uses sharp's non-antialiased resize, and is the further of the two from PIL.
The graphs and tokenization themselves are reproduced exactly.

### 3.2 Speed and memory (69 images, 4 threads, busy laptop)

The laptop was in normal use throughout: a browser, GNOME and other apps held the load average at
about 5 with no benchmark running, and swap was full. These are realistic background-indexing
numbers, not best case. Per image, from file to vector:

| Configuration                       | p50 per image | Mean per image | Images/s | Peak RSS | Query p50     |
| ----------------------------------- | ------------- | -------------- | -------- | -------- | ------------- |
| EmbeddingGemma 2, 8-bit, 280 tokens | 10.9 s        | 11.7 s         | 0.09     | 1.08 GB  | 120–400 ms    |
| EmbeddingGemma 2, 4-bit, 280 tokens | 9.8 s         | 10.3 s         | 0.10     | 0.93 GB  | —             |
| EmbeddingGemma 2, 8-bit, 140 tokens | 3.9 s         | 4.3 s          | 0.23     | 0.84 GB  | —             |
| EmbeddingGemma 2, 8-bit, 70 tokens  | 2.8 s         | 4.6 s          | 0.22     | 0.66 GB  | —             |
| **SigLIP 2 base, 8-bit, 224 px**    | **0.11 s**    | **0.13 s**     | **7.4**  | 0.78 GB  | **21 ms**     |

- EmbeddingGemma 2's time is ~90% vision encoder (about 2,300 patches through 16 attention layers
  at 280 tokens) plus 0.5–0.9 s for the text model over the image tokens. 4-bit weights save memory
  and download size but barely change the arithmetic on a CPU.
- The transformers.js reference was just as slow (5.3–9.6 s per image on all cores), so this is
  the model's cost, not the port's.
- Query times for EmbeddingGemma 2 varied from 120 to 400 ms between runs under load; SigLIP 2's
  were stable at about 21 ms.
- Decoding is minor next to EmbeddingGemma 2 but not next to SigLIP 2: large JPEGs and PNGs took
  up to 200–550 ms (p95). Kova's scaled JPEG decode (`fastdecode::decode_at_least`) is wired into
  the spike; on this mostly-screenshot set it did not move the p95, which is dominated by large PNGs.

At the measured rates, a first index of **10,000 photos** would take about **25 minutes** with
SigLIP 2, **about 12 hours** with EmbeddingGemma 2 at 70–140 tokens, and **about 30 hours** at
its default 280 tokens. These are extrapolations from 69 images, not measurements at that size.

### 3.3 Retrieval quality (30 queries, 69 images)

Queries were written by the agent from the images (12 photos, 56 screenshots, 1 webcam shot) and
cover landscapes, people, gradients and UI screenshots, each with its expected images. The query
set and file names stay outside the repository. A hit means an expected image ranks in the top k.
The human has not yet reviewed the query set.

| Configuration                       | Hit@1 | Hit@5 | Hit@10 | MRR   |
| ----------------------------------- | ----- | ----- | ------ | ----- |
| EmbeddingGemma 2, 8-bit, 280 tokens | 0.90  | 0.97  | 0.97   | 0.936 |
| EmbeddingGemma 2, 8-bit, 140 tokens | 0.87  | 0.97  | 1.00   | 0.920 |
| EmbeddingGemma 2, 8-bit, 70 tokens  | 0.87  | 1.00  | 1.00   | 0.923 |
| SigLIP 2 base, 8-bit                | 0.80  | 0.93  | 0.97   | 0.841 |

- **Photos:** both models found nearly every photo query first (landscapes, snow, city, grass,
  gradients, people, a desk at night). SigLIP 2's one photo-like miss was “yellow flowers”, where
  the flowers are a small card inside a website screenshot.
- **Screenshots:** this is where they differ. SigLIP 2 ranked “breadcrumb path in a file manager”
  30th and “dropdown list of AI models”, “tags shown as rounded pills” and “table comparing
  features” 3rd to 6th. Squashing a wide screenshot to 224 px loses its detail. EmbeddingGemma 2
  keeps the aspect ratio and reads visible text: for “grayscale watercolor clouds” it ranked first
  a screenshot showing that image with its file name.
- **Lower detail costs EmbeddingGemma 2 little here:** 70 tokens kept Hit@5 at 1.00. With 69
  images this set cannot separate configurations within a few points.
- **Shorter vectors:** EmbeddingGemma 2 keeps its quality at 512 dimensions and drops slightly at
  256 (Hit@1 0.83–0.87). SigLIP 2 is not trained for truncation and loses a lot below 768.

## 4. What this means

EmbeddingGemma 2 is the better searcher, especially for screenshots and text in images, and the
Rust port is exact. On a laptop CPU it is too slow to be Kova's default indexer: even at 70
tokens, a normal photo library takes most of a day of background work. Google's “runs on a phone”
claim holds for its text side (queries); the image side needs an NPU/GPU, or overnight indexing.

SigLIP 2 base indexes a library in minutes, answers queries in about 20 ms, and is good at photos,
which are Kova's core. It is weaker on screenshots.

## 5. Options for the human

1. **SigLIP 2 base as the first engine (recommended).** Fast enough to index in the background
   without anyone noticing; good photo search. Accept weaker screenshot search for now. The
   embedding-profile design (technical plan §3) lets a better model replace it later without
   mixing vectors.
2. **SigLIP 2 at a higher resolution** (`patch16-384` or `-512` exports, or the aspect-preserving
   NaFlex variant). Likely better on screenshots at roughly 3–6× the cost, still well under a
   second per image. Not measured; would be a short follow-up spike (another ~400 MB download).
3. **EmbeddingGemma 2 at 70 tokens.** Best quality, multilingual, long queries; ~3–5 s per image
   on this CPU. Only reasonable if indexing runs mostly while idle or charging, or after a GPU
   backend (OpenVINO / WebGPU execution providers) is proven, which is its own packaging work per OS.
4. **Both:** SigLIP 2 first for fast coverage, EmbeddingGemma 2 later as an optional
   “better search” upgrade. Two profiles to maintain; not before one ships.

Ruled out: **MobileCLIP / MobileCLIP 2** (Apple). Fastest of the CLIP family, but released under
Apple's research-only licence, so Kova cannot ship them.

## 6. Limits of this evidence

- 69 images and 30 agent-written queries: enough to see large differences, not to rank close
  configurations. A larger, human-reviewed set is needed before release.
- One busy machine; no quiet-machine, 8-thread, battery or GPU measurements. Thread scaling was
  not measured (those runs were stopped to save time once the per-image cost was clear).
- Only the 8-bit SigLIP 2 export was tested; fp32/fp16 may be faster or slower on this CPU.
- Process memory after unloading the model, cold-cache decode and multilingual queries were not
  measured.

## 7. Reproducing

Model files: `~/.cache/kova-t1/` (EmbeddingGemma 2) and `~/.cache/kova-t1-siglip2/` (SigLIP 2),
pinned by revision and verified by size and SHA-256 against the Hugging Face file listing. Build
with `cargo build --release` inside `spikes/embedding-t1/`, then see the commands at the top of
`src/main.rs` (`MODEL=siglip2`, `BUDGET=70|140|280`, `FAST_DECODE=1`). The reference scripts
(transformers.js with Bun) and the query set were kept outside the repository.
