# Local photo retrieval — technical design and delivery plan

Status: **draft for discussion, not approved for implementation**. Created 2026-12-02.

Read the [UX/PRD](local-retrieval.md) and [system overview](system-overview.md) first.
This is an implementation starting point. Names below describe proposed domain concepts and API
semantics; they are not existing Rust APIs, finalized SQL, or permission to add dependencies.

The [automatic maintenance plan](automatic-maintenance-plan.md) (2026-12-10) refines root identity,
consent following verified selected-folder moves, notification-driven updates, fallback scheduling,
and protected 30-day cleanup. Its AM tasks are separate from T1–T9 and have not started.

## 1. Invariants

1. Browsing, thumbnail/media protocols, edit/save, Trash and recovery work without a retrieval index.
2. Only explicit enabled roots may be indexed; query scope cannot expand that permission.
3. All image/file work, vectors, and model inference stay in Rust. Tauri handlers only adapt.
4. Original photos are read-only to retrieval. File actions continue through existing safe pipelines.
5. A committed embedding identifies exact input content and a complete embedding profile.
6. Known-stale, unavailable, excluded, or incompatible locations do not enter current search results.
7. Incomplete enumeration never proves that unseen files were deleted.
8. Queues, threads, decode allocations, query payloads and download disk use are bounded.
9. Cancellation/restart may discard unfinished work, but cannot publish a mismatched or partial result.
10. Every result and progress message belongs to an explicit request/root/profile generation.

## 2. Proposed core services

Start under `crates/gallery-core/src/retrieval/`, with responsibilities split as implementation size
requires: root policy, catalog, reconciliation, jobs, model installer, embedding pipeline and search.
Keep reusable filesystem operations in core and platform details behind small concrete adapters.
Avoid a generic plugin framework or a new crate per responsibility.

`src-tauri` wires these services into app state, resolves app directories, handles native launch/menu
integration, maps typed errors, and transports events. The frontend adds typed wrappers in
`src/lib/bindings.ts`, search UI/state, and Settings controls. Do not create placeholder modules now.

## 3. Data model and compatibility

The logical records are:

| Record            | Essential fields / contract                                                                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Enabled root      | Opaque ID; native canonical location; optional volume/identity hints; policy revision; enabled (per-root pause removed 2026-12-10); availability; scan generation and last successful check                                                                                         |
| File location     | Opaque ID; native path representation; metadata observation; optional native file ID; current content hash; readiness/freshness state                                                                                                                  |
| Root membership   | Root ID + location ID; last-seen scan generation; unique membership; supports overlapping roots                                                                                                                                                        |
| Content           | Full-byte cryptographic digest + byte length; independent of location                                                                                                                                                                                  |
| Embedding profile | Model/repository revision; hashes of selected graph/weight/config artifacts; processor implementation version; query template; orientation/color/alpha policy; dimensions, normalization and dtype; semantic runtime/provider compatibility identifier |
| Embedding         | Content key + profile ID; finite normalized vector of the exact profile dimension; unique on that pair                                                                                                                                                 |
| Job               | Root/location generation; expected observation; profile; stage; lease/retry state and bounded error details                                                                                                                                            |
| Scan run          | Root/generation; start/end; complete/partial/cancelled/failed; skipped/limited coverage summary                                                                                                                                                        |

Do not persist only display strings as lossless native identity. Before schema freeze, choose a native
path serialization policy and document handling of non-UTF-8 Linux paths, Windows prefixes and volume
identity. The current UI tree excludes non-UTF-8 names; matching that limit initially is acceptable
only when explicit, counted and tested. Frontend display strings never become the authoritative key.

Native IDs help recognize moves but require freshness/content checks; they are not globally permanent.
Byte-identical copies remain distinct locations with shared embeddings. Metadata-only changes may
produce new full-byte hashes and unnecessary inference; pixel-equivalence reuse is deferred.

Use a separate versioned SQLite retrieval database. Define migration transactions, busy handling,
short writes, reader access and crash recovery before UI wiring. Run it in WAL mode and guard
indexing writes with a single-writer lease recorded in the database (holder, process ID, expiry), so
a later headless indexer can write while the app reads and queries (system overview, §4). Keep root preferences outside this
disposable database so clearing/evicting it cannot erase consent settings. Do not hold a database lock
while downloading, hashing, decoding or running inference.

Enabled-root consent preferences are authoritative outside the index; any root rows in
SQLite mirror them for joins and scan bookkeeping. Reconstruct those rows after a rebuild. A leftover
catalog row must never re-enable a root the user removed from preferences.

