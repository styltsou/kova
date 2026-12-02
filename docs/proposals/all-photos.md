# Proposal: the "All photos" view

Status: **proposed, not approved** (2026-12-02). Nothing here is built. The technical plan that
breaks this into agent-sized tasks is in [`all-photos-plan.md`](all-photos-plan.md).

## 1. Summary

Today Folio shows the open folder's direct children: subfolders first, then photos. Deep trees
mean a lot of clicking through folders that hold no photos, and the grid looks like a file
browser.

**All photos** is a second way to look at the open folder: every supported photo inside it, at
any depth, in one grid, with no folder tiles. It is still the filesystem: no import, no library
database, no copies. Delete, rotate, edit and undo work exactly as they do now, on the real
files.

Folders view stays, unchanged. The two views are a toggle, and Folio remembers the choice.

## 2. What the user sees

### Switching views

- A two-option segmented control in the title bar, just left of the sort button:
  **Folders** | **All photos** (icons with tooltips). Shortcuts **Ctrl+1** / **Ctrl+2**, like
  Finder's view shortcuts.
- The choice is global and persisted. It is not per folder.
- The breadcrumb, sidebar, back/forward and pinning behave exactly as now. All photos always
  means "everything under the folder in the breadcrumb".

### The grid in All photos

- Only photo tiles. No folder tiles at all.
- **Group by folder** (on by default, a checkbox in the sort menu):
  - Photos are grouped into sections, one per folder that directly holds photos. Folders with no
    photos of their own never appear.
  - Each section starts with a quiet header row: the folder's path relative to the open folder,
    shown as `2024 › Japan › Kyoto`, and its photo count. The open folder's own photos come first
    under its name.
  - Sections are in natural A–Z order of their relative path. Photos inside a section follow the
    chosen sort.
  - Clicking a header opens that folder (staying in All photos), so it narrows the view.
- **Group by folder off**: one continuous grid in the chosen sort, across all folders. The
  hover caption on a tile shows the folder under the file name (`Kyoto · IMG_0412.jpg`).
- The viewer steps through photos in grid order, across folders. Its info panel gains a
  **Folder** row (relative path) that opens that folder when clicked.

### Sorting

The same four keys as now: Name, Date taken, Date modified, File size.

- Name, Date modified and File size are exact as soon as the photos appear.
- Date taken uses dates Folio has already cached, and modification time for the rest, until it
  has read the missing dates in the background. It then reorders **once**, keeping the photo you
  are looking at in place. Progress shows in the title bar's activity area, as today
  ("Reading photo details 1,200 of 18,000"). The next visit is exact immediately, because the
  dates are cached.

### Loading, empty and limit states

- While searching: the title bar activity reads "Finding photos… 12,400", and tiles appear as
  soon as the search finishes. The search is cancelled when you leave the folder.
- Nothing found: "No photos in this folder or its subfolders", with an Open folder button.
- Over the limit (200,000 photos or 50,000 folders by default): Folio shows what it found and
  says "Showing the first 200,000 photos. Open a subfolder to see the rest." Which photos make the
  cut is not guaranteed, because the search runs in parallel.
- Unreadable subfolders are skipped silently; their count is available in the activity tooltip.

### What is skipped

- Hidden files and folders, and symlinks (as now: no loops, no reads outside the open folder).
- Folders containing a `.nomedia` file (the Android convention for "not a gallery folder").
- Folders named `node_modules` or `__pycache__`.

### Live updates

- Added, removed and changed photos anywhere in the tree appear within about a second, as in
  Folders view.
