# T6: Search, setup and settings UI

Status: **complete, awaiting the human's review in the native Linux window** (2026-12-07). Gate:
T7 (Linux folder opening) does not start until the human has used search in the app.

Decided by the human on 2026-12-07, before building:

| Question  | Decision                                                                                   |
| --------- | ------------------------------------------------------------------------------------------ |
| Placement | A compact bar above the results, in the content area; the title bar keeps its breadcrumb   |
| Entry     | A search button in the title bar, Ctrl+F, and **Find photos…** in the main menu             |
| Escape    | In the field: clear the text, then leave. Outside: clear the selection, then leave          |
| Setup     | A dialog, like Settings                                                                     |

The full behaviour is in the [interaction contract](../../interaction.md#photo-search).

## 1. What exists

| Where                                      | Does                                                                             |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| `src/features/search/search-store.ts`      | Search as a temporary view: enter/leave, request numbers, results snapshot, kept-aside selection |
| `src/features/search/SearchView.tsx`       | The heading (field, scope, count, coverage, Refresh results) and the result states |
| `src/features/search/SetupDialog.tsx`      | First use: explanation, model download size, folders to search                    |
| `src/features/search/SearchSettings.tsx`   | Settings → Photo search                                                           |
| `src/features/search/use-search-status.ts` | Status query, the `search-status` listener, the title bar's activity text          |
| `src/features/search/install.ts`, `open-search.ts` | Model download with progress; Ctrl+F / button / menu entry                 |
| `src/app/*`, `src/hooks/use-app-shortcuts.ts` | Title bar button and menu item, activity, the search view in the shell, keys    |
| `src/features/grid/GalleryView.tsx`        | A `search` mode (folder captions, no groups, own scroll key); scroll kept on unmount |
| `src/features/trash/actions.ts`            | Trash removes results; rotate, save and undo refresh thumbnails and offer Refresh |

No Rust changed in T6.

## 2. Rules

- **Results are a snapshot.** A query runs only on Enter, a scope change or **Refresh
  results** / F5. As indexing progresses, or after a file action, **Refresh results** appears;
  nothing reshuffles by itself.
- **The newest search wins.** Each submission gets a higher request number. An answer for an
  older one is dropped in the page, and Rust also refuses it (T5).
- **Selection is separate.** Entering search keeps the folder's selection and focus aside and
  starts empty. Escape or Close search restores them, and the folder returns to where it was
  scrolled. Opening another folder or view leaves search like any other navigation.
- **No new action paths.** Delete, R, E, saving and Ctrl+Z are the grid's and viewer's own.
- **Honest coverage.**
  - A folder with no searchable folder over it says so, with **Add this folder to search**.
  - Partial coverage, photos still being prepared, unavailable folders and unusable photos are
    named in the heading.
  - With no results the view says "No results available", never "no photos match".
- **Nothing is read before consent.**
  - Setup lists Pictures and the open folder with their full paths. The open folder is not
    pre-ticked when it is Home or `/`.
  - **Not now** changes nothing.
  - Confirming saves the ticked folders, then downloads the model in the background. A toast says
    when search is ready.

## 3. Evidence

- **Frontend:** `bun run test` passes, 338 tests. That includes 15 new tests in
  `describe("photo search (docs/interaction.md)")` and 4 in `src/features/search/search.test.ts`.
  They cover:
  - setup (offered folders, Not now, confirm then download)
  - entering with focus, the title bar change, Enter only, folder scope by default, rank order
  - switching scope; an older answer arriving late
  - the Escape order and the restored selection
  - the viewer stepping in result order and returning to the results
  - Delete through the usual Trash pipeline, with results updated and refresh offered
  - leaving on navigation; the not-searchable and still-preparing states; Settings
- **All existing tests still pass**, including the selection contract, viewer, trash/undo and
  editing blocks.
- **Required checks:** typecheck, lint, Prettier, build, `cargo fmt`, clippy and
  `cargo test --workspace` (380 Rust tests) all pass.

## 4. Not checked, not done

- **Not seen in the native window.** Every flow above is tested in jsdom only. The gate is the
  human using it on Linux: setup and the real ~400 MB download, the first pass, searching while it
  runs, the heading's layout at narrow widths, keyboard focus, and Escape in WebKitGTK.
- **No time estimate in setup.** The PRD (§4.3) asks Kova to measure the model on a few photos
  and estimate the indexing time; T5 has no command for that, and setup shows the download size
  only.
- **Not in Settings yet:** "Verify contents thoroughly", "Rebuild index", "Clear search index",
  storage used, and "Locate folder…" for a moved folder (PRD §4, §8). The backend does not expose
  them yet (T5 §2).
- **Trash then Undo re-prepares the photo.** Trashing a result drops its stored search data at
  once (T5's update for Kova's own changes). Undoing brings the file back, but the photo has to
  be prepared again (~0.15 s each) before search finds it.
- **Background work shows only as the title bar spinner and its tooltip**, as the interaction
  contract requires for transient state. A ~400 MB download therefore has no visible progress bar
  outside Settings.
