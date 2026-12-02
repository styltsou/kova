# Folio — Interaction Contract

These behaviours were **decided by the human** while using the app. They are product
decisions, not implementation details. Do not change them without explicit approval, and when
one does change, update this file and the tests listed beside it in the same change.

Last updated: 2026-12-02.

## Opening and selecting (grid)

The model is a *selection mode*, as in Google Photos or iOS Photos: nothing is checked until
the user asks, and once something is checked a click means "select".

| Situation | Plain click | Ctrl/Cmd+click | Shift+click |
| --- | --- | --- | --- |
| Nothing selected, photo | Opens the viewer. **Does not check it.** | Checks it (enters selection mode) | Checks it (nothing to extend from) |
| Nothing selected, folder | Opens the folder | Checks it | Checks it |
| Selection mode (≥ 1 checked), photo or folder | Toggles it: checks it, or **unchecks it if already checked** | Toggles | Extends a range from the anchor |

- Unchecking the last checked item leaves selection mode; the next plain click opens again.
- **Esc** in the grid clears the whole selection and leaves selection mode.
- Only the first click of a double-click counts (`event.detail > 1` is ignored), because
  opening a folder swaps the grid under the pointer.
- There is no double-click behaviour on tiles.

### The check on a tile

- Idle (no selection): **no check is visible, including on hover.** Hover must never reveal one.
- A checked tile shows a filled accent check.
- In selection mode every *unchecked* tile shows an empty check, always visible.
- Implemented once in `src/features/grid/SelectionCheck.tsx`; `data-selection-check` is
  `hidden` | `empty` | `checked`.

### Viewing never selects

Opening the viewer, stepping through photos, and closing it **never change the selection**.
They only move grid *focus* to the photo being shown, so closing returns to that tile
(`openViewer` in `src/stores/ui-store.ts`).

## Keyboard (grid)

| Key | Action |
| --- | --- |
| Arrows, Home, End | Move focus (Shift extends the selection). In folder sections Up/Down skip headers |
| Enter | Open the focused photo or folder (also in selection mode) |
| Space | Toggle the focused item. Exactly once; key-up activation is cancelled so the button's click does not toggle it back (unverified in WebKit; see `handleKeyUp` in `GalleryView.tsx`) |
| Esc | Clear the selection |
| Delete | Move the selected **photos** to Trash (folders are never trashed; nothing happens without a selection) |
| R / Shift+R | Quick-rotate clockwise / counter-clockwise: the selected photos, or the focused one when nothing is selected |
| E | Edit the focused photo (opens it in the viewer, in edit mode) |
| Ctrl+Z | Undo the last file action: move to Trash, quick rotate, or a saved edit (works in the viewer too, and after the toast is gone) |
| Ctrl+A | Select everything |
| Alt+←/→ | Back / forward through folder history |
| F5 | Refresh (in All photos: search the tree again) |
| Ctrl+1 / Ctrl+2 | Folders view / All photos |
| Ctrl+O, Ctrl+B | Open folder, toggle sidebar |

The viewer owns the keyboard while open (grid shortcuts are ignored except Ctrl+O). Its key
handler runs in the capture phase and stops propagation, because the grid's window shortcuts
re-register as the listing changes and their order is not stable.

## Folders and All photos

- A two-option segmented control (**Folders** | **All photos**) sits just left of the sort button.
  **Ctrl+1** / **Ctrl+2** do the same; both are ignored while the viewer is open. The choice is
  global and persisted. Switching views clears the selection.
- All photos shows every photo under the folder in the breadcrumb, with no folder tiles. It has its
  own sort (Name, ascending, by default) and a **Group by folder** checkbox in the sort menu (on by
  default). With it off, a tile's hover caption reads `folder · name`.
- The viewer steps through photos in grid order, across folders. Its info panel's **Folder** row
  shows the relative path and opens that folder, staying in All photos (for the open folder's own
  photos it returns to the grid).
