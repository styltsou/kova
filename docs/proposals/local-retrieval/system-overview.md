# Local photo retrieval — system overview

Status: **draft for discussion, not approved for implementation**. Created 2026-12-02.

Companions: [UX/PRD](local-retrieval.md) · [Technical plan](technical-plan.md).
The recommendations below are design proposals; no new dependencies or APIs have been implemented.

## 1. Architectural intent

Kova has two independent ways to use the same local files:

- **Browse:** scan the open folder/tree and display what exists now.
- **Retrieve:** query a persistent, optional index derived from explicitly enabled folders.

Browsing never depends on model readiness or index health. The filesystem remains authoritative.
The index contains enough file observations to maintain search; it is not the source of the gallery's
folder listings and is not allowed to take ownership of photos.

```mermaid
flowchart TD
  UI[React: folders, search, settings] --> API[Typed frontend wrappers]
  API --> TAURI[Tauri: commands, channels, protocols, OS integration]
  TAURI --> CORE[gallery-core: browse and retrieval services]
  CORE --> FS[Filesystem: original photos]
  CORE --> INDEX[Disposable retrieval index]
  CORE --> RUNTIME[Native embedding worker]
  RUNTIME --> MODEL[Verified model bundle]
```

The services are logical responsibilities, not a mandate to introduce separate crates or processes.
Start with a retrieval module in `gallery-core`; extract only when demonstrated isolation or packaging
needs justify it. `gallery-core` remains Tauri-independent.

## 2. Ownership and integration boundaries

| Owner                    | Responsibility                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| React                    | Search input/scope, result selection, progress, setup and recovery controls                                                                |
| Typed bindings           | Explicit request/result/error types; lifecycle and stale-message handling                                                                  |
| `src-tauri`              | Application wiring, app-directory resolution, channels, launch events and OS registration                                                  |
| `gallery-core`           | Root policies, model installation mechanics, preprocessing/inference, reconciliation, jobs, vector/catalog storage, ranking and validation |
| Narrow platform adapters | Native path/file identity, root availability and any OS-specific filesystem behavior                                                       |

Tauri resolves app directories and passes paths into core services; core must not need an AppHandle to
download or index. Network clients and progress callbacks can be supplied explicitly. The frontend
receives model state and search results, not model files, pixel tensors, or vectors.

All path resolution, eligibility, scope containment, and file access remain Rust responsibilities.
Images displayed by React still use `thumb://` and `media://`; indexing reads them directly in Rust.
Native inference work must not block Tauri's event loop or async executor.

## 3. Three identities

| Identity          | Example purpose                                                 | Important limit                                                 |
| ----------------- | --------------------------------------------------------------- | --------------------------------------------------------------- |
| Location          | Find a real photo under an enabled root                         | Paths can change or be reused                                   |
| Content           | Recognize byte-identical input with a full content hash         | Requires reading bytes; metadata-only edits change the hash too |
| Embedding profile | Identify model revision, weights, processor and output settings | Equal dimension alone does not make vectors compatible          |

Embeddings belong to **content + embedding profile**, while search results represent **locations**.
Byte-identical copies can share a vector but remain separate results. This is an internal reuse
mechanism, not a user-facing duplicate-management feature.

Native file IDs accelerate same-filesystem move recognition. They are optional hints, scoped to a
volume/filesystem, and can be reused or change after copies, remounts, or replacement. Never use an
inode or native ID alone as proof that content is unchanged.

### 3.1 Recognizing a file, cheapest check first (decided 2026-12-07)