Different profiles cannot be compared merely because their vectors have equal length. An upgrade
builds the new profile independently; searches use one compatible profile at a time. Never silently
mix quantization revisions or processors. Keep the old profile active during rebuilding when its
runtime/artifacts remain available; otherwise mark search unavailable/partial until a compatible
profile is ready. Remove old data only after active jobs/readers release it.

## 4. Reconciliation algorithm

### 4.1 Enumeration and watcher coordination

1. Resolve the enabled root in Rust. Check availability and identity hints before interpreting a
   reused mount path as the original source. Identity uncertainty requires reconciliation/relinking.
2. Allocate a new scan generation. Attach/subscribe to a bounded shared watch stream before walking
   where supported, and buffer dirty locations while enumeration proceeds.
3. Enumerate with the gallery's supported formats and skip rules: hidden entries, symlinks, nonregular
   files, `.nomedia` trees, `node_modules`, and `__pycache__`. Root containment and no-symlink traversal
   must be validated at file access too, not only when the root was enabled.
4. Record observed memberships in short transactions. Compare full-precision available timestamps,
   size and platform change hints. Do not copy the existing millisecond timestamp DTO as the entire
   persisted freshness signature. Directory mtime alone does not establish subtree freshness.
5. Queue new/changed/unverified work. Coalesce duplicate location/content/profile jobs and overlapping
   root scans. A root-policy change invalidates obsolete queued work.
6. If enumeration finishes successfully with no limits or inaccessible subtrees, remove unseen
   memberships for that root/generation. Otherwise retain unseen memberships as uncertain and report
   incomplete coverage. Other roots' memberships are unaffected.
7. Drain buffered watch hints and reconcile dirty paths/subtrees. Overflow, unsupported watches, or a
   scan/watch race schedules a follow-up check. Do not claim fully current coverage while known dirty
   work remains. Watchers are hints, not a transactional filesystem history.

Use shared scan limits initially (currently 200,000 images / 50,000 directories per tree); report caps
as partial, never complete. Watch coverage has a separate budget. Manual refresh and periodic bounded
checks while running cover degraded watchers; choose/check the interval in the scheduling task.

### 4.2 Content and embedding job

1. Re-resolve the location and eligibility immediately before opening it. Reject scope escapes and
   symlink substitutions using a platform-appropriate safe-open strategy; specify this before coding.
2. Capture the current observation, stream a full content hash, and obtain the image input. Hash
   the bytes in the same read that feeds the decoder, so a new file is read once. BLAKE3 is the
   proposed hash; it is a new dependency and needs approval with T2. Hashing and decoding must refer
   to the same stable input bytes: use an immutable bounded snapshot, or
   detect a changed input and retry. Record the chosen approach and disk/memory budget in the spike.
3. Reuse an existing compatible embedding for that content, or run the validated processor/inference
   pipeline. Enforce image dimensions, encoded size, decoded allocation, token/context and batch caps.
4. Before committing location readiness, check job generation, root eligibility, profile, and current
   file observation again. Detected concurrent changes supersede the work and queue a retry. Metadata
   checks are best effort against uncooperative external writers; do not claim atomic snapshots.
5. Commit vector/catalog readiness together. Failed or cancelled jobs never publish a ready location.
   A completed content vector may be retained for later reuse even if its location became obsolete.

After Kova save/rotate/Trash/undo succeeds, send explicit invalidation hints to retrieval; do not wait
only for watchers. Replacing a file at the same path must not retain its previous embedding. Undo
rechecks the restored content and can reuse its compatible vector. Failed actions do not falsely
publish a replacement. Preserve all existing Rust-issued recovery-token rules.

### 4.3 Offline changes, identity and verification

Identity checks run cheapest first, as decided in the system overview (§3.1): observation match →
native file ID → content hash → inference. During reconciliation, pair each newly seen location with
a location missing from the same scan when device, file ID, size and modification time all agree;
move the catalog row and keep its content association without reading the file. Watcher move pairs
(inotify `IN_MOVED_FROM`/`IN_MOVED_TO` with a shared cookie) update the path directly while running.

