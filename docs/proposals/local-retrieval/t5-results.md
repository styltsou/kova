# T5: Search API and action integration

Status: **approved by the human** (2026-12-07).

## 1. What exists

| Where                                    | Does                                                                                          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| `gallery-core/src/retrieval/search.rs`   | In-memory index (sorted by path, 16-bit vectors), exact ranking, scope planning, disk checks, coverage |
| `gallery-core/src/retrieval/vector.rs`   | 16-bit dot product: F16C/FMA when the CPU has it, a table otherwise; both checked against plain arithmetic |
| `gallery-core/src/retrieval/reconcile.rs` | `refresh_paths`: updates the rows for files Kova itself just changed                         |
| `gallery-core/src/retrieval/service.rs`  | `search`, `cancel_search`, `coverage`, `files_changed`, folder add/remove/pause; the query inbox |
| `gallery-core/src/error.rs`              | Two new error codes: `searchUnavailable`, `invalidQuery`                                       |
| `src-tauri/src/search.rs`                | Commands, DTOs and the `search-status` event                                                   |
| `src-tauri/src/commands.rs`              | Trash, undo, save and rotate report the files they changed to search                          |
| `src/types/search.ts`, `src/lib/bindings.ts` | TypeScript types and wrappers. No UI uses them yet                                       |
| `search-model/examples/search-dev.rs`    | New `search` command: real-model queries from the terminal                                     |

### Commands

| Command                    | Arguments                                | Returns                                                     |
| -------------------------- | ---------------------------------------- | ----------------------------------------------------------- |
| `search_status`            |                                          | Model (state, size, license), activity, folders, coverage   |
| `search_photos`            | `request`, `query`, `folder?`, `limit`   | Results: hits, coverage, query, request, index generation   |
| `cancel_search`            | `request`                                | Withdraws that request and every older one                  |
| `search_add_folder`        | `path`                                   | `added` (with the folders it covers), `addedCovered`, `alreadyListed` |
| `search_remove_folder`     | `path`                                   | `false` when it was not listed                              |
| `search_set_folder_paused` | `path`, `paused`                         | `false` when it was not listed                              |
| `search_set_paused`        | `paused`                                 | Pauses or resumes all background work                       |
| `search_check_now`         |                                          | Asks for a pass                                             |
| `search_install_model`     | progress channel                         | Resolves when installed; `cancelled` if cancelled           |
| `search_cancel_install`    |                                          |                                                             |
| `search_remove_model`      |                                          | Deletes the model and its vectors; folder choices are kept  |

The `search-status` event carries what the worker is doing: runtime state, pass stage and counts,
pause, last error. It is sent at once when the state changes and at most every 250 ms while counts
move. Counts and states only, never paths.

A hit is a file entry like a grid tile (`path`, `name`, `size`, `modifiedAtMs`, `kind`) plus
`score`, so the grid and `thumb://` can use it as it is. Paths that are not UTF-8 are left out, as
in folder listings.

## 2. Rules

- **Exact search over the whole scope.** Every photo in scope is scored; no approximate index.
  Ties are broken by path, so the same index and query always give the same order.
- **Scope.** Search looks only inside listed folders that are available right now. Scoping to a
  folder searches it and everything below it. Folder containment is checked on path components,
  so `/photos` never matches `/photos-old`. A nested listed folder is searched once, through its
  parent.
  - Coverage `full`: the scope lies entirely inside listed folders.
  - `partial`: only part of it is listed (for example, scoping to the parent of a listed folder).
  - `none`: nothing in the scope is listed.
  - Coverage also counts photos searched, still waiting and unusable, and gives each folder's
    state (ready, paused, unavailable) and when its last complete check ran.
- **Results are checked against the disk.** The best candidates are checked by size and
  modification time (no decoding) until `limit` are confirmed. At most `limit × 3 + 20` are
  checked. A changed or missing file is dropped and counted in `staleSkipped`. If the budget runs
  out first, `validationExhausted` says so.
