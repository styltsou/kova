# Model switching and EmbeddingGemma 2 — plan

Status: **approved on 2026-12-10** ("Approve as recommended": D1–D6 as recommended in §6). S1–S3
built on 2026-12-12; **S4 waits at its gate**: the human switches models in the native Linux window.
It implements the last two bullets of PRD §2.2 ([local-retrieval.md](local-retrieval.md)): a second
catalog model, and switching between models without losing search while the new index is built.

Builds on the Settings change of 2026-12-10 (every catalog model is a row, named by its own name;
`ModelSpec` has `name` and `summary`), on `main` as 220725c. The row's `active` flag became `role`.

## 1. What the user sees

- **Settings → AI Search → Search model** lists SigLIP 2 Base and EmbeddingGemma 2. The model in
  use keeps today's actions (Download / Resume / Cancel / trash). Every other row gets **Use**.
- **Use** asks once in the row, like Remove: "Downloads 542 MB and indexes your photos again, which
  can take hours. SigLIP 2 Base keeps answering searches until it's done, then it's removed."
  **Switch** / **Keep**.
- While switching, the incoming row shows the download, then "Indexing 1,200 of 3,000 photos" with
  a bar, and a trash button **Cancel switch** (asks once; deletes the incoming model and what was
  indexed with it). The model in use shows no trash while a switch runs. Folder rows keep showing
  the index that answers searches.
- When the new index is complete, a toast says "AI Search now uses EmbeddingGemma 2." The old row
  goes back to "Not downloaded" with **Use**.
- The **setup dialog** lists both models as a choice, SigLIP 2 Base pre-selected, each with its
  summary and download size (PRD §4 step 1). Nothing is installed yet, so the choice is immediate.
- The title bar's activity tooltip names the model while switching: "Preparing photos for
  EmbeddingGemma 2: 1,200 of 3,000".
- Pause indexing pauses the switch too. Searching works throughout.

## 2. Switching semantics (gallery-core)

### 2.1 The persisted choice

A small preference file next to the folder list, `<config>/kova/search-model` (new data format),
written atomically (temp file, fsync, rename), like the folder list it records a user decision and
so lives outside the disposable catalog:

```text
kova-search-model 1
active siglip2-base-224
incoming embeddinggemma2      (only while switching)
remove siglip2-base-224       (only between a switch's commit and its cleanup)
```

- Missing file: active is SigLIP 2 Base, as today, so existing installs carry on unchanged.
- Damaged file or an unknown id: search reports "AI Search settings are damaged; choose a model in
  Settings", and **nothing is deleted**. Choosing a model rewrites the file.
- `ServiceConfig.model` becomes the default; the active and incoming models are service state read
  from this file, changed only through the service.

### 2.2 Starting a switch

`use_model(id)` (id checked against the compiled-in catalog; no URL or path from the frontend):