Same-volume native-ID matches are move candidates; unchanged bytes can retain their embedding. For a
copy or cross-volume move, hashing the new location can discover an existing content vector. An
individual file moved outside enabled roots cannot be followed without new permission. As approved
2026-12-10, consent can follow a verified move of a selected root itself; see the
[maintenance plan](automatic-maintenance-plan.md#5-verified-relocation-and-consent). Missing roots
use its protected 30-day eligibility policy. Disconnected, inaccessible and identity-uncertain roots
remain retained and unavailable; never delete all rows after a failed root stat.

Metadata-equal observations use a fast path and can miss metadata-preserving edits. A thorough pass
hashes all eligible files and updates actual content associations. Document this accuracy/cost tradeoff
in UX. Root reattachment to a different drive requires fresh reconciliation even if paths look equal.

## 5. Model installation and lifecycle

Kova ships a catalog of supported models (decided 2026-12-07, PRD §2.2): one manifest per model, and
one Rust implementation per model family behind a small interface (embed query, embed image,
profile identity). The first release ships SigLIP 2 base only; EmbeddingGemma 2 follows once
installation and switching work. A switch builds the new profile's index alongside the old one,
then removes the old model and vectors after the new index is complete (see §3, profiles).

Each manifest identifies repository revision, artifact relative paths, byte sizes,
cryptographic digests, selected modalities, license notices and supported runtime configuration.
Do not fetch a mutable `main` revision in the release path or trust filename existence as readiness.

The candidate export has component graphs plus external weight files. Inventory its full dependency
closure and preserve relative filenames. Inspect processor/tokenizer/config dependencies rather than
assuming one graph and two JSON files are sufficient.
[ONNX export inventory](https://huggingface.co/onnx-community/embeddinggemma-2-ONNX/tree/main/onnx)

Installer sequence: acquire a single-install lease → preflight free space → download into a private
revision-scoped staging directory → check HTTP status, expected sizes and hashes → load/validate the
whole bundle → atomically activate a small manifest/pointer. Use a recoverable fallback where platform
rename semantics require it. A crash before activation leaves the previous verified bundle usable.

Throttle progress (for example at most every 100 ms), include operation IDs, and represent unknown
totals as unknown. Cancel leaves a cleanly identified partial state. Resume only if the server response
and artifact identity validate range semantics; otherwise restart. Model readiness is a verified
manifest state, not the presence of `.onnx` or `.part` files. Enforce staging containment and download
bounds; never turn arbitrary frontend URLs into a generic downloader.

Distinguish installation state (absent/downloading/verifying/installed/failed/removing) from execution
state (unloaded/loading/ready/busy/unloading/failed). A worker owns mutable runtime sessions. Use an
explicit unloadable lifecycle; an initialize-once cell alone does not implement idle unloading.
Unloading cancels/drains work safely and releases session references. Measure retained process memory
rather than promising zero idle RAM. Model removal waits for readers/workers and does not race active
inference. No fixed five-minute timeout or 8 GB RAM cutoff is prescribed before measurement.

## 6. Inference and retrieval correctness

The candidate is EmbeddingGemma 2, not the older text-only EmbeddingGemma model. Build a reference
text-to-image test using the upstream integration. Only then port the processor and graph orchestration
to Rust. Verify query instruction formatting, tokenizer outputs, masks/positions, image orientation,
resize/patch behavior, tensor layout/range, graph input/output names, pooling/projection and normalization
as applicable to the pinned export. Do not add a second pooling/projection stage if already exported.
[Google model guide](https://developers.googleblog.com/embeddinggemma-2-the-developer-guide/)

For shorter embeddings, test truncation and normalization consistently on images and queries. Evaluate
quality on Kova-relevant photos/screenshots; benchmark tables and cosine closeness to full precision
do not establish retrieval quality for this collection.
[ONNX integration reference](https://huggingface.co/onnx-community/embeddinggemma-2-ONNX)

`ort` is the proposed native binding, not a complete processor. Pin a tested Rust binding + ONNX Runtime
pair and prove the selected graphs/operators run with the chosen provider and dtype. Include runtime
libraries, model attribution, reproducible artifact hashes, and a no-network installed-app smoke test
in the packaging proof. No “latest stable 2.x” assumption or GPU promise.
[ort documentation](https://docs.rs/ort/latest/ort/)

Compare scoped search against a brute-force oracle. Apply eligibility/scope filtering as part of the
search universe; retrieving global top-k and then filtering can discard the correct scoped matches.
Keep zero/NaN/infinite/wrong-dimension vectors out of storage. Use deterministic tie-breaking by opaque
location ID. Return real locations even when several share one content vector.

## 7. Scheduling, persistence and recovery

Start conservatively: one embedding worker, small bounded decode/hash pipeline, explicit ONNX internal
thread limits, and short database writes. A worker count alone does not cap inference's internal
parallelism or temporary image allocations. Measure all concurrent stages together.

Priority: interactive file/viewer/visible-thumbnail work first; submitted query inference next; index
inference and verification last. Pause index admission while expensive foreground image work needs
resources. Active inference can finish at a documented boundary if provider cancellation is unavailable.
Keep query priority from starving background jobs indefinitely when foreground work is light.

Indexing runs only while Kova is open in this release; launch catch-up reconciles enabled roots
(Linux: a bounded walk). Keep the indexer free of UI and Tauri dependencies and drive it only from
the persisted job queue, so a later opt-in headless mode can reuse it unchanged.

Persist completed observations/vectors and resumable job intent. On restart, expire in-progress leases,
revalidate source observations, and resume bounded work. Do not deserialize native sessions or trust
stale jobs. Pausing root/index work differs from cancelling a query or cancelling a model download.
Normal shutdown stops admission, checkpoints progress and closes storage safely; process-kill recovery
must also work. Cleanup has its own budget and cannot delete model/index data still in use.

## 8. Proposed frontend/backend boundary

These are semantic operations; finalize exact DTOs and Rust signatures after the experiments.

| Operation                   | Inputs / result semantics                                                        |
| --------------------------- | -------------------------------------------------------------------------------- |
| Read retrieval status       | Model state, root states, storage, coverage, active profile; no vectors          |
| Enable/disable root         | User-selected path or opaque root ID; validate in Rust; report overlap coverage  |
| Install/cancel/remove model | Approved manifest ID / operation ID; typed progress and cancellation             |
| Pause/resume all work       | Global (per-root pause removed 2026-12-10); completed results retained          |
| Check/verify/rebuild        | Root or all-enabled scope; explicit fast/thorough/rebuild modes and operation ID |
| Submit/cancel search        | Query, explicit scope, bounded limit, request ID; snapshot results + coverage    |
| Clear search data           | Explicit index/model/preferences selection; coordinated app-owned cleanup only   |

Each long-running channel message carries operation/request ID, generation and relevant root/profile
IDs. UI ignores superseded messages. Result DTOs contain location ID, display path/folder, file version
for image URLs and optional internal distance, not raw tensors or entire catalogs. Expose bounded
snapshot results, not an unbounded IPC dump. Validate query length, limit and ID ownership in Rust.

Use root-aware containment, not raw string prefixes (`/photos` is not `/photos-old`). Reject disabled
roots, mismatched profiles and forged operation references. Use typed errors for unavailable source,
permission denied, model missing/incompatible, partial scan, index corrupt, disk full and cancellation.

Before returning cached matches, validate candidate availability and observation without decoding
every photo. Refill from eligible candidates within a bounded search budget; if exhausted report fewer
results/partial validation honestly. On open/action, existing core APIs validate again. Search snapshots
carry query and index generation so later indexing cannot reorder selection/viewer state silently.

## 9. Delivery tasks and gates

The work is sequential by default. Each task gets a reviewed brief and file ownership after the prior
gate; this draft does not launch agents or authorize concurrent edits.

| Task                                   | Deliverable and exit evidence                                                                                                                                                              | Stop condition                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| T0 — Confirm scope                     | Approved PRD defaults; actual collection/hardware; blueprint scope amendment and agreed interaction additions, with interaction-doc edits applied alongside T6/T7 tests                    | No code until explicit task approval                   |
| T1 — Inference feasibility             | Reference vs Rust outputs; preprocessing specification; complete artifact manifest; CPU dtype/provider/package proof; measured latency, throughput, peak/idle memory and retrieval quality | Review results before choosing backend/model profile   |
| T2 — Index feasibility                 | SQLite/catalog design; scoped exact-search comparison; dimensions tradeoff; 10k/50k/200k catalog timings and storage; selected limits and freshness/path policy                            | Review before freezing schema/DTOs                     |
| T3 — Root/catalog/reconciliation       | Versioned DB and preferences; overlap, partial scans, offline changes, ID/hash reuse, source-safety and race tests                                                                         | Review correctness before background inference         |
| T4 — Installer/runtime/jobs            | Verified/cancellable bundle install; bounded scheduling; lease recovery, pause/resume/unload/cleanup; offline packaged smoke test                                                          | Review lifecycle and browsing impact                   |
| T5 — Search API and action integration | Scoped ranking, stable snapshots, latest-request handling, coverage; explicit save/Trash/undo invalidation                                                                                 | Review backend contract before UI                      |
| T6 — Search/setup/settings UX          | Approved flows and empty/partial/error states; keyboard/selection/viewer regression tests; interaction doc updated with implementation                                                     | Review in native Linux window                          |
| T7 — Linux folder opening              | Approved non-default folder action; cold/warm opening, quoting/URI and invalid-target tests; install/uninstall verification                                                                | Review OS integration separately                       |
| T8 — Integration and release evidence  | Full required checks; native safety/recovery/performance/quality report and remaining limitations                                                                                          | Stop at release gate; no automatic M4 or other-OS work |
| T9 — Optional background indexing      | Not in this release. Opt-in headless indexer from the same binary; Linux systemd user unit; idle/power throttling; lease handover with the app                                             | Only if launch catch-up proves inadequate in real use  |

T1 is a standalone gate. Whether the model retrieves the right photos in Rust, at acceptable speed and
memory, is the largest unknown, and every later task depends on it. Do not start T2 until T1's
quality and performance results have been reviewed.

Windows and macOS ports are separate future tasks covering native path identity, launch events,
permissions, runtime distribution, safe-save/Trash semantics and real installed-app tests. Portability
boundaries here do not certify those platforms or authorize replacing current Linux integrations.

## 10. Verification and acceptance evidence

### Correctness and recovery

Use generated temporary fixtures for all filesystem mutations: offline add/edit/delete; same-path
replacement; same/cross-volume move where the test environment supports it; duplicate content;
overlapping roots; root relocation/reused mount path; permission errors; symlink swaps; scan caps;
cancelled scans; watcher startup race/overflow; in-flight edit; metadata-preserving edit followed by
thorough verification; stale query/job generations; interrupted install; hash failure; disk-full;
interrupted vector commit; restart leases; profile upgrade; model/index removal during work.

Simulate inaccessible/alternate-volume conditions with injected adapters when native fixtures cannot
reproduce them; label simulations honestly. Include genuine installed-OS checks before claiming native
support. No destructive tests against real photo directories and no permanent deletion of user photos.

### Retrieval quality and performance

The spike uses generated/reference fixtures first. A consented, read-only representative collection
may supplement quality evaluation, kept outside the repository unless licensed for redistribution.
Report query set, expected matches, top-k success/recall, exact-vs-quantized deltas, and failure cases.
Include screenshots/documents and multilingual queries if those are desired use cases; do not claim
reliable OCR or multilingual quality without that evaluation.

Record CPU/RAM/storage/OS, cold and warm state, graph/provider/dtype/profile, image dimensions and
distribution. Measure load time, first/warm query p50/p95, scoped vector-search latency, indexed photos
per second, peak RSS, post-unload RSS, model/index/staging disk usage, reconciliation cost and pause
latency. Catalog benchmarks at 200k do not imply that embedding 200k photos was measured.

Preserve the blueprint's existing browsing budgets; UI feedback should meet its 100 ms target even
when results take longer. Set explicit inference/indexing budgets and an acceptable browsing-regression
threshold after T1/T2 on the chosen reference machine. Compare browsing/indexing-on and off with the
same fixtures. No hardcoded “under 8 GB” policy substitutes for peak-memory evidence.

### Required implementation checks

Run the repository's required checks for implementation tasks at the appropriate integration gate,
with targeted checks during development and any task-specific checks recorded in the brief:

```bash
bun install
bun run typecheck
bun run lint
bun run test
bun run build
cargo fmt --check --manifest-path Cargo.toml
cargo clippy --manifest-path Cargo.toml --all-targets --workspace -- -D warnings
cargo test --manifest-path Cargo.toml --workspace
```

Use `bun run tauri:dev` and `bun run tauri:build` for native/dev and installed-package verification on
a real desktop or compatible virtual display. Record actual commands, exit results, fixture sizes,
platform coverage and limitations. Never label an unrun check as passing. This documentation draft
does not claim any new implementation or runtime tests have passed.

## 11. Changes to authoritative docs on approval

- Blueprint: permit optional local retrieval and its disposable persistent index, allow recursive
  reconciliation only under enabled roots, and document Linux-first portability scope. Retain the
  filesystem-source-of-truth, no-import, safe-save, offline-browsing and architecture requirements.
- Interaction contract: approve search entry/exit, selection/focus/shortcut/scope behavior, result
  navigation and folder-opening registration. Update tests in the same implementation change.
- Decisions: record the chosen runtime/storage/profile/path/freshness policy only after the relevant
  evidence is accepted. Link experiments and deliberate limitations.
- Progress/performance docs: add task and measured evidence at implementation time, without rewriting
  unrelated in-flight work. Update AGENTS.md only for an explicitly approved scope/milestone note.

These edits are listed for review; they have not been applied by creating this proposal.
