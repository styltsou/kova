# Local photo retrieval — UX and product requirements

Status: **draft for discussion, not approved for implementation**. Created 2026-12-02. Product
direction for identity, scope and background work decided on 2026-12-07 (§2.1). Implementation
approved on 2026-12-07, task by task, starting with the T1 feasibility gate. T1 results:
[t1-results.md](t1-results.md). T2 results: [t2-results.md](t2-results.md).

Maintenance direction approved 2026-12-10: updates should be automatic, consent follows verified
selected-folder moves, and disconnected drives are exempt from the 30-day missing-folder cleanup.
See the [detailed maintenance plan](automatic-maintenance-plan.md) for scope amendments, conservative
retention accounting, implementation tasks and gates. This is planning only; no AM task has started.

Read in order:

1. This document: the product, user journeys, and proposed interaction changes.
2. [System overview](system-overview.md): architecture and tradeoffs.
3. [Technical plan](technical-plan.md): contracts, risks, experiments, and delivery gates.

This proposal does not authorize implementation, M4 polish, dependency changes, or a Windows/macOS
release. The [blueprint](../../../Kova_Implementation_Blueprint_v2.md),
[agent guide](../../../AGENTS.md), and [interaction contract](../../interaction.md) remain authoritative.
Their AI-search exclusion and restrictions on recursive scans need explicit amendment before this
feature is built. Existing unfinished work must be reviewed independently.

## 1. Product intent

Find a local photo by describing its contents, while keeping ordinary folders as the library.

Example queries include “a red bicycle outside a café”, “a screenshot of a terminal error”, and
“snowy mountains beside a lake”. These are desired use cases, not claims about measured model quality.

Kova continues to browse real folders immediately. Search uses an optional index of derived data;
photos are never imported, copied, renamed, or modified by indexing. Removing that index loses search
preparation, not photos or the ability to browse them.

## 2. Discussion baseline and proposed defaults

The human requested local retrieval, selected EmbeddingGemma 2 as the starting model candidate, and
asked for a portable folder-based architecture, folder-opening integration, and recovery from changes
made while the app is closed. No inference backend or detailed interaction is approved yet.

| Area                                           | Proposed first-release behavior                                                    | Status                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------ |
| Retrieval                                      | Natural-language query → supported local images                                    | Proposed default                     |
| Model                                          | EmbeddingGemma 2, text and vision only                                             | Candidate; feasibility gate required |
| Platform                                       | Ship Linux first; preserve boundaries for Windows/macOS                            | Proposed default                     |
| Indexing                                       | Explicitly enabled folders, recursively; Pictures pre-selected at setup; opt-in model download | Decided 2026-12-07         |
| Search scope                                   | Current folder and subfolders by default; explicit “All searchable folders” option | Needs product confirmation           |
| Background work                                | Runs while Kova is open; catches up on launch; resumable after restart; no daemon in this release | Decided 2026-12-07      |
| Similar-image queries                          | Later addition using the same index where compatible                               | Deferred                             |
| Videos, audio, generated answers, OCR pipeline | Outside this release                                                               | Proposed exclusion                   |

Collection size, reference hardware, and acceptable first-index duration are unknown. Do not turn
estimates into performance promises until measured.

### 2.1 Decisions recorded 2026-12-07

1. **No managed library and no whole-computer index.** Kova does not import photos into a central
   folder: that would contradict the folder-first product. It does not index the whole disk either:
   most images there are icons, caches and assets, the first pass would take hours, and it would
   surprise people. Search covers a list of **searchable folders** the user chooses.