- In trees with more than 10,000 folders (or when the system's watch limit runs out), live
  updates are turned off for that view. The activity area says so, and **F5** refreshes.

## 3. What does not change

- Folders view, including the new dimming of empty folder cards.
- The click, selection and keyboard model (with one addition: arrow keys skip header rows).
- Trash, undo, rotate, edit and save safety.
- Image bytes still travel only through `thumb://` and `media://`, never IPC.
- No database of photos and no import. The metadata cache stays a disposable cache.

## 4. Can it be fast on huge, deeply nested trees? Yes, with five rules

Measured on this machine (16 cores, ext4 SSD, release Rust, Bun's JavaScriptCore for the UI
numbers). **Warm page cache only**: a first visit after boot, from a hard disk, or over the
network will be slower and is not measured yet.

| Work | 20,000 photos / 1,000 folders | 300,000 photos / 10,000 folders |
| --- | --- | --- |
| Walk the tree and stat each photo, 1 thread | 35 ms | 437 ms |
| Same, 8 threads | 6 ms | 83 ms |
| First 500 photos found | < 2 ms | < 2 ms |

| UI work (JavaScriptCore) | 20,000 | 100,000 | 200,000 |
| --- | --- | --- | --- |
| JSON as objects (today's shape): size / parse | 2.9 MB / 14 ms | 14.7 MB / 48 ms | 29.7 MB / 105 ms |
| JSON as compact rows: size / parse + rebuild | 1.0 MB / 13 ms | 5.2 MB / 33 ms | 10.6 MB / 75 ms |
| Natural sort by path in JS | 75 ms | 334 ms | 790 ms |
| Sort by date in JS | 9 ms | 24 ms | 58 ms |
| Delete-key filter with `includes`, 500 selected (today's code) | 29 ms | 119 ms | 259 ms |
| Same with a `Set` | 2 ms | 4 ms | 7 ms |

What this says:

1. **Finding the files is cheap.** Walking the tree is not the bottleneck, even at 300,000
   photos. Use a few threads and plain `std::fs` (no new dependency).
2. **Rust sorts, the UI never does.** Natural sorting is the slowest step in JavaScript. Rust
   already sorts listings; in All photos it also owns grouping and date order, and the UI only
   applies the order it is sent.
3. **Stream compact rows, never one giant JSON blob.** Use a Tauri 2 `Channel`: a folder table
   once, then rows of `[folder id, name, size, modified, kind]` in chunks of about 5,000, in final
   order. The top of the grid is right from the first chunk. Later changes arrive as small deltas
   (removed paths, inserted rows with an anchor), never a full resend.
4. **Read photo details only when needed.** Reading EXIF is the truly expensive part: about 3 ms
   per photo on a cold cache (`docs/perf.md`), and today's metadata loader reads every photo in
   the folder one at a time. At 200,000 photos that would be about ten minutes. So in All photos:
   - width and height are fetched only for tiles on screen;
   - Date taken reads all cached dates with one range query, and reads the rest in the
     background on several threads, at low priority;
   - nothing waits on EXIF before the grid appears.
5. **No O(n²) loops in the UI.** Today's grid does `includes` and `indexOf` over all items on
   keypresses and Delete. That is fine at 500 photos and noticeable at 100,000. Replace them with
   a path-to-index map and sets.

Already fine and reused as is: the virtualized grid (only visible rows exist in the page), the
thumbnail worker pool that serves on-screen tiles first, the disk and memory thumbnail caches,
and scaled JPEG decoding. One gap: when you scroll fast through a huge grid, thumbnail jobs for
tiles already scrolled past still get made. The plan drops those when the queue grows long.

Memory: about 250 bytes per photo in the UI (path strings dominate), so roughly 50 MB at the
200,000 cap. That is why the cap exists.

## 5. Changes to the blueprint and interaction contract (apply on approval)

`Folio_Implementation_Blueprint_v2.md`:

- §2.4 P1 functionality: add "All photos view: every supported image under the open folder, at
  any depth, grouped by folder or continuous (see `docs/proposals/all-photos.md`)."
- §2.5 Explicit non-goals: replace "Recursive 'all photos' timeline." with "A library-wide
  timeline that spans folders the user did not open, or any import/database of photos."
- §9.4: add "In All photos view, the listing is recursive. See the `TreeListing` contract in the
  All photos proposal."
- §13.3 Listing: prefix with "Folders view:" and add a §13.3b "All photos listing" pointing to the
  proposal.
- §13.4 Live updates: add "In All photos view, watch the tree recursively up to 10,000 folders;
  beyond that, live updates are off and the UI says so."
- §24: replace "No recursive scan unless explicitly requested in a future feature." with
  "Recursive scans happen only in All photos view, only under the open folder, never follow
  symlinks, and are bounded and cancellable."
- §29 Roadmap: remove "Recursive 'All photos' timeline" from Browsing.

`docs/interaction.md`: add the view toggle to the title bar order, Ctrl+1 / Ctrl+2 to the
keyboard table, header-row rules (click opens the folder; arrow keys skip headers; headers are
not selectable), and the Folder row in the viewer info panel.

`docs/decisions.md`: record the decision and the two deliberate limits (200,000 photos, 10,000
watched folders).

## 6. Decisions for you

| Question | Recommendation |
| --- | --- |
| Default view for new users | Folders at first; revisit once All photos feels fast on your real library |
| Default grouping in All photos | Group by folder on (instantly correct, keeps the folder-first identity) |
| Sort shared with Folders view, or its own | Its own persisted sort, defaulting to Name A–Z when grouped |
| Where the toggle lives | Segmented control in the title bar, left of sort |
| Shortcuts | Ctrl+1 Folders, Ctrl+2 All photos |
| Skip list | `.nomedia`, `node_modules`, `__pycache__` built in; user exclusions later |
| Limits | 200,000 photos, 50,000 folders, live updates up to 10,000 folders |

## 7. Not in scope

- A timeline of everything across Pictures, Downloads and so on that you did not open.
- User-editable exclusion lists, sticky section headers, month/year headers, and a persistent
  on-disk index of trees. Each is a reasonable follow-up once the basic view is right.
- Batch move/copy (still a non-goal).