- Grouped, each folder that holds photos is a section under a header: its relative path
  (`2024 › Japan › Kyoto`; the open folder's own photos use its name) and a photo count. Clicking a
  header opens that folder, staying in All photos. Headers are never focused as grid items or
  selected.
- Each section starts a new row. Up/Down skip headers and keep the column, or take the last tile of
  a shorter row; in the first and last rows they stay put. Left/Right, Home/End, Shift ranges and
  Ctrl+A follow the flat photo order across sections.

## Grid zoom

Ctrl+scroll and trackpad pinch (ctrl+wheel; the page must not scroll), Ctrl `+` / `-`, Ctrl `0`
to reset, and the main menu. There is no zoom slider.

## Viewer

- Opens on a single click or Enter. Esc or Backspace closes it. It opens *below* the title
  bar so window controls stay usable.
- Fit by default; zoom 10%–800% (Ctrl+wheel, `+`/`-`, double-click toggles fit and 100%, `0`
  fits); zoom anchors at the pointer; drag pans.
- Left/Right and Page Up/Down step with no wraparound; two neighbours each way are preloaded.
- `I` toggles the info panel (file facts, and camera/lens/exposure when the file has EXIF).
- Delete (or the toolbar button) moves the photo to Trash and carries on with the next photo,
  else the previous, else returns to the grid. If the move fails the photo stays open. The toolbar hides after 2 s without pointer movement.
- A double-click that opened the viewer must not also zoom it (first 500 ms ignored).

## Speed and loading

- Opening a photo shows the grid's cached thumbnail at full size immediately; the full image
  replaces it only once decoded (no blank frame, no partial paint). Do not reintroduce a
  "Loading…" state that hides an available thumbnail.
- Neighbouring photos are fetched and decoded ahead, two each way.

## Open with

- `folio photo.jpg` (or "Open with Folio" in the file manager) opens the photo's folder and shows
  the photo; `folio some/folder` opens the folder. A second launch goes to the running window.
- Folio is listed for JPEG, PNG, WebP, GIF, BMP and TIFF, never set as the default, and does not
  claim folders.

## Window and title bar

- The window is frameless; `TitleBar` draws everything. Left to right: main menu, sidebar
  toggle, back/forward, plain breadcrumb (no hover background; the folder name is the page's
  only `h1`), a separate pin button, activity, view toggle, sort, theme, window controls.
- There is **no "up one folder" button** (the breadcrumb covers it), **no Folio logo**, **no
  second title row**, and **no bottom status bar**.
- Transient state (selection count, background work, live-update failure) appears only in the
  title bar and only while relevant. Photo counts are not shown in the folder view.
- Folder cards show `N photos · M folders` (or `Empty`); counts come from the lazy
  `folder_summary` command.
- Folders are never hidden for lack of photos. A card with no photos and no subfolders (`Empty`)
  is dimmed: no fill, faded icon and text, full strength on hover, keyboard focus or selection.
  It keeps its place in the order, and nothing is dimmed until its counts have loaded.
- Tooltips use the shared glass `Tip` component (no arrow, never the native `title`). Menus use
  the same glass surface (`src/lib/glass.ts`).

## Sidebar

- A docked panel: inset 8px from the title bar only, flush with the window's left and bottom
  edges, with only the top-right corner rounded, a hairline top/right border and no footer.
- The sidebar toggle shows its state through its icon, not a background: the inner pane of the
  panel glyph widens from the left when the sidebar is open (`SidebarToggleIcon`).
- Section headings are sentence case ("Places", "Pinned", "Recent", "Folders"), never
  all-caps. Rows are 32px tall with a translucent hover and a subtle active tint.

## Surfaces and cursors

- Menus and tooltips share one restrained surface (`src/lib/glass.ts`): mostly opaque, lightly
  blurred, hairline ring, a barely-there shadow. **No inner highlight or gloss, and not highly
  transparent.** Do not imitate Apple's Liquid Glass.
- Keep it minimal: surfaces (menus, tooltips, toasts, sidebar) use `rounded-lg` at most, menu rows
  and tooltips `rounded-sm`/`rounded-md`; panels docked to an edge (sidebar, info panel) carry no
  shadow, only a hairline border.
- The grid keeps the same space (`GRID_PADDING`, 16px) from the title bar, the sidebar (or the
  window edge when it is collapsed) and the right edge.
- Hover and focus colours inside menus are translucent tints of the foreground
  (`bg-foreground/[0.08]`), never solid `bg-accent`, so they blend with the surface.
- Every enabled interactive control (buttons, menu items, links, sliders) shows a pointer
  cursor. This is a base rule in `src/styles/theme.css`; disabled controls keep the arrow.
  Do not give menu items `cursor-default`.
- Breadcrumb separators are nudged 1px down for optical alignment, and every crumb has the same
  horizontal padding so the rhythm is even.

## Editing

Edit mode replaces the viewer's chrome. Everything is a preview until saved; the original is never
touched by previewing.

- Open with **E** (viewer or grid) or the viewer's Edit button. GIFs cannot be edited (editing
  would flatten the animation); the buttons and keys say so instead of failing.
