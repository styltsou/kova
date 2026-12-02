# Local photo retrieval — UX and product requirements

Status: **draft for discussion, not approved for implementation**. Created 2026-12-02.

Read in order:

1. This document: the product, user journeys, and proposed interaction changes.
2. [System overview](system-overview.md): architecture and tradeoffs.
3. [Technical plan](technical-plan.md): contracts, risks, experiments, and delivery gates.

This proposal does not authorize implementation, M4 polish, dependency changes, or a Windows/macOS
release. The [blueprint](../../../Folio_Implementation_Blueprint_v2.md),
[agent guide](../../../AGENTS.md), and [interaction contract](../../interaction.md) remain authoritative.
Their AI-search exclusion and restrictions on recursive scans need explicit amendment before this
feature is built. Existing unfinished work must be reviewed independently.

## 1. Product intent

Find a local photo by describing its contents, while keeping ordinary folders as the library.

Example queries include “a red bicycle outside a café”, “a screenshot of a terminal error”, and
“snowy mountains beside a lake”. These are desired use cases, not claims about measured model quality.

Folio continues to browse real folders immediately. Search uses an optional index of derived data;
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
| Indexing                                       | Explicitly enabled folders, recursively; opt-in model download                     | Proposed default                     |
| Search scope                                   | Current folder and subfolders by default; explicit “All searchable folders” option | Needs product confirmation           |
| Background work                                | Runs while Folio is open; resumable after restart                                  | Proposed default                     |
| Similar-image queries                          | Later addition using the same index where compatible                               | Deferred                             |
| Videos, audio, generated answers, OCR pipeline | Outside this release                                                               | Proposed exclusion                   |

Collection size, reference hardware, and acceptable first-index duration are unknown. Do not turn
estimates into performance promises until measured.

## 3. Terms and boundaries

- **Open folder:** the location currently being browsed. Opening does not enable indexing.
- **Searchable folder:** an explicitly enabled folder, including its eligible descendants. Internally
  called an index root. It is a remembered filesystem location, not a managed photo library.
- **Search scope:** the locations eligible for a particular query. Scope and indexing permission are
  separate: a query never authorizes indexing another folder.
- **Updating:** reconciling the index with the filesystem, then preparing new or changed photos.
- **Unavailable:** Folio cannot currently access a location. This does not establish that it was deleted.

Places, Pinned, and Recent remain navigation. Pinning a folder does not enable search there. Enabling
search does not pin it or add a new source to All photos. All photos continues to mean the recursive
view under the folder in the breadcrumb.

## 4. First use and searchable-folder management

Proposed entry: **Find photos…** in the main menu, with a proposed **Ctrl+F** shortcut on Linux.
The search field belongs to an explicitly entered search surface in the existing content area. A
compact heading there shows query, scope, and coverage; do not add a second permanent title bar or a
bottom status bar. Final placement needs a UX review before implementation.

On first use:

1. Explain briefly: search runs locally; initial setup downloads a model; photos and queries are not
   uploaded. Show the actual download size from the selected bundle manifest.
2. Offer **Enable search in this folder**, identifying its full location and inclusion of subfolders.
   Enabling a root is an explicit action; dismissing setup continues ordinary browsing.
3. If the model is missing, offer **Download model**. Folder consent may be saved before downloading,
   but photo decoding and indexing wait until setup is complete.
4. Download and indexing progress are nonmodal and cancellable/pausable as applicable. Browsing remains
   usable throughout. Search becomes useful as eligible embeddings are committed.

Settings gains a proposed **Photo search** section with model installation, storage used, searchable
folders, availability, last completed check, preparation counts, and controls to pause/resume, check
for changes, verify contents thoroughly, rebuild the index, and stop indexing a folder.

Overlapping enabled roots do not duplicate results or model work. Removing one root retains coverage
provided by another. A descendant still covered by an enabled parent must say so; removing the parent
is different from excluding one child. Custom exclusions are a later feature.

Explicitly enabling a new location may use the native folder picker. A remembered path does not bypass
OS permissions. A root that moved or became inaccessible offers **Locate folder…**; Folio reconciles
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

Indexing never automatically searches the rest of the machine for a moved file. A file moved outside
all enabled roots disappears from this search once its old location is reconciled. It becomes eligible
again when its new location is enabled and discovered.

## 7. Open folder with Folio

Offer an OS-appropriate way to open a selected ordinary folder in Folio. Cold launch and an already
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
| Expected collection size and storage types                      | Benchmark 10k, 50k, and 200k catalog entries; ask which reflects actual use          |
| Minimum/reference machine and acceptable initial-index duration | Record real CPU/RAM/storage before setting budgets                                   |
| First-release search scopes                                     | Current subtree plus explicitly selected all-enabled scope                           |
| Similar-image input                                             | Defer until text-to-image retrieval is validated                                     |
| Initial setup and search placement                              | Review the journeys above, then approve exact layout/focus/shortcuts                 |
| Behavior for inactive enabled roots                             | Reconcile active/query-relevant roots first; other roots as bounded background work  |
| Model quantization and dimensions                               | Decide from feasibility results, not a fixed RAM threshold                           |
| Portability ambition                                            | Linux delivery first; Windows/macOS architecture readiness without a release promise |

Approval should record the selected scope and defaults here, then authorize one technical task at a
time. It must not be inferred from permission to write this draft.