- **Immediate** when there is nothing to keep answering: the active model is not installed, or
  its profile has no vectors. The file becomes `active <new>` + `remove <old>`; the old model and
  its vectors are removed at once (unchanged from today's Remove).
- **Otherwise a switch**: `incoming <new>` is recorded and the frontend starts the download
  (`install` now takes a model, and accepts only the active or incoming one). One switch at a time.

### 2.3 Passes while switching

A pass checks folders and identifies files once (model-independent, as today), then embeds per
profile in order: **active first** (new photos stay searchable; SigLIP catches up in seconds),
then **incoming**. `run_pass` is split so the check/identify stage runs once and the embedding
stage runs per model. `PassProgress` gains the model id, so progress says which index it is.

The worker loads one model for indexing at a time. A search during the incoming stage needs the
active model's query side, so the worker may hold both; the active one is dropped again after 60 s
without a query, also mid-pass. Searching during a switch may therefore peak at up to about 1.6 GB
RSS (T1 peaks, each including the runtime: 0.78 GB SigLIP, 0.84 GB EmbeddingGemma 2 at 140
tokens). Measured in S4.

### 2.4 When the switch is complete

Checked at the end of a pass that ran to the end (not cancelled or paused): the incoming model is
installed, every available searchable folder had a complete check, and no identified photo in an
available folder lacks an incoming vector or a recorded failure. Photos in **unavailable**
folders (a disconnected drive) do not hold the switch up: they are indexed with the new model when
the drive is back, and until then are missing from search (decision D3).

### 2.5 Committing, crash-safe

On the worker thread, between passes, so it cannot race inference:

1. Write the file: `active <new>`, `remove <old>`. **This is the commit point.**
2. Switch the service's active model; unload the old one.
3. Remove the old model's files (`install::remove`) and its profile and vectors
   (`Catalog::remove_profile`).
4. Rewrite the file without the `remove` line.

At start the worker finishes any recorded `remove` before its first pass. Only models and profiles
named in the file are ever deleted; nothing is inferred from what happens to be on disk. A crash
before step 1 leaves the switch pending; after it, the next start finishes cleanup.

**Cancel switch** uses the same journal: `active <old>`, `remove <incoming>`, then cleanup.

### 2.6 Searching across the commit

A search uses one model from start to end: the query is embedded and ranked with the same spec, and
its `close_match_floor` comes from that spec. The worker refuses a query for a model that is no
longer active, and the search is redone once with the new one. Readers look profiles up without
creating them (today `Catalog::profile` inserts a missing row, which after a commit would bring back
an empty profile for the removed model). The in-memory index is keyed by profile as well as catalog
version. Results already on screen stay; the snapshot generation changes, as after any re-index.

### 2.7 Remove

Trash on the active model (no switch running) keeps today's meaning: model and vectors go, the
folder choices and the choice of model stay, and the row offers Download again.

## 3. EmbeddingGemma 2

### 3.1 Catalog entry

| Field              | Value                                                                    |
| ------------------ | ------------------------------------------------------------------------ |
| id / name          | `embeddinggemma2` / "EmbeddingGemma 2"                                   |
| summary (proposed) | "Best with screenshots and text in photos; indexing takes hours"         |
| repository         | `onnx-community/embeddinggemma-2-ONNX`                                   |
| revision           | `daa72c51243991dfcaf9f9137d2c573d8f7790c0`                               |
| family             | `Family::EmbeddingGemma2` (new)                                          |
| weights            | 8-bit (`quantized`) text model and vision encoder; no audio encoder      |
| dims               | 768 (the export's `sentence_embedding`; no truncation, decision D2)      |
| image budget       | 140 soft tokens (decision D1)                                            |
| profile key        | `embeddinggemma2@daa72c5/q8/t140/pre1`                                    |
| licence            | Apache-2.0 (model card front matter at that revision)                    |
| attribution        | "EmbeddingGemma 2 by Google, ONNX export by the onnx-community on Hugging Face" |

Artifacts, 541,781,770 bytes in all (about 542 MB):

| Path                                      | Bytes       | BLAKE3                                                             |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------ |
| `tokenizer.json`                          | 32,170,510  | `6b4990373a19d167397cba21d5531700b547a2f8fc832722a1d55b3fb16dfe6c` |
| `onnx/vision_encoder_quantized.onnx`      | 162,495     | `8e2eccdfb63b39ef30256b3fb9a0c29111700409b9d69c934680b7e18af9d1b9` |
| `onnx/vision_encoder_quantized.onnx_data` | 195,228,672 | `af54ca0686196780cce09f6b37da8dfaf94f5cf4bb8197465486ef777299da7a` |
| `onnx/model_quantized.onnx`               | 495,165     | `70ca44ca5e587421bb2b365816e6054cc0bdd41bab92597909eaf172f09d1d1c` |
| `onnx/model_quantized.onnx_data`          | 313,724,928 | `3b3a3ea64a88b94b40db997584a7274c408183277eb222cfa8703d1714bf8f04` |

Taken from the T1 download of that revision: SHA-256 re-checked on 2026-12-10 against T1's manifest
(itself checked against Hugging Face's listing), BLAKE3 computed from the same files. The
`.onnx_data` files are external weights the graphs name relatively; the installer already keeps
relative paths. S1 also downloads the bundle through Kova's own installer, which checks every hash.

### 3.2 Runtime (`crates/search-model/src/gemma.rs`)

Ported from the T1 spike, which matched the reference exactly on graphs and tokens:

- **Image:** keep the aspect ratio, resize (Catmull-Rom convolution, PIL's antialiased bicubic) so
  both sides are multiples of 48 px within 140 × 9 = 1,260 patches; scale to 0–1, no mean/std; cut
  16 × 16 patches in (row, column, channel) order; pad to 1,260 with zero patches at position −1.
  `pixel_values` + `pixel_position_ids` → vision encoder → 140 soft tokens of 512 values.
- **Image tokens:** `<bos><|image><|image|>×N<image|>` into the text model with the soft tokens as
  `image_features` (empty video and audio features); output `sentence_embedding`, already pooled,
  projected and normalized (normalized again defensively, as SigLIP is).
- **Query:** `task: search result | query: <text>` through the same text model.
- **Decode side:** 1,056 px, twice the largest short side the resize can produce (528 px), the same
  rule as SigLIP's 448 for 224.
- Input and output names are checked when the bundle loads; a mismatch fails installation, as any
  validation failure does today.

No new dependencies: `ort`, `tokenizers`, `fast_image_resize` and `image` are already in
`search-model` at the versions T1 tested.

### 3.3 Close-match floor

Scores mean different things per model, so EmbeddingGemma 2 needs its own floor, measured in S1
with the new runtime the way SigLIP's 0.08 was set: scores of clear matches, of subjects not in the
library, and of the highest irrelevant photo (data: decision D5). The value and how it was measured
go in the catalog comment and `docs/decisions.md`, marked for a re-check on a larger library.

## 4. IPC and frontend

- `search_status`: each model gets `role: "active" | "incoming" | null` (replacing `active`), and
  the incoming one its index progress (`ready`, `total`). `model` stays the active model.
- New commands: `search_use_model(id)` (returns whether it switched at once) and
  `search_cancel_switch()`. `search_install_model` and `search_remove_model` take a model id,
  checked in Rust. Install progress carries the model id, so the right row shows the bar.
- A `search-model-changed` event when a switch commits, for the toast and to refresh status.
- `SearchSettings.tsx` (`ModelRow`) and `SetupDialog.tsx` as in §1; Vitest tests for every row
  state and the confirm flows.

## 5. Tasks and gates

Each task ends with the AGENTS.md required checks passing. Rust tests use fake embedders and
temporary fixtures; no real photo folder is touched.

| Task | Deliverable | Evidence |
| --- | --- | --- |
| S1 — EmbeddingGemma 2 runtime | `Family::EmbeddingGemma2`, `gemma.rs`, the `EMBEDDINGGEMMA2` spec (not yet in `MODELS`), its measured floor | Unit tests: target sizes, patch order, positions, padding, soft-token count, token sequence. Opt-in test (`#[ignore]`, model dir from an env var) comparing query and image vectors with the T1 spike on the downloaded bundle, cosine ≥ 0.9999. A real download through `install` + `validate_bundle`. Floor scores recorded (§3.3). |
| S2 — Switching in the service | Choice file, two-stage pass, completion, journalled commit and cancel, start-up cleanup, model-pinned search, read-only profile lookup | Rust tests: old index answers until complete; completion ignores unavailable folders; crash at each commit step recovers without deleting anything unrecorded; cancel removes only incoming data; immediate switch; a query racing the commit is redone; pause stops switch work; damaged choice file deletes nothing. |
| S3 — Commands and UI | §4, `EMBEDDINGGEMMA2` added to `MODELS`, setup choice, toast, activity tooltip | Vitest for rows, confirms and setup; `docs/interaction.md`, `docs/decisions.md`, `docs/progress.md`, PRD §2.2 updated. |
| S4 — Native check | Memory and timing during a real switch, recorded in `docs/progress.md` | **Gate:** the human switches SigLIP 2 Base → EmbeddingGemma 2 on a small folder in the native Linux window, searches while it indexes, and switches back. |

## 6. Decisions for the human

- **D1 — Image budget: 140 tokens (recommended)**, 70, or 280. On T1's 69 images 70 and 140 tied
  (Hit@5 1.00 / 0.97, MRR 0.923 / 0.920) at about 3–4 s per image; 140 keeps more screenshot text,
  the reason to choose this model. 280 is about 11 s per image.
- **D2 — 768 dimensions (recommended)** or 512. T1 showed no loss at 512; 768 keeps the export as
  is and storage is small either way.
- **D3 — Unavailable folders don't block a switch (recommended)**, or the switch waits until every
  folder, including disconnected drives, is indexed with the new model.
- **D4 — Keep the active index current during a switch (recommended)**: new photos stay searchable
  for the hours a switch takes, at the cost of indexing them twice.
- **D5 — Floor measurement data:** the T1 evaluation photos (your Pictures folder, read-only, as in
  T1), or another library you name.
- **D6 — Wording:** the EmbeddingGemma 2 summary and the confirm text in §1.

## 7. Not in this plan

Indexing-time estimates in setup (PRD §2.2 "measures it on a few of the user's photos": not built
for SigLIP either), keeping both models installed, GPU providers, 4-bit weights, and
Windows/macOS packaging of the second model.