- Tools: rotate left/right, flip horizontal/vertical, a draggable crop frame with eight handles,
  aspect presets (Free, Original, 1:1, 4:3, 3:2, 16:9), undo/redo of edit steps, and Reset.
  Presets are landscape on a wide image and portrait on a tall one; rotating a locked crop swaps it.
- Keys in edit mode: **Enter** saves over the original, **Esc** cancels (unsaved changes are
  discarded without a prompt), **R / Shift+R** rotate, **H** / **V** flip, **arrows** nudge the
  crop 1 px (**Shift**: 10 px), **Ctrl+Z / Ctrl+Shift+Z** undo / redo an *edit step*. Nothing else
  reaches the viewer or the grid while editing. Space is deliberately not bound to save: it would
  also activate a focused toolbar button.
- The rule-of-thirds guides appear only while dragging the crop. The output size is always shown.
- **Save** replaces the original: the original goes to the Trash and the toast offers Undo for 6 s
  (Ctrl+Z later). **Save as copy** writes `name-edited.ext` (`-2`, `-3`, … if taken) and never
  overwrites anything; it is not undoable because nothing was lost.
- A save is refused if the file changed on disk since editing began, and a failed save keeps the
  edit open so nothing is lost.
- Saving keeps the format. Metadata that could not be kept is reported in the toast, not hidden.

### Quick rotate

R / Shift+R rotate without opening the editor, through the same safe replace as a normal edit.
Several photos rotate as one undoable action with progress in the title bar, and a failure on one
file never stops the others (each outcome is reported).

## Trash and undo

- Never permanent: everything goes to the freedesktop Trash.
- Undo works by opaque tokens issued by Rust when a file is trashed or replaced (a recovery
  ledger). The frontend cannot name a file to restore, and a token Rust did not issue does nothing.
- After a move, a toast reads "Moved N photo(s) to Trash" with **Undo** for 6 seconds; Ctrl+Z
  undoes the most recent action later (in-memory history, 20 actions).
- Undoing from the viewer reopens the restored photo. Undo never overwrites a file that
  appeared at the original path; it reports the problem and keeps the item undoable.
- Failures are shown in an error toast; successes in a partly failed batch stay undoable.

## Regression tests

- `src/App.test.tsx` → `describe("selection contract (docs/interaction.md)")` and the `viewer`
  and `application shell` blocks.
- `src/features/edit/*.test.ts` and `describe("editing")` in `src/App.test.tsx` → algebra and crop
  parity with Rust, edit session history, and every edit/rotate flow.
- `crates/gallery-core/tests/editing.rs` and `tests/crash.rs` → saving, metadata, failure
  injection, and a real process kill mid-save.
- `src/features/grid/GalleryView.test.tsx` → row positions stay contiguous across window
  resizes and zoom changes (the virtualizer's cached offsets must be reset when the tile size
  changes), including folder section headers; `src/features/grid/rows.test.ts` covers section rows
  and vertical moves.