2. **Pictures is the suggested starting point.** The setup dialog pre-selects the user's Pictures
   folder (the platform's standard location) and the folder currently open, names both in full, and
   indexes only what the user confirms. Browsing still works everywhere. Searching in a folder no
   searchable folder covers offers **Add this folder to search**.
3. **A photo is tied to its content, not its path.** Kova recognizes a file by the cheapest check
   that settles the question: unchanged path, size and modification time first; the file's on-disk
   ID (to spot renames and moves made while Kova was closed); and a content hash last. The embedding
   belongs to the content. When Kova loses track of a file, the cost is reading it again, not
   running the model again. Kova never writes IDs or tags into photos to track them.
4. **No background daemon in this release.** Indexing runs while Kova is open and catches up when it
   starts. Noticing what changed while Kova was closed is cheap: a folder walk on Linux, and the
   system's change log on macOS and Windows. A daemon would mainly embed new photos before Kova opens.
   The indexer is built so an opt-in **Keep indexing when Kova is closed** mode can be added later as
   packaging, if launch catch-up proves annoying in real use (see the system overview, §4).
5. **Prove the model first.** The inference feasibility task (T1) runs on its own, and no catalog,
   indexing or UI work starts until its retrieval-quality results are reviewed.

### 2.2 Search models: a short tested list, chosen by the user (decided 2026-12-07)

After T1 ([results](t1-results.md)), search models are interchangeable:

- Kova ships a short list of models it has tested. Each entry pins the exact download (revision,
  files, sizes, checksums, licence) and has its own preprocessing implemented and tested in Rust.
  Users cannot add arbitrary models.
- **Fast:** SigLIP 2 base (about 410 MB). Indexes a library in minutes on a laptop CPU; good on
  photos, weaker on screenshots. The default, and the only model in the first release.
- **Best quality:** EmbeddingGemma 2 (about 540 MB at 8-bit). Better on screenshots, text inside
  images and long or multilingual queries, but hours to index on a laptop CPU. Added once the
  installer and model switching work.
- Kova shows each model by its own name, with its trade-off under it (decided 2026-12-10): "SigLIP 2
  Base", not "Fast". "Fast" and "Best quality" are this document's shorthand only.
- Every stored vector records the model profile that made it; search uses one profile at a time and
  never compares vectors across profiles.
- Setup downloads Fast, measures it on a few of the user's photos, and shows an estimate for the
  selected folders. Best quality is offered with its own estimate on request, not downloaded up front.
- Switching models in Settings downloads the new model and builds its index in the background. The
  old index keeps answering searches until the new one is complete; then the old model and its
  vectors are removed.
- Built on 2026-12-12 ([model-switching-plan.md](model-switching-plan.md), approved 2026-12-10):
  EmbeddingGemma 2 is offered next to SigLIP 2 Base, chosen in setup or with **Use** in Settings.
  The setup estimate and "measures it on a few of the user's photos" are still not built.

## 3. Terms and boundaries

- **Open folder:** the location currently being browsed. Opening does not enable indexing.
- **Searchable folder:** an explicitly enabled folder, including its eligible descendants. Internally
  called an index root. It is a remembered filesystem location, not a managed photo library.
- **Search scope:** the locations eligible for a particular query. Scope and indexing permission are
  separate: a query never authorizes indexing another folder.
- **Updating:** reconciling the index with the filesystem, then preparing new or changed photos.
- **Unavailable:** Kova cannot currently access a location. This does not establish that it was deleted.

Places, Pinned, and Recent remain navigation. Pinning a folder does not enable search there. Enabling
search does not pin it or add a new source to All photos. All photos continues to mean the recursive
view under the folder in the breadcrumb.

## 4. First use and searchable-folder management

Entry (decided 2026-12-07, with T6): **Find photos…** in the main menu, **Ctrl+F**, and a search
button in the title bar. The search field belongs to an explicitly entered search surface in the
existing content area. A compact heading there shows query, scope, and coverage; no second
permanent title bar or bottom status bar. First use opens a setup dialog. Escape clears the field's
text, then the selection, then leaves search. The implemented behaviour is recorded in the
[interaction contract](../../interaction.md#photo-search).

On first use:

1. Explain briefly: search runs locally; initial setup downloads a search model; photos and queries
   are not uploaded. Show the actual download size from the model's manifest. Fast is pre-selected;
   where more than one model ships, the others are listed with their size and trade-off (§2.2).
2. Offer the folders to make searchable: the Pictures folder and the open folder, pre-selected, each
   shown with its full location and a note that subfolders are included. The user can untick either
   or add another. Nothing is indexed until the user confirms; dismissing setup continues ordinary
   browsing. A missing Pictures folder is simply not offered. The open folder is offered but not
   pre-selected when it is the home folder or a filesystem root, and is not listed separately when
   Pictures already covers it.
3. If the model is missing, offer **Download model**. Folder consent may be saved before downloading,
   but photo decoding and indexing wait until setup is complete. Once installed, Kova measures the
   model on a few photos from the selected folders and shows an estimated indexing time.
4. Download and indexing progress are nonmodal and cancellable/pausable as applicable. Browsing remains
   usable throughout. Search becomes useful as eligible embeddings are committed.

Settings gains a proposed **Photo search** section (named **AI Search** since 2026-12-10) with the
search model (current choice, size, and switching per §2.2), storage used, searchable
folders, availability, last completed check, preparation counts, and controls to pause/resume, check
for changes, verify contents thoroughly, rebuild the index, and stop indexing a folder. Pause and
resume apply to all preparation at once; per-folder pausing was built in T6 and removed on
2026-12-10 (`docs/decisions.md`).

Overlapping enabled roots do not duplicate results or model work. Removing one root retains coverage
provided by another. A descendant still covered by an enabled parent must say so; removing the parent
is different from excluding one child. Custom exclusions are a later feature.

Explicitly enabling a new location may use the native folder picker. A remembered path does not bypass
OS permissions. A root that moved or became inaccessible offers **Locate folder…**; Kova reconciles
the replacement rather than assuming it contains the same files.

## 5. Query and result behavior

- Submit with Enter. Do not perform inference on every keystroke. A new submission supersedes the old
  request; older results cannot overwrite the latest query or scope.
- Show **This folder and subfolders** with a readable location by default. If approved, switching to
  **All searchable folders** is explicit and includes only enabled, available roots.
- If no root covers the current folder, offer enablement. If coverage is only partial, identify it;
  never imply the entire subtree was searched.
- Search results are ranked by relevance. The proposed initial bound is 100 results per submission,
  with copy such as “Top 100 matches”; the exact bound is confirmed after measurement.
- A match score is not a probability and is not shown as a confidence percentage. “No strong matches”
  copy requires a validated threshold; initially say “No results available” only when there are no
  eligible results, and invite refinement when results are weak.
- Results use existing thumbnail/media protocols. Each tile can expose filename and containing folder
  through the existing caption treatment, with full location available through details/reveal.
- Search is a temporary view. Leaving it restores the prior folder, view mode, scroll, and selection.
  Entering search starts its own selection context. Selection and opening then follow the existing
  contract: viewing does not select, Delete acts only on selected photos, and folders are not trashed.
- The viewer follows the submitted result order. Keep that order stable while more files are indexed;
  offer **Refresh results** rather than silently reshuffling selected or viewed photos. Invalidated
  entries may be removed; opening a disappeared file uses the existing recoverable error behavior.
- Entering edit mode, saving, Trash, and undo use the existing pipelines. Search does not introduce
  another implementation of these actions.

Proposed Escape order: dismiss an open popup first; while editing query text, preserve normal text
editing; outside text entry clear an active search selection first, then leave search. Viewer/edit
mode and Settings retain their existing key ownership. Final shortcut/focus behavior must be added to
the interaction contract and its regression tests together after approval.

## 6. Coverage, freshness, and failures

| Situation                              | User-visible behavior                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Model absent/downloading               | Explain setup; show bytes or indeterminate progress; browsing remains available                          |
| First index running                    | “Preparing photos: 1,200 ready”; show discovered total only when known                                   |
| Index partially prepared               | Search ready photos and label results incomplete; a zero-result query is not proof of no matching photos |
| Checking changes after reopening       | “Checking for changes…”; existing matches may be offered as not yet fully checked                        |
| Changed photo awaiting preparation     | Exclude its known-stale embedding; show it normally in filesystem browsing                               |
| Drive disconnected / permission denied | Mark unavailable and omit from current search; retain index and explain reduced coverage                 |
| Watch limit or scan cap reached        | State that updates or coverage are incomplete; offer refresh or a narrower root                          |
| Corrupt/unsupported image              | Skip that item with an inspectable reason/count; continue other work                                     |
| Download/disk/index failure            | Clear error and retry/rebuild action; ordinary browsing still works                                      |
| Paused or app closed                   | Retain completed work; resume safely later, with pending changes rechecked                               |

Freshness is bounded by the most recent check. A fast check compares metadata and can miss content
changes that preserve those attributes. **Verify contents thoroughly** rereads and hashes eligible
files; it is slower. Neither operation promises a permanent snapshot of files other programs may
continue modifying.

Renaming or moving a photo within the searchable folders keeps its search data: Kova recognizes it
at the new location without running the model again, whether the move happened while Kova was open
or closed. A copy reuses the original's search data once its content is confirmed identical.

Indexing never automatically searches the rest of the machine for a moved file. A file moved outside
all enabled roots disappears from this search once its old location is reconciled. It becomes eligible
again when its new location is enabled and discovered.

## 7. Open folder with Kova

Offer an OS-appropriate way to open a selected ordinary folder in Kova. Cold launch and an already
running instance must produce the same validated open-folder request. Opening a folder this way
does not download the model or enable indexing.

Linux is the first delivery target. The integration must not change the default folder handler.
Windows/macOS registration, native event delivery, permissions, and packaging are separate later
acceptance gates; the shared open-request contract is designed now. Exact menu placement depends on
the OS/file manager. This proposal does not include managed Apple Photos libraries or cloud-only files.

## 8. Privacy and storage controls

- Model acquisition is the only required network activity. After installation, embedding and search
  operate offline. No telemetry or remote inference is introduced.
- Filenames, paths, embeddings, and query data can be sensitive. Store index/configuration under the
  app's own user directories, avoid routine full-path logging, and do not persist query history by
  default. An embedding is derived data, not anonymized data.
- **Remove downloaded model** cancels/drains model work and removes model artifacts; retained index
  data is clearly described as unusable for fresh queries until a compatible model is installed.
- **Clear search index** removes derived vectors/catalog/jobs while retaining searchable-folder
  preferences. **Disable photo search and remove its data** also clears those preferences and the
  model. These controls never touch original photos or existing file-recovery records.
- **Stop indexing this folder** removes that root's membership/jobs. Data used by another enabled root
  remains. Unreferenced data is eligible for cleanup; storage reclamation must be accurately reported.

## 9. Product acceptance criteria

1. Fresh install, declined setup, failed download, or missing index: folder browsing still works.
2. Opt-in names the indexed location and never expands silently to Home, other Places, or the disk.
   Pre-selected folders are indexed only after the user confirms them.
3. A useful, human-reviewed set of text queries retrieves expected photos within the agreed top-k;
   the same evaluation detects regressions across quantization and preprocessing changes.
4. Partial preparation, stale checks, scan limits, and unavailable roots are distinguishable from a
   complete, up-to-date search. Results never suggest unavailable paths are currently usable.
5. After offline adds/edits/moves/deletes and a successful reconciliation, results reflect the current
   eligible filesystem. Disconnected drives and incomplete scans do not erase retained indexes.
6. Opening, editing, Trash, undo, focus, and return navigation satisfy the existing interaction/safety
   contract plus the explicitly approved search additions.
7. Cancel, pause, restart, and rebuilding do not corrupt completed work or mutate original photos.
8. Active indexing stays within agreed CPU/memory/I/O budgets and preserves existing browsing budgets.
9. The Linux folder action works with paths containing spaces/non-ASCII characters, both cold and warm,
   without taking over the default folder association.

## 10. Decisions needed before implementation

| Question                                                        | Starting recommendation                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Expected collection size and storage types                      | Benchmark 10k, 50k, and 200k catalog entries; ask which reflects actual use, and whether photos live under Pictures, elsewhere in Home, or on external drives |
| Library model                                                   | **Decided:** searchable folders; no import, no whole-disk index (§2.1)               |
| Default searchable folders                                      | **Decided:** Pictures and the open folder pre-selected, confirmed by the user (§2.1) |
| Indexing while Kova is closed                                   | **Decided:** not in this release; daemon-ready design, opt-in mode later (§2.1)      |
| Minimum/reference machine and acceptable initial-index duration | Record real CPU/RAM/storage before setting budgets                                   |
| First-release search scopes                                     | Current subtree plus explicitly selected all-enabled scope                           |
| Similar-image input                                             | Defer until text-to-image retrieval is validated                                     |
| Initial setup and search placement                              | Review the journeys above, then approve exact layout/focus/shortcuts                 |
| Behavior for inactive enabled roots                             | Reconcile active/query-relevant roots first; other roots as bounded background work  |
| Model quantization and dimensions                               | Decide from feasibility results, not a fixed RAM threshold                           |
| Portability ambition                                            | Linux delivery first; Windows/macOS architecture readiness without a release promise |

Approval should record the selected scope and defaults here, then authorize one technical task at a
time. It must not be inferred from permission to write this draft.
