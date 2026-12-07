# T4 — Model installation, runtime and background work

Status: **approved by the human** (2026-12-07). Still open: a hands-on check of browsing while a
pass runs, in the native window.

## 1. What exists

| Where                                   | Does                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| `gallery-core/src/retrieval/models.rs`  | The supported-model list: SigLIP 2 base, pinned revision, every file's size and BLAKE3    |
| `gallery-core/src/retrieval/install.rs` | Download → verify → test-load → atomic activation; resume, cancel, repair, remove, cleanup |
| `gallery-core/src/retrieval/embed.rs`   | The model interface; reads a photo once, checks its hash, decodes those same bytes       |
| `gallery-core/src/retrieval/index.rs`   | One pass: check folders, hash, embed. Lease, pause, cancel, yields to browsing            |
| `gallery-core/src/retrieval/service.rs` | The worker thread that owns the model: load on demand, idle unload, shutdown             |
| `crates/search-model/`                  | New crate: ONNX Runtime + tokenizer (SigLIP 2 runtime) and the HTTPS download             |
| `src-tauri/src/search.rs`               | Starts the worker at launch (catch-up), marks thumbnail/viewer activity, stops on exit    |
| `search-model/examples/search-dev.rs`   | Developer tool until there is UI: install, add a folder, run a pass, status, remove       |

New dependencies (approved 2026-12-07), all in `search-model` only:
- `ort =2.0.0-rc.15`, which bundles ONNX Runtime statically.
- `tokenizers 0.23.2`, with the `onig` feature only.
- `fast_image_resize 6.2`.
- `ureq 3` with rustls. Its default crypto provider is aws-lc-rs.

gallery-core gained no dependency in T4.

## 2. Rules

**Installing**

- URLs come only from the compiled-in model list. They are HTTPS only, including redirects, and
  always point at the pinned commit, never `main`.
- Every file is checked against its compiled-in size and BLAKE3 hash. A body longer than expected
  is refused before it can fill the disk.
- The whole bundle must then load and produce unit-length vectors for a test image and a test
  query. Only after that is it moved into place, and the small `active` pointer is written last,
  atomically.
- A model counts as installed only when that pointer names the pinned revision and every file has
  its expected size. The presence of `.onnx` files alone means nothing.
- A crash or cancel at any point leaves the previous state usable. Downloads resume from their
  `.part` files, but only when the server honours the byte range; otherwise they restart cleanly.
- One installer runs at a time, enforced by an OS file lock that is released even if Kova is
  killed.
- Free space is checked first (Linux).
- Removing a model goes through the worker, so it never races a running inference.

**Running**

- One worker thread owns the model. It loads the model for a pass and unloads it after
  60 seconds idle. Pass requests are coalesced.
- On Linux the worker runs at nice 10, and the runtime's threads inherit that. It uses up to
  half the cores, capped at 4.
- Before every file it waits until thumbnails and the viewer have been quiet for 400 ms.
- Pause stops admitting work without losing any. (Changed after T6: a pause now also ends the
  pass, unloads the model and lasts across restarts.) Cancel and shutdown end the pass at the next
  photo, and finished vectors are kept.
- The catalog's writer lease is renewed during long hashing and embedding, so a later headless
  indexer and the app never write at the same time.
- A photo's bytes are read once, hashed and decoded from memory. Its vector therefore always
  belongs to the content recorded in the catalog. A photo changed since it was hashed is skipped
  and requeued.
- Corrupt or unsupported photos are recorded once per model and not retried until they change.
- A runtime error stops the pass instead: it is never blamed on the photo.
- The app is inert until both a model is installed and a folder is chosen. Without both, no
  photo is read and no model is loaded.

## 3. Evidence

### Tests

- **gallery-core:** fake server and fake model, temporary folders. Covers:
  - corrupt, oversized and dropped downloads
  - resume, and servers that ignore byte ranges
  - cancel, failed validation, the lock, repair, removal and cleanup
  - indexing then idle unload, broken photo vs broken runtime, pause and resume
  - prompt shutdown with resume after restart, the lease, and model removal
- **search-model** (ignored, needs local model files): installs the real SigLIP 2 files through
  the real installer, then compares outputs with the T1 reference. Results in §3.1.
  `HttpsFetcher` is not exercised against Hugging Face in the tests; only its `Content-Range`
  parsing is unit-tested. The first real download is `search-dev install`.

### 3.1 Real model (this laptop, release build)

Installed offline from the T1 files through the real installer (`real_model.rs`), then a real
pass over `~/Pictures` (70 photos, read-only) with `search-dev`, using a scratch catalog and folder
list.

| Measure                                                   | Result                                       |
| --------------------------------------------------------- | -------------------------------------------- |
| Install: copy, hash every byte, test-load, activate       | 2.4 s (412 MB)                               |
| Thorough verify (`verify`)                                | 0.15 s, files in page cache                  |
| Model load                                                | 1.3–2.6 s                                    |
| Query vectors vs the T1 reference (8 queries)             | cosine 1.000000                              |
| Photo vectors, full decode, vs transformers.js (6 photos) | 0.965–0.993, the same as T1 (§3.1 there)     |
| Scaled decode (≥ 448 px) vs full decode                   | cosine ≥ 0.991; identical below 448 px       |
| Read + hash + decode + embed, per photo (median)          | 142 ms                                       |
| Real pass, 70 photos, nice 10, 4 threads                  | 14.8 s including load (~0.2 s per photo)     |
| Memory: loaded / peak during the pass                     | 791 MB / 741 MB (process RSS)                |
| Memory after idle unload                                  | 40–84 MB (602 MB without `malloc_trim`)      |
| App binary (release, stripped)                            | 14.7 MB → 46.7 MB (+32 MB, ONNX Runtime)     |

Decisions for review:

- **Decode photos at ≥ 448 px, not full size.** JPEG DCT scaling reads a 24 MP photo for a
  fraction of the cost of a full decode. The resulting vectors differ from full-decode vectors
  by about as much as T1's two reference resizers differ from each other (cosine 0.991 or more).
  Search quality on the T1 query set has not been re-run with it.
- **Trim memory after unloading.** glibc keeps freed memory inside the process. Without the
  trim, an idle Kova would keep 600 MB that it no longer uses.
- **Binary size.** ONNX Runtime adds 32 MB to every install, including for people who never
  turn on search. An alternative for review: `ort`'s `load-dynamic` mode, with the runtime
  library downloaded and verified alongside the model. The base app would stay at ~15 MB, at
  the cost of one more pinned download per platform.

## 4. Not done here

- Search itself (query ranking, scope, snapshots): T5. Setup, settings and progress UI: T6.
  Until then `search-dev` is the only way in.
- **Packaged, offline smoke test:** the app starts the worker at launch, but this still needs a
  run of the installed `.deb` or AppImage on Linux with the network off.
- **Effect on browsing:** measured here only as the design above. A hands-on check in the native
  window, scrolling and viewing while a pass runs, is part of this gate.
- **Porting gaps** (also in `docs/progress.md`):
  - No background priority or free-space check outside Linux glibc.
  - ONNX Runtime prebuilt binaries for Windows and macOS are untested.