- **Snapshots.** Results carry the query, the request number and the index generation. The index
  is rebuilt only when the catalog has changed (SQLite's `data_version`), so repeating a search
  with nothing changed returns the same generation and the same order.
- **The latest request wins.**
  - Request numbers must grow with each search.
  - A search older than one already seen is refused with `cancelled` at once.
  - A newer search replaces an older one still waiting for the model; the older one ends with
    `cancelled`.
  - An older search whose query was already being embedded also ends with `cancelled`, and is
    never ranked.
  - `cancel_search(n)` withdraws request `n` and every older one, including one being embedded.
- **Queries never wait behind indexing.**
  - The worker owns the model, so queries go to it through a small inbox.
  - It reads the inbox between photos and while a pass is waiting for browsing to go
    quiet.
  - Embedding a query loads the model if it is unloaded. The first query after an idle unload
    pays the load time (§3.1).
  - Ranking runs on the caller's thread, not on the worker.
- **Kova's own changes take effect before the next pass.**
  - After a successful trash, undo, save or rotate, the command passes the changed paths to
    `files_changed`.
  - The worker updates those rows at once: a trashed photo's row is removed, and a replaced
    photo goes back to waiting, so its old vector leaves results.
  - The worker then asks for a pass, which prepares the new version.
  - Changes made by other programs are caught by the per-result disk check until the next pass.
- **Folder changes.**
  - Removing a folder takes its photos out of results at once, because search only looks inside
    listed folders. The next pass forgets them.
  - A paused folder stays searchable as it is.
- **Validation in Rust.**
  - Queries are trimmed. An empty query, or one over 500 characters, is refused with
    `invalidQuery`.
  - `limit` must be 1–100 (`invalidQuery`).
  - A scope folder must exist (`notFound`).
  - With no folders listed, or no model installed, search is refused with `searchUnavailable`
    and a message the UI can show.

### Deviations from the technical plan (§8), for review

- **Folders are addressed by path, not by an opaque root ID.** Rust canonicalizes on add.
  Remove and pause must match a listed path exactly, so they also work for a folder that is
  currently unavailable.
- **Install progress has no operation ID in the DTO.** Only one install can run at a time: a
  second call is refused, and the installer also holds a file lock.
- **Not exposed yet:**
  - "Thorough verify" and "rebuild" modes (`verify` exists in `gallery-core`).
  - A separate "clear index" action.
  - Storage figures in status.

  T6 can add these if the settings design needs them.

## 3. Evidence

### Tests

- **gallery-core** adds 10 tests. They use the T4 fake model, whose vectors come from a photo's
  colour, so ranking can be asserted exactly. They cover:
  - ranking order, trimming, the same order and generation on repeat
  - full, partial and empty scope; an unlisted folder never read
  - invalid queries and limits, a missing scope folder, nothing sent to the model for invalid
    requests
  - no folder, no model
  - a newer search cancelling an older one; old request numbers refused; cancelling during
    embedding
  - queries answered within 2 s while paused and while a pass runs, with partial coverage
  - trash and replace reported by Kova: rows updated before any pass, no stale results, then
    the new version found
  - a deletion Kova did not report, caught by the disk check
  - removing a folder hiding its photos at once
  - a paused folder staying searchable
- The 16-bit dot product is tested on both paths (F16C and table) against plain arithmetic.
- All retrieval tests were run 6 times in a row with no failure (70 tests, ~1.3 s).

### 3.1 Real model (this laptop, release build)

The 70-photo catalog from T4 (`~/Pictures`, read-only, scratch catalog), searched through the
same service with `search-dev search`, using T1's 30 labelled queries:

| Measure                                     | Result                                               |
| ------------------------------------------- | ---------------------------------------------------- |
| Hit@1 / Hit@5                               | 0.77 / 0.93 (T1, same model: 0.80 / 0.93)            |
| First query (loads the model, builds index) | 1.3–2.4 s                                            |
| Later queries (embed + rank + disk checks)  | median 16 ms, at most 23 ms                          |
| Peak memory, model loaded                   | ~800 MB RSS (the T4 figure, while loaded)            |

One query fewer is top-1 than in T1. T1 ranked full-resolution decodes stored as 32-bit floats.
Here photos are decoded at ≥ 448 px (T4) and their vectors stored as 16-bit floats (T2).
Hit@5 is unchanged.

## 4. Not done here

- **UI**: setup, settings, the search field, results, empty, partial and error states. That is
  T6.
- **A long folder check holds queries.**
  - The worker reads the inbox before each photo and while it waits. It does not read it while it
    walks a folder.
  - A first check of a very large folder can therefore delay a query until the walk ends.
  - The wait is bounded at 120 s, after which the query fails with an error.
  - The walk time of a large library has not been measured. If it matters, the walk can read
    the inbox between directories.
- **Request numbers are per app, not per window.** Kova has one window today.
- Not checked in the native window: these commands have only been exercised through Rust tests
  and `search-dev`, not called from the page.
- The porting gaps from T4 still apply.