| Step | Check                                                        | Cost                 | Settles                                                               |
| ---- | ------------------------------------------------------------ | -------------------- | --------------------------------------------------------------------- |
| 1    | Same path, size and full-precision modification time         | One `stat`           | Unchanged file at a known location (the metadata cache's rule today)  |
| 2    | Same on-disk file ID (Linux: device + inode), size and mtime | One `stat`           | A rename or same-drive move, including one made while Kova was closed |
| 3    | Content hash of the full file                                | Reading the file     | Copies, cross-drive moves, and file-ID matches whose content changed  |
| 4    | Embedding                                                    | A model run per file | Only content the index has never seen                                 |

Each step only runs when the one before cannot settle the question. Step 3 is computed in the same
read that feeds the decoder, so for new files it adds almost nothing; it costs a separate read only
when a file must be re-identified. Because embeddings belong to content, losing track of a location
costs I/O, never inference. A step-2 match is a candidate: it must also agree on size and
modification time, and is confirmed by hash during thorough verification.

While Kova runs, the watcher reports a move inside a watched tree as a paired from/to event; the
catalog updates the path without reading the file. A move out of every searchable folder appears only
as a removal.

Kova does not write identifiers into photos (for example extended attributes). They would survive
some moves better, but retrieval must never modify originals, sync tools often strip them, and the
write itself changes the file's change time.

Deferred: metadata-only edits (a date fix, a rating written into the file) change the full-file hash
and cause a re-embed. Hashing only the encoded image data would avoid that; revisit after measuring
how often it happens.

## 4. Main flows

### Enable and prepare

Persist explicit root consent → verify/install the selected model bundle → enumerate eligible files
→ compare observations → hash/decode changed or new inputs → reuse or compute embeddings → commit
validated results. Work is bounded and resumable. Display preparation progress independently from
ordinary folder loading.

### Query

Validate explicit scope → prepare a query embedding → search only eligible, compatible, available
locations → rank and validate candidates → return a bounded stable result snapshot. Query work takes
priority over queued background inference; an already-running inference may need to finish first.

Coverage and freshness accompany the snapshot. A file can change immediately after validation; opening
and file actions revalidate through the existing Rust pipelines. No index can remove that race from
an independently mutable filesystem.

### Reopen after offline changes

Open the folder immediately → reconcile relevant enabled roots in the background → reuse unchanged
observations through a metadata fast path → re-prepare changed/new content → remove confirmed missing
locations only after a complete, successful scan. An inaccessible or truncated scope stays uncertain.

Watch events reduce latency while the app is open. They do not replace reconciliation. Scan completion,
watch startup, overflow, and concurrent edits need explicit coordination; a successful scan is not an
eternal snapshot.

### Work while Kova is closed (decided 2026-12-07)

No background daemon in this release. Indexing runs while Kova is open and catches up at launch.

Detecting what changed while Kova was closed does not need a daemon:

| Platform | How launch catch-up finds changes                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Linux    | Walk the searchable folders and `stat` each photo. inotify only reports while running; fanotify needs root |
| macOS    | Replay FSEvents since the last stored event ID, falling back to a walk when the history is unavailable    |
| Windows  | Read the NTFS change journal since the last stored position, falling back to a walk                     |

The All photos work measured a warm-cache walk of 300,000 photos at about 83 ms on 8 threads. Cold
caches, hard disks and network drives are slower and unmeasured. The macOS and Windows paths are
future porting work; Linux ships the walk.

What a daemon would add is embedding new photos before Kova opens, so search is complete at launch.
Its costs: memory held while the user is not using Kova (or reloading the model on every batch), a
startup mechanism per platform (systemd user unit, launchd agent, Windows scheduled task or service),
two processes sharing one index, keeping daemon and app versions in step, and users asking why Kova is
running. Operating-system indexers (Spotlight, Windows Search, GNOME LocalSearch) pay these costs as
part of the OS; a third-party app should not until it has to.

Build so the daemon is packaging, not a rewrite:

- The indexer lives in `gallery-core` with no UI or Tauri dependency, and takes its work from a job
  queue persisted in the retrieval database, so any process can resume it.
- The database runs in WAL mode, and indexing is guarded by a single-writer lease, so a second
  process can later index while the app only reads and queries.
- A later opt-in **Keep indexing when Kova is closed** setting would run the same binary headless,
  started by the platform's user-session mechanism, idle-throttled and on AC power by default.

## 5. Inference options

| Option                               | Benefits                                                                                                                 | Costs and release implications                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native Rust orchestration with `ort` | Fits core ownership; controlled local file access, scheduling and storage; CPU execution independent of webview features | Must reproduce the model processor and graph orchestration; native runtime packaging and operator compatibility need proof                         |
| Transformers.js in a web worker      | Reference processor/model integration; convenient browser prototype                                                      | Requires a designed file-delivery route, tested WebKitGTK/WASM capabilities, memory/cache lifecycle, and a deliberate frontend ownership exception |
| Native helper process                | Stronger isolation from native crashes; independent process memory lifetime                                              | Adds executable packaging, IPC, supervision and cancellation complexity                                                                            |

Recommendation: test native Rust first, CPU as the portable baseline. A Rust worker thread provides
scheduling isolation, not crash isolation. An inference helper is a fallback if reliability or memory
release measurements warrant it. A Python/Node reference harness can validate outputs during the
experiment without becoming a shipped dependency.

Do not assume GPU acceleration is portable. Each execution provider, model quantization and packaged
runtime combination is a separate compatibility/performance case. CPU fallback must remain usable.
Tauri 2 uses system webviews; a successful Chrome demonstration does not verify the Linux app.
[Tauri webview reference](https://v2.tauri.app/reference/webview-versions/)

## 6. Model and vector-storage recommendations

**Model candidate:** EmbeddingGemma 2 with text and vision components. Google documents a shared
embedding space and selective modality loading. Kova needs no audio encoder for the proposed scope.
[Google developer guide](https://developers.googleblog.com/embeddinggemma-2-the-developer-guide/)

Model installation is a versioned bundle operation, not “download model_q4.onnx”. The ONNX export
contains separate component graphs and external weight files. The feasibility task must enumerate
the complete text/vision dependency closure, including processor/tokenizer configuration.
[Export inventory](https://huggingface.co/onnx-community/embeddinggemma-2-ONNX/tree/main/onnx)

**Storage candidate:** a separate SQLite retrieval database owned by `gallery-core`, using the existing
`rusqlite` foundation and evaluating `sqlite-vec` for similarity search. Keeping it separate avoids
coupling index rebuilds to metadata or the recovery ledger. SQLite catalog and vector changes must
remain transactionally consistent. [sqlite-vec documentation](https://alexgarcia.xyz/sqlite-vec/)

Compare against a simple exact-search reference before adding a more complex vector backend. Scope
filtering and realistic sizes matter as much as unfiltered nearest-neighbor speed. In particular,
filtering a global top-k after retrieval can miss the best matches inside a folder.

LanceDB remains an alternative if measured scale warrants it; it adds a different storage/packaging
surface and local databases are directories of tables, not interchangeable single SQLite files.
[LanceDB overview](https://lance.org/quickstart/)

Keep dimensions and quantization undecided until evaluation. As storage arithmetic only, float32
vectors for 100,000 unique contents require about 307 MB at 768 dimensions or 102 MB at 256 dimensions,
before catalog, vector-index, WAL and other overhead. These are decimal estimates, not measured disk
usage or process memory. Model weight precision and vector dimension are independent choices.

## 7. Data placement and lifecycle

- **Configuration:** enabled roots and preferences in an app-owned config/data location. The
  suggested Pictures root is resolved with the platform's standard-folder API (XDG user dirs on
  Linux), never a hardcoded `~/Pictures`.
- **Downloaded model:** app-owned data directory, revision-scoped, retained until explicit removal.
- **Retrieval database:** app-owned cache directory, reconstructible from roots and model. Recover from
  cache eviction without losing root preferences. Expensive regeneration must be explained in UX.
- **Temporary work:** private app-controlled staging with bounded disk use and safe cleanup.

Resolve directories with platform APIs; do not hardcode Linux paths or put metadata files into photo
folders. Deleting search data must not remove thumbnail caches, unrelated metadata, or recovery data.
Rebuild/migration must tolerate disk-full and preserve ordinary browsing. Garbage collection removes
only unreferenced app-owned records/artifacts and must coordinate with active jobs and queries.

The app remains offline after installation. Download URLs come from a shipped/versioned manifest,
not an arbitrary frontend-supplied URL. Queries and photo contents stay local.

## 8. Portability strategy

Keep shared core behavior portable now, deliver OS support separately. Use `Path`/`PathBuf` for native
operations; root-relative paths, file IDs, and volume hints need defined platform semantics. Never
construct native Windows paths by joining strings with `/`, globally lowercase paths as identity, or
assume all filesystems on one OS have identical case sensitivity.

Current launch resolution accepts folder arguments and the app forwards second launches. The Linux
installer currently advertises image MIME types only; the interaction contract explicitly says Kova
does not claim folders. Folder integration requires an approved contract change.

| Platform | Later native acceptance work                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------- |
| Linux    | Desktop/file-manager folder action, XDG locations, inotify/watch limits, freedesktop Trash; Wayland and X11             |
| Windows  | Known folders, drive/UNC policy, long/extended paths, Explorer registration, file IDs, locking/save/Trash behavior      |
| macOS    | Standard folders, native opened-URL events, Finder integration, permissions, case behavior, signing and ARM64 packaging |

Route CLI arguments, subsequent launches and OS open events to one validated open-target service.
Registering an action is independent of enabling indexing and must not silently replace the default
folder handler. Tauri's own example distinguishes macOS opened-URL events from argument handling.
[File-association example](https://github.com/tauri-apps/tauri/blob/dev/examples/file-associations/src-tauri/src/main.rs)

Native permissions and distribution sandboxes may require persistent access grants. Do not persist a
plain path and assume it grants future access. Managed photo libraries, network roots and cloud
placeholders need explicit policy before becoming supported indexing sources.

## 9. Current-repository integration risks

At drafting time, All photos T0–T10 are recorded as built; release measurements and native verification
remain incomplete. `docs/progress.md` records scan-to-watcher gaps and stale entries with live updates
disabled. Retrieval must not inherit these gaps as a correctness guarantee.

Reuse eligibility rules and core scan/watch facilities where sound, but do not use a UI tree session
as the persistent index's lifetime. Navigating away may close that session; enabled roots and completed
search work must survive. Root watch ownership and resource limits need coordination to avoid one
recursive watcher per feature per root.

Existing uncommitted UI work is outside this proposal. Reinspect the repository at implementation
time; file layout and behavior may have changed since this draft.

## 10. Decisions this overview deliberately leaves open

Exact runtime/library revisions, quantization, output dimensions, CPU thread budget, batching,
idle-unload interval, maximum index size, ranking threshold, first-index speed target, and whether a
helper process is justified. The [technical gates](technical-plan.md) state what
evidence is needed to choose them. No dependency list from the initial Gemini sketch is approved by
reference to this document.
