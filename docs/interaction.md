# Kova — Interaction Contract

These behaviours were **decided by the human** while using the app. They are product
decisions, not implementation details. Do not change them without explicit approval, and when
one does change, update this file and the tests listed beside it in the same change.

Last updated: 2026-12-12 (grid-to-viewer photo transition).

## Hover and window focus (2026-12-10)

- Leaving the app window, losing window focus or hiding the window clears pointer-owned UI:
  the floating sidebar preview, pending preview timers, grid video playback, pointer tooltips,
  the video scrubber's hover time and the volume hover expansion. Moving between controls inside
  the app is not a window exit. The saved sidebar preference and viewer playback are unchanged.
- Hover colours, tile captions and folder hover effects are suspended across the whole document,
  including portals, until fresh mouse/pen input arrives inside the active window. Focus or
  visibility returning alone never revives stale hover. Touch does not enable hover.
- Selected tiles keep their captions and checks. Keyboard focus, focus rings, focus captions,
  keyboard tooltips and focus-expanded video controls remain available independently of hover.
- Tests: `src/lib/hover.test.ts`, `src/hooks/use-sidebar-peek.test.tsx`,
  `src/components/ui/tooltip.test.tsx`, `src/features/grid/GalleryView.test.tsx` and
  `src/features/viewer/VideoPlayer.test.tsx`; selection and focus retention in `src/App.test.tsx`.
  Native Linux exit/focus behavior and the CSS rendering still require a native-window check;
  Windows/macOS must verify their webviews separately.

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
- **Right-click** (revised 2026-12-12): moves focus to the tile and opens its menu, but never
  checks it or changes the existing multiselection. Its menu always acts only on that tile,
  even when the tile is checked (see Image context menu).
  Right-clicking empty gallery space opens the folder menu without changing the selection.

### The check on a tile

- Idle (no selection): **no check is visible, including on hover.** Hover must never reveal one.
- A checked tile shows a filled accent check. The accent is the website's violet (2026-12-07, see
  `docs/decisions.md`): `text-kova-accent` for rings, fills, icons and switches, and
  `text-kova-accent-text` for words. Both are lighter on the dark theme (`#9061ff` and `#a07cff`
  against the light theme's `#7437f5` and `#6427df`) so they hold their contrast on the dark sidebar.
- In selection mode every *unchecked* tile shows an empty check, always visible.
- Implemented once in `src/features/grid/SelectionCheck.tsx`; `data-selection-check` is
  `hidden` | `empty` | `checked`.

### Video tiles

- A video tile shows only the duration (`0:42`, `1:03:10`) on a frosted glass pill bottom-right,
  with no play glyph. It has the same 12 px text, 16 px line height and padding as the name pill
  (2026-12-11). The pill is left out until the duration is known. The two share the bottom row;
  the name shortens to leave the badge room.
- If no frame can be made, the tile shows a neutral film icon and "No preview", never a blank or
  broken tile. This fallback appears immediately while the thumbnail loads and retries, and is
  replaced when a frame arrives (2026-12-11). In gallery tiles the icon is 32 px and the text is
  12 px; folder preview prints use a fixed 16 px icon and 9 px text, independent of tile size.
  In folder prints the icon and caption are centred inside the **whole print**, including the
  part behind the glass, and tilt with it (clarified 2026-12-11). The folder's glass naturally
  blurs the covered portion, like photo previews. Both sizes use a Film SVG drawn on their
  actual display pixel grid (16 or 32 units), with unsmoothed straight rails and full muted
  foreground contrast, rather than enlarging the 24-unit Lucide glyph (2026-12-11).
- Everything about videos in this document applies to a build with video support, which is off by
  default (2026-12-28, README "Video support"). Without it video files are not shown or counted,
  and Settings → Videos, the "Hide videos" command and the video shortcuts do not exist.
- **Show videos** (Settings) off leaves videos out of the grid in both views.
- Selection, focus, Delete and Ctrl+Z treat videos like photos.

### Tile hover

- Hover is a quiet affordance, never a fill: photos and folders share one hairline inset ring
  that goes from 5% to 20% foreground (white in dark mode), faded in over 150ms. On photo tiles
  the ring is drawn by `::after` above the image; an inset ring on the button itself paints under
  the `<img>` and is invisible.
- Photos also show their name (12 px) on a frosted glass pill at the bottom left, like the folder
  card's front (changed 2026-12-06; it was a bottom gradient). Below 240 px in column width,
  photo and video tiles omit the name pill, even when selected, and show the full caption in the
  shared glass tooltip on hover or keyboard focus instead (2026-12-11). All tiles switch together,
  including short masonry tiles. Pointer tooltips follow just above the cursor, kept within the
  window; keyboard tooltips stay anchored to the tile. The first pointer tooltip waits 600 ms;
  subsequent tooltips open instantly within a 500 ms handoff window. Cursor labels have no
  entrance/exit motion and centre using their own width immediately, avoiding a position jump
  between items or across the grid gaps (2026-12-11). One shared pointer tooltip stays mounted
  across items and remains visible for up to 100 ms in a gap; it follows the cursor through that
  gap, then updates its caption in place on the next tile. Leaving longer hides it. Click,
  scroll, Escape, window blur and unmounting its tile dismiss it immediately. Larger tiles keep the
  pill. The pill rises in from below the
  tile's edge over 220ms with the strong ease-out and drops back out over 150ms; with reduced
  motion it only fades. It stays up on a selected tile and on keyboard focus. Folders darken their
  back panel and lift their prints (see the folder card below). Neither reveals the check.

### Hover to play (video tiles)

Owned by `GalleryView` (one preview app-wide); drawn by `HoverPreview.tsx`. Works in Grid,
Masonry and All photos.

- **Start:** 300ms after the pointer last *moved* over a video tile (`pointermove`, never
  `pointerenter`, never keyboard focus). Further movement restarts the wait; a move to the same
  spot (the browser reporting a scroll) does not count. Only one tile plays at a time.
- **Preload:** 100ms after the pointer reaches a video tile, its preview starts loading, hidden
  and paused at the first frame, so it plays at once when the 300ms rest ends (without the preload
  it took 200–500ms more). Leaving the tile unloads it.
- **Cancelled by:** the pointer leaving the tile or the grid, any scroll (and no start within
  200ms of the last scroll), any key press (a modifier alone does not), a drag, a held or
  non-primary button, the viewer or Settings opening, or **Settings → Play videos on hover** being
  turned off. It does not resume by itself.
- **Looks:** a muted looping `<video>` over the thumbnail with the same `object-cover` crop. It
  loops by seeking back to the start on `ended`, never with the `loop` attribute, which makes
  WebKitGTK's `pause()` block the page for seconds (2026-12-09). It
  stays invisible until its frames are moving (from the start of the clip), then fades in over
  120ms (`ease-out`). No
  spinner, no black flash. The duration pill counts down the time left (whole seconds, rounded
  up) and a 2px white line grows along the tile's bottom edge (driven by `requestAnimationFrame`
  only while mounted).
- **Gives up quietly** if nothing plays within 1.5s of the rest ending, or on a load error: the tile keeps
  its thumbnail and the path is not tried again this session. Videos whose codec `canPlayVideo`
  rejects never start.
- **Click:** a plain click on a *playing* tile stores `videoResume { path, timeMs }` and opens the
  viewer as usual (it carries on from there, with sound). Ctrl/Shift clicks select as before and
  leave the preview playing.
- Unmounting pauses, removes the `src` and calls `load()` so the decoder is freed at once.

### Viewing never selects

Opening the viewer, stepping through photos, and closing it **never change the selection**.
They only move grid *focus* to the photo being shown, so closing returns to that tile
(`openViewer` in `src/stores/ui-store.ts`).

## Keyboard (grid)

| Key | Action |
| --- | --- |
| Arrows, Home, End | Move focus (Shift extends the selection). In folder sections Up/Down skip headers. In the Masonry layout Up/Down move to the neighbouring tile in the same column; Left/Right/Home/End and Shift ranges keep the flat item order |
| Enter | Open the focused photo or folder (also in selection mode) |
| Space | Toggle the focused item. Exactly once; key-up activation is cancelled so the button's click does not toggle it back (unverified in WebKit; see `handleGridKeyUp` in `src/features/grid/interaction/grid-keyboard.ts`) |
| Esc | Clear the selection |
| Delete | Move the selection to Trash, photos and folders together (nothing happens without a selection). A selection with a folder, or 20 or more photos, asks first (see Trash confirmation) |
| R / Shift+R | Quick-rotate clockwise / counter-clockwise: the selected photos, or the focused one when nothing is selected. Videos are skipped: a single video shows "Videos can't be rotated or edited"; in a mixed selection the photos rotate and a toast says how many videos were skipped |
| E | Edit the focused photo (opens it in the viewer, in edit mode). On a video it shows "Videos can't be rotated or edited" |
| Ctrl+C | Copy the selected photos and videos (or the focused one when nothing is selected) to the clipboard as files; folders in the selection are left out. Text fields keep their own copy |
| F2 | Rename the one selected or focused photo, video or folder (Ctrl+R was not used: R rotates and Ctrl+R reloads web views) |
| Ctrl+D | Duplicate the selected photos and videos, or the focused one: a copy next to each, named "name copy", then "name copy 2", and selected afterwards. Folders are ignored (see Duplicate and paste) |
| Ctrl+V | Paste the photos and videos on the clipboard into the open folder (see Duplicate and paste). Not in a text field, the viewer, or search results |
| Ctrl+Z | Undo the last file action: move to Trash, quick rotate, a saved edit, folder rename or flatten (works in the viewer too, and after the toast is gone) |
| Ctrl+A | Select everything |
| Alt+←/→ | Back / forward through folder history |
| F5 | Refresh (in All photos: search the tree again). F5 only: no menu or palette entry (2026-12-11) |
| Ctrl+1 | Toggle Flat view |
| Ctrl+2 | Toggle Layout: Grid / Masonry |
| Ctrl+, | Open Settings (also **Settings…** in the main menu); Escape closes it |
| Ctrl+K / Ctrl+P | Command palette (see Command palette) |
| Ctrl+F | Find photos: opens the search field over the current folder, or its setup when search is not set up; with the field open it closes it (see AI Search) |
| Ctrl+O, Ctrl+B | Open folder, toggle sidebar |
| Ctrl+/ | Show the keyboard shortcuts (also **Keyboard shortcuts** in the main menu and the palette's Actions) |

The viewer owns the keyboard while open (grid shortcuts are ignored except Ctrl+O). Its key
handler runs in the capture phase and stops propagation, because the grid's window shortcuts
re-register as the listing changes and their order is not stable.

### Keyboard shortcuts dialog

- **Ctrl+/**, **Keyboard shortcuts** in the main menu, or the palette's **Keyboard shortcuts**
  opens a modal listing every shortcut, grouped in balanced columns (**General**, **Photos** and
  **Grid view** left, **Photo & video viewer**, **Video controls** and **Editing** right, with
  **Editing** last; stacked in that order on narrow windows). On wide windows (1280px and up) it
  widens and uses three columns instead (**General** with **Grid view**, **Photos** with **Photo
  & video viewer**, **Video controls** with **Editing**). Keys are drawn as keycaps in a fixed
  right-aligned column. It is
  anchored 8vh from the top, at the command palette's place, not centred (decided 2026-12-11), so
  the header and search field stay put as filtering shrinks the list below them. It layers above
  the grid, the viewer and edit mode, and owns the keyboard while it is open; Escape, the close
  button or Ctrl+/ dismisses it. Settings, the search setup dialog and the command palette take
  their keys first. The header stays fixed while the list scrolls. It appears in one frame,
  without the entrance zoom and fade other dialogs use, because it is reached from the keyboard
  and opened repeatedly (decided 2026-12-09).
- **Search** (decided 2026-12-11): a field under the title takes the focus on opening and filters
  the list by group heading, action name or keys (`rotate`, `ctrl+k`, `left` or `ctrl k` all
  work; separators are ignored). Groups with no matches are hidden, and a query with no matches
  says so. The field's clear button (shown only with text) restores the full list and keeps the
  focus. Each opening starts unfiltered. Escape still closes the dialog with text in the field.
  Any text turns the context emphasis below off, so a deliberate match is never dimmed.
- **Context emphasis** (decided 2026-12-11): in the unfiltered list, the groups that do not apply
  where the dialog was opened are de-emphasized at reduced opacity, never hidden. Each surface
  keeps the groups above it: from the grid, **Editing**, **Photo & video viewer** and **Video
  controls** are dimmed; from the viewer, **Editing** and **Grid view** are dimmed, plus **Video
  controls** unless the open file is a video; while editing, **Grid view**, **Photo & video
  viewer** and **Video controls** are dimmed. **General** and **Photos** stay full throughout,
  because the palette, Settings, Open folder, Edit, Rotate, Delete and Undo work in the viewer
  too.

## AI Search

Called photo search until 2026-12-10. Decided 2026-12-07 (T6, `docs/proposals/local-retrieval/`); reworked 2026-12-08 after the T6
review. Folder search is a field over the grid, not a view of its own and not a third view mode.
Searching everything (global search) will get its own design later.

- **Entry:** **Ctrl+F** or the search button in the title bar (left of sort, pressed while the
  field is open). Each opens the field over the current folder, focused, with or without AI
  Search, because colors search on their own (decided 2026-12-12, replacing the setup dialog on
  the first Ctrl+F). Either one closes the field again when it is open. There is no menu entry.
  Ignored while the viewer, Settings or the setup dialog is open.
- **Words need AI Search; colors do not** (decided 2026-12-12). Words typed while no model is
  installed search nothing: the folder's grid stays, and the field says "Set up AI Search to search
  by words" with **Set up AI Search**, which opens the setup dialog.
- **Colors** (color T5, decided 2026-12-12, `docs/proposals/color/t5-design.md`) are typed as hex
  codes among the words: `#` and six hex digits, or the short `#fa0`, case ignored. Without the
  `#` it stays a word (`facade`, `c0ffee`). **Color names** (decided 2026-12-13) are typed the same
  way: `#red`, `#orange`, `#yellow`, `#green`, `#blue`, `#purple`, `#pink`, `#black`, `#white`:
  the basic colors only (decided 2026-12-20, T6; teal, brown, beige and gray were dropped, and
  `#brown` is now a word). A name is a ballpark, not one color: it searches a broad, soft band
  (`#blue` finds navy, denim, sky and steel alike; teal counts for both `#green` and `#blue`), not
  an object of that color. A hex code searches a small area around it. A photo is found only when
  **the color covers a real part of it**: a hex code or a hued name at least 5% of the photo,
  `#black` or `#white` at least 20%, with or without words (decided 2026-12-20, T6), so a speck of
  red does not make a photo red. Its pill shows a dot of a typical
  shade and the name. Names are not CSS colors: there is no `#papayawhip`, and `#blue` is not
  `#0000ff`. A code becomes a **pill** once finished: when the
  cursor is no longer in it or at its end (a space typed after it), or at once on paste, Enter or
  leaving the field, so `#fa0` does not turn into a pill on the way to `#fa0c3e`. Pills gather
  before the words in typed order: a rounded capsule with a dot of the color and its hex in a
  small monospace. Up to five; a sixth code stays text and the field says "Up to 5 colors". A
  color already there is not added twice. **Backspace** at the start of the words turns the last
  pill back into text (the cursor after it; a name comes back as `#blue`). **Left** at the start of the words, or a click,
  selects the last pill (pills are not in the tab order); Left and Right move between pills and
  back to the words, **Down** goes on to the results (T6b, below), **Backspace** or **Delete** removes the selected one, and so does the **×**
  that opens inside the selected pill (decided 2026-12-13; the mouse can remove one pill without the
  keyboard, and the field takes focus back). Keys a pill handles do not reach the window's
  shortcuts, so Delete on a selected pill never moves photos to the Trash. Typing goes on in the
  words. Clear removes the words and the pills. Text that is only a color code on its way (`#`,
  `#c0`, `#c0392b`, `#bl`) searches nothing yet, so typing a code shows no "nothing found" before it
  becomes a pill; Enter searches the text as it is. There is no picker and no search action on the
  info panel's swatches: a swatch's copied hex is pasted here.
- **The field** appears at the top left of the content area, above the grid: a search icon and a
  line of text (placeholder "Search <folder>"). The human chose the solid version on 2026-12-11
  after trying glass. It is an ordinary row in the layout, with square corners and no glass edge;
  photos scroll below it. Result count, coverage notes, errors and Refresh results sit beside the
  text. The spinner replaces the search icon while searching; Clear appears only with words or
  colors in the field. With colors the placeholder is empty.
  The row is 42px: 10px above a 32px field. The grid retains its normal 10px top padding, including
  a clear gutter below the search row while scrolled. The search icon aligns with the title-bar
  menu button and the 32px Clear slot sits 4px from the right edge, under the window's Close button.
  Opening and closing the row move the grid with its height; no grid padding is collapsed or animated.
- **The grid stays.** Opening the field changes nothing below it: the folder's tiles, selection,
  scroll and sort stay as they were while the field is empty or a search is running.
- **Searching** (decided 2026-12-09): the same search as the command palette's Search tab, scoped
  to this folder; both run through one entrypoint (`startSearch` and `rankAnswer` in
  `src/features/search/scoped-search.ts`). Names search as you type; photos close in meaning
  follow after a 300 ms pause, or at once on Enter. A new search replaces the previous one, and an
  older answer never overwrites a newer one. Results are capped at 100 ("Top 100 matches"); scores
  are never shown. **Colors alone** search the folder and its subfolders for photos that have
  every color, the most of it first (equal: newest first), at once (no pause); videos are not
  searched. **Words and colors** (decided 2026-12-20, T6): the words find and order, the colors
  filter: the word results (names and meaning, up to 100 of each), keeping only the photos with
  every color, **in the words' order** (`field-search.ts`). Folder cards drop
  out, since folders have no colors. Where words cannot search (no model, or a folder no searchable
  folder covers), the colors search on their own and the field says why.
- **Scope** is always the folder the field was opened over and its subfolders. There is no scope
  switch. A folder no searchable folder covers says so beside the field ("This folder isn't
  searchable yet") with **Add this folder to AI Search**, and its grid stays.
- **Results** replace the folder's grid in place, in the palette's order: subfolders whose name
  matches, as folder cards; then photos whose names match strongly (the whole name, its start, or a
  word in it), photos close in meaning, and names that contain the text anywhere else; each photo
  once, captioned with its folder's name like All photos without grouping. Photos below the
  model's close-match floor never show (decided 2026-12-10): when nothing reaches it, the grid area
  shows the empty state below. Sort gives way to a
  static **Relevance** label while results show (results are ranked, not sorted). Results are a
  snapshot: indexing never reshuffles them. **Refresh results** (or F5) runs the query again when
  indexing has progressed or files changed.
- **Coverage:** beside the field, it says when only part of the folder is searchable, how many
  photos are still being prepared, which folders are unavailable, and how many photos could not
  be prepared. With colors it says "Reading colors of N photos" while palettes are being read and
  "Only the first 200,000 photos were searched" for larger folders. It never says no photo
  matches. While colors are being read the field asks every 3 seconds how many still wait, and
  offers **Refresh results** once fewer do; results never reshuffle by themselves. Clearing the
  colors or closing the field stops the reading; what was read stays cached.
- **Empty state** (decided 2026-12-10): with no results the grid area shows, centred, "No results
  available" (16px) and one line (14px): "Try part of a file name, or describe the photo in a few
  words.", or, while photos are still being prepared, that a later search may find more. Under
  them, a still of the two ways search finds a photo: two small cards, one searching a file name
  ("IMG_2034") and showing that file, one describing a scene ("sunset over the sea") and showing
  three photos of it. The photos are gray art in the theme's own tones, and the still is
  decorative (hidden from screen readers). The palette's Search tab shows the same empty state
  (title, line and still) when a typed search finds nothing. With colors the line is "No photo
  here has this color." ("these colors"), or, while colors are still being read, "Kova is still
  reading the colors of N photos. A later search may find more."
- **Selection and opening** follow the grid contract unchanged. Results have their own selection;
  when they first replace the grid, the folder's selection and focus are kept aside, and they come
  back with its scroll when the results are cleared. The viewer steps through results in result
  order; closing it returns to the results.
- **Actions** use the existing pipelines: Delete, R, E, saving and Ctrl+Z work as in the grid. A
  photo moved to the Trash leaves the results at once; a rotated or saved photo's thumbnail is
  reloaded.
- **Clearing:** emptying the field (the clear button or deleting the text) drops the
  results and brings back the folder's grid as it was; the field stays open and focused.
- **Escape:** closes search directly, cancels any running query and restores the folder's grid
  and selection, whether focus is in the field or the results. Menus, dialogs, the viewer and
  edit mode keep their own Escape.
- **Keys** (decided 2026-12-20, color T6b, `docs/proposals/color/t6-design.md`): three places, the
  words, the pills (part of the field, never a tab stop) and the results (or the folder's grid
  before a search). **In the words**, Left and Right move the text cursor; Left at the start
  selects the last pill. **On a pill**, Left and Right move between pills, Right past the last goes
  back to the words, Left on the first stays. From the words or a pill, **Down** goes onto the
  first result itself and **Tab** onto the result focused there before (the first if none); a
  code half typed becomes a pill first. **In the results** the arrows only move between results,
  in the grid's own layout: Left and Right never leave them, and **Up from the first row** or
  **Shift+Tab** goes back to the words, the cursor after them. The buttons beside the field are
  not on that Tab path: Refresh results is also F5, and Escape closes the search.
- **Closing:** an empty field (no words, no pills) closes when focus moves elsewhere in the window (switching to
  another window keeps it). Escape, Ctrl+F, the search button, or opening any folder or view (sidebar,
  breadcrumb, Back/Forward, Flat view in the main menu or Ctrl+1, the viewer's folder link) also
  close it. Navigating away does not restore the folder's selection; Escape and the search
  button do.
- **Setup dialog:** what search does and that nothing is uploaded; the model, its download size,
  licence and attribution (when no model is downloaded yet, every model Kova offers is a choice,
  each with its summary and size, SigLIP 2 Base pre-selected: decided 2026-12-10); the folders to search (Pictures and the open folder, each with its
  full path; the open folder is not pre-ticked when it is Home or a filesystem root, and not
  listed when Pictures covers it; **Add another folder…**). Nothing is read until **Download …
  and set up** / **Set up AI Search** (the dialog is titled **Set up AI Search**); **Not now**
  changes nothing. The download then runs in the background (title bar activity, Settings), and a
  toast says "AI Search is ready. Kova indexes your photos in the background."
- **Background work** shows only in the title bar's activity spinner and its tooltip
  ("Downloading the search model: 120 MB of 393 MB", "Preparing photos for search: 1,200 of 3,000").
  While switching models it names the new one ("Downloading EmbeddingGemma 2: …", "Preparing
  photos for EmbeddingGemma 2: 1,200 of 3,000").

## Command palette

Decided 2026-12-08. Modelled on Glade's. It is the global search; **Ctrl+F** stays the folder
search.

- **Ctrl+K** or **Ctrl+P** opens and closes it, from the grid or the viewer. Not while editing, or
  while Settings, the search setup or a folder dialog is open. While it is open it owns the
  keyboard. There is no title bar button or menu entry. Escape closes it.
- Two cards (42rem wide) near the top over a dimmed, blurred window, both with a glass edge
  (decided 2026-12-08): the search field on its own, and below it the results with rounded bottom
  corners and a thin bottom border over a faintly tinted footer. No open or close animation.
- The search field (2026-12-09): 17px text, lifted 1px so lowercase sits level with the 20px search
  icon, which is muted while the field is empty and takes the text colour once something is typed
  (as in folder search); it turns into a spinner while photos are being searched; Esc is a large
  keycap.
- Two tabs: **Search** (opens first) and **Actions**. **Tab** switches; **Backspace** on an empty
  field goes back.
- **Actions in place** (decided 2026-12-10): choosing **New folder**, **Rename** or **Rename
  folder** changes only that action row into a name input with submit and cancel icon buttons.
  The item's icon takes the accent colour while the name input is active.
  Submit is a primary Enter icon button, in the selected row's chevron position with the same
  24px size, rounded corners and right inset. Cancel is a secondary X button immediately to
  its left. The gap matches the row's vertical padding: 8px in Actions, 6px in result options.
  The Enter glyph is 14px and the X is 16px for optical balance; both buttons stay 24px square.
  Palette row buttons have no border or shadow, so their visible fills occupy the same 24px
  square across primary, secondary and destructive primary styles.
  The palette's search field, query, other rows, group headings and footer stay in place.
  The initial name is focused and selected. Media rename edits the stem and
  preserves the extension. Enter submits; invalid or unchanged names cannot submit. Errors stay
  in the row with the name intact so they can be corrected and retried. Rename in a search
  result's options changes only its row in the existing options popover.
  Trash actions use the same neutral styling as the other palette items until activated.
  Their inline confirmation has a Trash icon and **Move to Trash** on the left, in the usual 14px
  action text with a danger colour. On the right are a secondary X button and a destructive
  primary Enter button, in the same position as the selected row's chevron. Their accessible
  names and hover labels are **Cancel** and **Move to Trash**. Cancel starts focused. The same confirmation
  rules apply: folders and selections of 20 or more photos ask; fewer photos go straight to
  Trash with Undo. This includes a folder's Move to Trash in search result options.
  **Escape** and **Cancel** restore the original action row and leave the query and highlight
  intact. In a result's options, Escape again closes the popover, then the palette. Elsewhere,
  Escape again closes the palette. Tab moves between the row's controls. The row changes
  immediately. While an operation runs, controls and dismissal are blocked and repeated submit
  cannot run it twice. Success closes the palette and uses the existing result toast and Undo.
  Menu and grid shortcuts retain their dialogs; Open folder retains the native folder chooser.
- **Search is a grid** four columns wide (decided 2026-12-08): one row of folder cards, as drawn
  in the gallery (pinned ones marked), then up to three rows of photo thumbnails without names.
  Cards and thumbnails are square. The panel is only tall enough for the folders, two rows of
  photos and a sliver of the next; the rest scrolls. The footer holds only key hints (2026-12-09:
  no arrow hints): **Tab** for actions or to search, **Alt ↵ for options** on the Search tab, and
  **↵ to select**.
- **Search, empty:** pinned then recent folders (the places when there are neither), and **Recent
  photos**.
- **Search, typing** (name search and ranking decided 2026-12-09; no mode to choose): one row of
  folders whose name matches, the known ones first (pins, recents, places, the current folder's
  subfolders), then any folder inside a searchable folder. Then one list of photos (no heading,
  2026-12-09; only a note while photos are still being prepared) in this order: names that match strongly (the whole name, its start, or a word in it;
  at once, no model needed), photos close in meaning (after a 300 ms pause, only those that reach
  the model's own close-match floor), then names that contain the text anywhere else. A photo is
  listed once. Photos below the floor never show (decided 2026-12-10; Loose matches removed): when
  nothing turns up, the folder search's empty state: "No results available", its line, and the
  still of both ways to search (decided 2026-12-10).
  Name search covers the searchable folders only, and not videos yet (the search catalog skips
  them). The floor (0.08 for SigLIP 2) was first measured on a real library on 2026-12-10.
  Before AI Search is set up, one row offers to set it up.
- **Colors in the Search tab** (decided 2026-12-13): the field takes hex codes as the folder search
  does (see AI Search, Colors): `#` and six hex digits or `#fa0`, a pill once finished, up to five,
  the same keys (Backspace and Left at the start of the text, the × on a selected pill) and the
  same note when a sixth stays text. The pills sit between the search icon and the text and belong
  to the Search tab: Tab to Actions hides them, Tab back shows them again. Colors alone search the
  **open folder and its subfolders**, not every searchable folder (colors have no index to search
  everywhere with), need no AI Search, and list their photos best first under the heading "In
  <folder> and its subfolders", with "Reading colors of N photos" added while palettes are read.
  With words, the words search as they do here (every searchable folder, names and meaning) and the
  colors keep only the photos that have every color, in the words' order, with no heading. With colors
  there are no folder results (folders have no colors) and no "Set up AI Search" row for colors
  alone. Empty: "No photo here has this color." / "these colors", or that Kova is still reading
  colors. Results are a snapshot: the palette does not offer Refresh, so a search typed again
  finds photos read since. Closing the palette cancels the color search; what was read stays
  cached. With no folder open, colors alone find nothing and say "Open a folder to search it by
  color."
- **Keys** (decided 2026-12-20, color T6b): the field keeps focus and the results are a
  highlighted grid; the arrows go either to the words or to the results, never both. **In the
  words**, Left and Right move the text cursor (Left at the start selects the last pill) and Up
  does nothing. **Down** goes into the results: the first result is already highlighted while
  typing, so Down moves on a row from it. **In the results**, Up and Down keep the column and stop
  at the last row, Left and Right step through the results and stop at either end, and **Up from
  the first row** goes back to the words, the cursor after them. Down on a pill goes into the
  results the same way. Typing, a click in the field or switching tabs puts the keys back in the
  words. Enter opens the highlighted folder, or a photo in the viewer over its folder.
- **Options on a result** (decided 2026-12-09): **Alt+Enter** on the highlighted folder or photo,
  or a right-click on it, opens its own actions in the same popover as the pickers below, titled
  with its name: the actions its context menu in the grid offers (a folder: Rename, Flatten folder,
  Copy path, Show in Files, Move to Trash; a photo or video: Rename, Copy image or Copy video,
  Duplicate, Copy path, Show in Files, Move to Trash), without the "…". Both draw from one list.
  The popover starts over the card's top-right corner.
- **Recent photos** are the photo a viewer visit started on and the one it ended on, not those
  stepped past. A photo Kova renames or moves keeps its place; one moved to the Trash drops out;
  one whose thumbnail cannot be loaded is not shown.
- **Actions** lists only what applies: the open or selected photos (edit, rotate, rename, copy,
  Move to Trash with the usual Undo, asking first for a folder or 20 or more photos; a selection
  of folders only gets just Move to Trash, and a mixed one gets rotate and Move to Trash), the current folder, navigation, and view
  settings. In the viewer only the photo's actions, appearance and Settings. Some commands appear
  only once something is typed (zoom, videos). Rename folder is visible in This folder; Paste is
  omitted from the palette (2026-12-11, requested by the human). Refresh is omitted from the palette
  and the main menu (2026-12-11); F5 still refreshes. Actions that open a picker, a step
  or a dialog (Sort by, Change theme, rename, new folder, open folder, AI Search setup) have no "…"
  in their name; while highlighted they show a filled chevron button on the right, in place of any
  key chips. **Change theme** is also found by typing light, dark or system.
- Labels use their group as context: **Search in folder** and **Move to Trash** do not repeat
  "this folder" or the folder's name. A confirmation's accessible name still identifies its target.
- **Move to Trash** in **This folder** (decided 2026-12-10) acts on the current folder;
  the identically named action in **Selection** acts on the selection. It always asks through the inline confirmation and moves the
  current folder with all its contents. Cancel and failures keep the current location. Success
  closes the palette, leaves folder search, opens the parent in place of the trashed location
  in navigation history, and offers the existing Undo. Undo restores the folder while leaving
  the parent open. The action is absent at the filesystem root and while the folder, one of its
  ancestors or one of its descendants is being flattened. It is not a viewer action.
- **Pickers** (decided 2026-12-09, after Claude's own palette): **Sort by** and **Change theme**
  open a small popover that starts over the row's chevron button, hiding it, and over the palette's edge, instead of
  a list in the palette. It holds a title and the choices numbered 1 to 9; Sort's "Reverse the
  order" sits under a divider. It opens on the current choice. While it is open it takes the keys:
  Up and Down move, Enter or Right chooses, a number chooses at once, typing moves the highlight
  to the best-matching choice without hiding any (no match leaves it where it is; nothing shows
  what was typed; the field keeps its text; a pause of a second or a move starts afresh;
  Backspace removes the last letter typed), and Escape, Left or Backspace with nothing typed close it, back to the palette. A click on the palette closes it
  too. Choosing closes the palette.
- **Popover motion** (pickers and result options): the palette steps back (scale 0.97, 200 ms, towards the row) while the popover
  scales in from the chevron button it covers, towards the bottom right (0.96 and transparent to full, 150 ms) and leaves in 100 ms; the
  strong ease-out curve throughout. Reduced motion keeps only the fade.
- **Theme preview** (decided 2026-12-09): the highlighted theme is shown on the whole window as you
  move through the theme popover (keys or pointer). Choosing keeps it; closing the popover any other
  way puts the stored theme back. Sort has no preview (the grid is blurred behind the palette).

## Scroll position

- **Back, Forward and Up** return a folder to where you last left it, and so does switching between
  Folders and All photos.
- Opening a folder any other way (folder tile, sidebar, breadcrumb, section header, info panel,
  Open folder, "Open with") starts at the top, even if it was visited before.
- Positions are remembered per folder and view, until the app closes.
- The destination grid first appears at its intended scroll position.
- Mouse Back and Forward buttons use the same folder history as the title bar arrows.
- Closing the viewer, and a reload of the folder on screen, keep the current place.

## Flat view

Renamed from "All photos" on 2026-12-09 (approved by the human): the view is called **Flat
view**, as in file managers and photo tools, and is a checkbox rather than one of two named modes.
Unchecked is the normal folder view. In code the mode is still `allPhotos`, and older entries in
this file still say All photos.

- The main menu has a **Flat view** checkbox below **Masonry layout** (layout first in both menus,
  decided 2026-12-09), with **Ctrl+1** beside it (it moved from the title bar on 2026-12-08). Its check sits at the start, in the slot where other
  items have their icon; Masonry layout shows its icon there and its check just before its
  shortcut. Shortcuts in every menu line up at the right edge, and menus widen to fit their
  labels rather than wrap them. In menus a shortcut is muted plain text, not keycaps, in the same
  grey on every row, destructive ones included, and when the row is highlighted (see Menu keys
  under Duplicate and paste). Keycaps stay in the palette and tooltips (decided 2026-12-09).
  **Ctrl+1** toggles it. It is disabled while the
  viewer is open. The choice is global and persisted. Switching clears the selection. Toggling it
  leaves search. The palette offers **Turn on flat view** / **Turn off flat view** (found by
  "all photos" and "subfolders" too).
- If the search could not read some folders or files (no permission, or a name that is not valid
  text), a quiet crossed-folder icon in the title bar says how many are not shown. **F5** searches
  again.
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

## Layout

- The main menu has a **Masonry layout** checkbox (Grid when unchecked, the default), in both views;
  the choice is persisted. **Ctrl+2** toggles it, with the shortcut beside it. Changing
  layout works in search without leaving it. Both the Flat view and layout shortcuts ignore key repeat,
  Shift/Alt combinations, text fields, the viewer, Settings and the search setup dialog.
  Masonry keeps the column width (and zoom sets the column count) but gives each photo its
  own height from its aspect ratio (a video uses its display size, rotation applied, so a portrait
  clip is a tall tile). Folders stay square, as do photos whose size is not known yet.
- When shapes arrive or the window resizes, the focused tile (else the first visible one) stays at the
  same distance from the top of the view. In All photos, Masonry reads every photo's dimensions in the
  background (1,000 at a time).

## Hidden folders

Hidden files and folders are excluded from browsing, previews, empty-folder checks and search.
The **Show hidden folders** option was removed on 2026-12-09; older saved preferences are ignored.
`.nomedia`, `node_modules`, `__pycache__`, and symlinks follow the existing Flat view skip rules.

## Empty folders

Added 2026-12-09. **Show empty folders** is a persisted, app-wide checkbox in the main menu and
the gallery background context menu. It starts on. Turning it off
hides folders with no supported photos or videos anywhere in their tree, all the way to the last
descendant. A tree containing only empty subfolders or unrelated files is empty too. Any photo or
video below it keeps it visible. Unknown or unreadable folders
stay visible until a successful recursive check confirms they are empty. Hidden cards leave the selection
and keyboard order. Flat view and AI Search have no folder cards, so their results are unchanged.
Checking emptiness runs in Rust independently of the card's 256-folder preview limit, follows the
Flat view skip rules, excluding hidden entries, and stops when it finds media. Checks run
two at a time, with safety budgets of 50,000 folders, 1,000,000 entries and five seconds per tree;
an incomplete check keeps the folder visible. In-app file actions and returning to the window
(after 30 seconds) refresh these checks, as does **F5**. Direct counts on cards still
describe their own contents.

## Grid zoom

Ctrl+scroll and trackpad pinch (the page must not scroll), Ctrl `+` / `-`, Ctrl `0`
to reset, and the main menu. There is no zoom slider.
- Ctrl `+` / `-` and the menu's Zoom in / Zoom out step by **one column** each press (changed
  2026-12-07; they used to add or remove 24 px, which often landed inside the same column count
  and visibly did nothing). The size chosen is the middle of the new column count's range, so a
  small window resize afterwards keeps the count. Zoom in / out is disabled when no further column
  count fits the 96–400 px size range. Before any grid is shown (nothing open) they fall back to
  the 24 px step. Ctrl+scroll and pinch stay continuous.
The webview itself must not zoom: gestures and zoom shortcuts outside the grid must not resize the
application interface.
On Linux, GTK touchpad pinch events are consumed before WebKit's native page magnification and
forwarded at the pointer to the grid/viewer zoom handlers. Pinching over app chrome does nothing.
This native handler is Linux-only. Windows and macOS must provide equivalent page zoom prevention
and route pinch to the grid/viewer controls before their releases; the shared JavaScript guard alone
is not verified to cover native pinch on those platforms.

## Viewer

- Clicking a loaded photo opens it from its tile. Its centre crop opens out to Fit without
  stretching (140 ms, strong ease-out). The background fades in over 120 ms. The thumbnail
  rail rises from below the window and fades in over 160 ms after a 10 ms delay; the floating
  controls and title bar tools fade in over 140 ms after 20 ms. The rail slides down as the
  controls fade out over 100 ms. Reduced motion skips the slide. Esc, Backspace, Back to grid and
  returning via the current folder animate the photo to its **current** tile in 120 ms, even
  after stepping to a different photo. The return starts at the current zoom and pan, without
  resetting to Fit first. A missing or offscreen target or reduced motion uses a 100 ms fade.
  Opening with Enter and stepping between photos are immediate. The viewer accepts input
  throughout. See `src/test/integration/viewer.test.tsx`.
- Opens on a single click or Enter. Esc or Backspace closes it; while the info panel is open, Esc
  closes the panel first (decided 2026-12-09), so the back button's tooltip drops its Esc chip and
  the info button's reads "I or Esc". It opens *below* the title
  bar so window controls stay usable. The photo's name is not drawn in the viewer: it is the
  last segment of the title bar's breadcrumb (see Window and title bar).
- Fit by default; zoom 10%–800% (scroll wheel, Ctrl+wheel, trackpad pinch, `+`/`-`, double-click toggles fit and 100%, `0`
  fits); zoom anchors at the pointer; drag pans. Clicking the zoom percentage fits and centres the photo.
- On photos, Left/Right step with no wraparound; Page Up/Down browse files for both media types.
  On videos, Left/Right seek five seconds. Two neighbouring photos each way are preloaded.
- **Show thumbnail rail** (Settings → Viewer, default off): a compact, horizontally scrollable
  glass strip below the image shows the current viewer order, including videos and search results.
  It appears only when that list has at least three items (photos and videos combined). With one
  or two items it reserves no space, while the saved setting remains enabled.
  The current item stays undimmed and is kept in view as the viewer changes; its neighbours are
  dimmed, while keyboard focus has a ring. Clicking a thumbnail opens it. At Fit the strip stays
  visible independently of the controls that hide. Above Fit (with a 0.5% tolerance) it tucks below
  the bottom edge, leaving a 12 px glass lip and a 24 px reveal target. Hovering or keyboard focus
  reveals it over the photo; leaving waits 150 ms before tucking it away. The movement is a 125 ms
  ease-out transform, immediate with reduced motion. Returning to Fit or changing photos restores
  the full rail. Zoomed photos can extend and pan behind it to the viewport edges, without changing
  their fit scale or moving when the rail reveals. Photos and windowed videos share one rail in
  the same position, so browsing across media types preserves scroll continuity. A windowed video
  fills the viewer and the rail lies over its bottom edge; it shows and hides with the player bar
  (see Videos in the viewer). Fullscreen video shows no rail. Edit mode hides it. It shows up
  to about ten and a half 56 px thumbnails, shrinks with the window, and fades its edges when more
  items are available. The scrollbar is hidden; a wheel or trackpad scrolls the strip. Wheel
  scrolling and automatic movement to the current item are smooth unless reduced motion is set;
  horizontal trackpad scrolling follows the gesture. Both ends have the same inset. A 40 px inset
  above the photo balances the space taken by the rail; the floating controls keep their normal
  positions. When the info panel is open, it extends to the bottom of the viewer and the rail
  occupies the space to its left. The rail and video controls move aside and back with the panel, in the panel's
  200 ms on the same ease-out curve, staying centred in the space left (changed 2026-12-12; it
  used to jump). Entering or leaving edit mode moves the panel and rail at the photo's 160 ms
  instead, then returns to 200 ms.
- `I` toggles the info panel (file facts, and camera/lens/exposure when the file has EXIF).
- **Colors** in the info panel (approved 2026-12-12): the last row shows the photo's palette as up
  to six **circles** of one size (36 px, 6 px apart; changed from equal-width bars the same day),
  most salient color first (salience, not coverage, sets the order). Hovering or focusing a swatch
  shows its hex and a copy icon inside it; clicking copies the hex and the copy icon cross-fades
  into a check (150 ms, ease-out: it shrinks and blurs out as the check grows and sharpens in),
  which turns back after 1.2 s. The check is the confirmation: there is no "Copied" tooltip or
  toast. Icons are dark on light colors and light on dark ones. Reduced motion swaps them without
  the fade. Videos have no Colors row (changed 2026-12-23: one frame's colors say little about a
  video). While the palette is read, six
  placeholder circles pulse (static with reduced motion); a photo without a palette shows no row.
  Palettes are computed and cached in Rust (`docs/proposals/color/color.md`). See
  `src/features/viewer/ColorSwatches.test.tsx`.
- Info panel rows (changed 2026-12-12): there is **no Folder row** in Folders, where the breadcrumb
  and the path already say it; All photos keeps it (see All photos). **Modified** is not a row but
  a muted footer line pinned to the bottom of the card, below Colors, with no separator: a
  file-with-pen icon and the date ("12 Dec 2026, 11:20"), with the tooltip "Modified" on hover or
  focus. The word is read by screen readers, not shown. The card's edges are balanced: the
  "Details" title, the **Show in Files** icon (a 32 px shadcn ghost icon button whose hover is a
  14% layer of the text colour, as on the floating controls) and the footer line are
  all 20 px from the nearest edges, matching the side padding. See
  `src/features/viewer/InfoPanel.test.tsx`.
- **Background** (Settings → Viewer background, added 2026-12-08): **Plain** (default) is the app
  canvas. **Blurred photo** fills the space around the photo or video with the grid's cached
  thumbnail (never the full image), covering the viewer, blurred 48px, slightly saturated and
  veiled with the canvas at 45% so the photo and glass controls stay the focus. It does not move
  with zoom or pan. Edit mode uses the same setting and cached thumbnail; cropping, rotating and
  flipping the preview do not transform the background (changed 2026-12-12).
- Delete moves the photo to Trash and carries on with the next photo, else the previous, else
  returns to the grid. If the move fails the photo stays open. The viewer has no Trash button
  (removed 2026-12-06); on a laptop without a Delete key it is Fn+Backspace.
- The viewer draws no toolbar and no top fade (changed 2026-12-06). Its controls are:
  - **In the title bar**, which is about the photo while it is open: the sort menu is replaced
    by Edit and Info (a toggle); videos get Info only. Rotate buttons are not
    shown (removed 2026-12-07): rotating lives in edit mode, and R / Shift+R still quick-rotate. They stay while the pointer rests, and
    step aside for edit mode, which has its own header. The title bar's other controls (menu,
    sidebar, back/forward, breadcrumb, activity, window controls) are unchanged.
  - **Over the photo, in frosted glass** (`FLOATING_GLASS`, like the name pills): a round **Back
    to grid** arrow at the top left, where it always was; for photos, one zoom island at the top
    right with Zoom out, the zoom level (click to fit) and Zoom in; and the previous / next arrows. Their hover
    is a 14% tint of the text colour (`FLOATING_GLASS_HOVER`), strong enough to show on any photo.
    The finish (reworked 2026-12-22, asked for by the human) is a thin tint (50%, 55% in dark mode)
    over a 20 px blur with the photo's colour pushed up, a fine grain and soft top sheen, and a wide,
    soft shadow. The rim stays as it was: light catches the top edge and a fainter rim runs round
    the rest, both on the surface's own edge, with no dark outline outside it (the human found that
    outline set the rim in and made it even all round). Every floating glass surface shares it (`src/lib/glass.ts`); menus,
    tooltips and the info panel keep the more solid `GLASS`.
  - Viewer errors ("This image can't be displayed", "no longer available", and the video one
    above) are red-tinted glass cards (`ERROR_GLASS`, changed 2026-12-06) with a red icon, in the
    same family as the controls. The app moves away from fade gradients.
  - There is **no photo counter** (`2 / 14`) for now (2026-12-06). The glass pill is kept in
    `Viewer.tsx`, commented out with a note for future agents, because the human may want it back:
    do not delete it. To restore it, uncomment it and reinstate the counter assertions in
    `src/App.test.tsx` (the test "shows no photo counter for now" says it should be absent).
  - The **info panel** is a floating glass card (`GLASS`, as in menus), inset 12 px from the top,
    right and bottom, 20 rem wide with rounded corners, not a full-height panel on the edge. While
    it is open the zoom island and the Next arrow move left by 20.75 rem (its width, its inset and
    a gap, `INFO_SHIFT`) so neither hides behind it; the Back and Previous arrows stay.
  - The glass controls hide after 2 s without pointer movement and return on movement.
- A double-click that opened the viewer must not also zoom it (first 500 ms ignored).

### Videos in the viewer

- Opening a video shows its thumbnail at full size, then the video fades in, **playing, with
  sound**, at the volume and mute state used last time (stored as `videoVolume` / `videoMuted`).
  Only Kova's own controls change the stored volume; a volume the sound server restores for a
  new stream is put back to the stored one. The webview's built-in controls are off; Kova's own
  **player bar** (ported from mnemee) shows and hides with the glass controls during playback
  and stays visible when paused outside fullscreen. With the rail on in the window, the video
  fills the viewer's full height and the rail lies over its bottom edge (changed 2026-12-22; the
  video used to end above the rail). The bar floats centred over the video, 8 px above the rail,
  up to 48 rem wide, with rounded corners and the rail's `FLOATING_GLASS` finish. Without a rail
  or in fullscreen it docks flush
  to the bottom edge at full width, with rounded top corners. This docked variant (`DOCKED_GLASS`)
  keeps the same frost with a faint top highlight instead of an enclosing rim. The bar is 56 px tall at the
  default text size, with 4 px vertical padding, a 3 px timeline (5 px on hover/focus), and the
  existing 32 px button targets. Play has a quiet circular fill. Seek buttons are omitted to keep the bar lean. The bar's outlined icons share a 20 px box and 1.75 stroke, with
  fullscreen at 18 px to balance its wide corners; filled Play/Pause use 16 px without a stroke
  to balance their visual weight. The volume track is 6 px
  thick and the elapsed/remaining time hover is a full pill (refined 2026-12-11). The centre play
  button keeps `FLOATING_GLASS`
  (changed 2026-12-06, docked 2026-12-10, compacted 2026-12-11). It lies
  under the previous / next buttons, which stay clickable: a centre play button while paused, a scrubber with the buffered
  range and the time under the pointer, elapsed / total time (click to flip to time remaining),
  play/pause, mute with a volume slider, and fullscreen of the player
  itself. Clicking the picture plays or pauses. A buffering spinner appears only after 180 ms of
  waiting; seeking and volume changes by key show brief feedback. Dragging the scrubber pauses a
  playing video (the bar still shows it as playing), the picture follows the pointer frame by
  frame, and playback carries on once the last seek lands; one seek runs at a time and only the
  newest waiting one follows (2026-12-09).
- Keys: **Space** or **K** plays or pauses, **←/→** and **J / L** seek 5 s (also with Shift),
  **↑/↓** change the volume by 10 %, **M** mutes, **F** toggles fullscreen, **Home** goes to the
  start. **Page Up/Down** browse previous/next files for both photos and videos. Delete, `I`, Esc and Backspace keep their meaning. None of these
  keys act while Settings is open.
- Over a windowed video the rail shows and hides with the player bar (changed 2026-12-22): both
  appear on pointer movement or a key and hide after two idle seconds while playing, and both
  stay while paused. A pointer resting on the rail, or keyboard focus in it, keeps both, like the
  bar. The hidden rail keeps its place and scroll position and takes no clicks. Fullscreen shows
  no rail at all (changed 2026-12-22; it used to tuck into a lip that opened on hover): Page
  Up/Down still browse files. In fullscreen the controls hide after two idle seconds even when
  paused or the pointer rests on the bar. Holding a slider or navigating controls by keyboard
  keeps them available. Reveal/hide and video chrome use 125 ms ease-out transitions, immediate
  with reduced motion.
- Previous/next file buttons use skip icons and Page Up/Down tooltips on videos; they appear on
  pointer movement and hide with the controls. A key seek shows the controls like any other key
  (they hide again after two idle seconds) and turns the playhead into a small solid pill on the
  timeline with the seconds moved: **+5**, **+10**, **−5** (changed 2026-12-22; it was a large
  glass pill over the picture). The pill grows from the playhead, stays inside the track near
  either end, and has no motion with reduced motion. Consecutive seeks in the same direction
  accumulate until it hides (420 ms after the last seek), counted in plain seconds. Reversing
  direction starts a new count. There is no separate ten-second seek action.
- Playback pauses when the window is hidden and carries on when it comes back (only if it was
  playing).
- Zoom and pan do not apply: wheel, pinch, `+`/`-`, `0` and double-click do nothing, and the zoom
  buttons are hidden. Edit and Rotate are hidden; **E** and **R** show the toast "Videos can't be
  rotated or edited".
- Stepping away or closing pauses the video, removes its source and reloads the element so the
  decoder is freed at once. Neighbouring videos are never preloaded.
- A hover preview that was clicked leaves `videoResume`; the viewer seeks to it once and clears it.
- If the video errors, or nothing plays within 5 s, the thumbnail stays with "This video can't be
  played here" and an **Open in default app** button (`open_default`, supported media files only),
  on a red-tinted glass card at the bottom (`ERROR_GLASS`), not a gradient strip.
- The info panel shows duration, dimensions, codec and recording date, and no camera block.

## Speed and loading

- Opening a photo uses the grid's cached thumbnail immediately; the full image
  replaces it only once decoded (no blank frame, no partial paint). Do not reintroduce a
  "Loading…" state that hides an available thumbnail.
- Neighbouring photos are fetched and decoded ahead, two each way.

## Open with

- Opening a photo from outside temporarily shows its folder without changing the folder restored
  on the next launch. Explicitly navigating to another folder updates the restored folder normally.

- `kova photo.jpg` (or "Open with Kova" in the file manager) opens the photo's folder and shows
  the photo; `kova some/folder` opens the folder. A second launch goes to the running window.
- Kova is listed for JPEG, PNG, WebP, GIF, BMP and TIFF, and for folders, never set as the
  default: "Open with Kova" is offered on a folder too, but the file manager keeps opening
  folders itself unless the user chooses Kova (decided 2026-12-14, T7).

## Opening from outside

- The viewer's info panel has a **Show in Files** icon button in its top right corner, which opens
  the file manager with the photo selected. **Copy path** is an icon button right after the path
  text, on the same line; it shows a check for a moment once copied.
- Dropping a folder or supported photo on the window opens it like "Open with". The first usable
  item wins; a drop with none says so. While editing, nothing opens and a toast asks to save or
  cancel first.

## Window and title bar

- The window is frameless; `TitleBar` draws everything. Left to right: main menu, sidebar
  toggle, back/forward, plain breadcrumb (no hover background; the folder name is the page's
  only `h1`), activity, Find photos, view toggle, sort, window controls (while search results show,
  sort gives way to a static Relevance label). There is no pin button for now
  (hidden 2026-12-06 until it has a better place); pinning still works from the sidebar.
- While a photo is open the sidebar toggle is disabled (dimmed like other disabled controls, no
  hover): the sidebar is temporarily collapsed, and Ctrl+B is ignored there. Opening the viewer
  hides the entire sidebar, including its title bar surface, instantly; the history arrows,
  breadcrumb and toggle icon change instantly too. Closing restores its previous expanded or
  collapsed state and width instantly, without a slide (changed 2026-12-08). The toggle works again
  when the viewer closes. The main menu has no sidebar entry (removed 2026-12-07).
- The main menu button keeps its **Main menu** accessible label but has no tooltip (decided
  2026-12-09).
- Shortcuts in tooltips and menus are drawn as keycaps, one per key (`components/ui/kbd.tsx`).
- The sidebar extends behind the main menu, sidebar toggle and back/forward buttons (changed
  2026-12-07). Menu and toggle stay fixed while its surface slides beneath them. Back/forward
  slide together to the sidebar's far right when expanded, keeping a 6px edge inset, and return
  beside the toggle when collapsed. They share the panel's 200ms drawer transition. The breadcrumb
  shifts to the sidebar's right edge when expanded and fits the remaining width; activity, tools
  and window controls stay anchored to the right. The main title bar uses the flat `background`
  colour, with a hairline below only the main content area.
- There is **no "up one folder" button** (the breadcrumb covers it), **no Kova logo**, **no
  second title row**, and **no bottom status bar**.
- Modals (dialogs, confirmations, the command palette, Settings) never cover the title bar
  (2026-12-22, decided by the human): their overlay starts below it, and centred dialogs are
  centred in the area below it. While a modal is open, dragging the title bar still moves the
  window, double-click still maximizes, and minimize, maximize and close still work, all without
  closing the modal. The title bar's other controls (main menu, sidebar toggle, back/forward,
  breadcrumb, activity, search, sort, viewer tools) do not respond and are dimmed like disabled
  controls (35% opacity, 2026-12-22); the window controls stay at full strength.
- Transient state (background work, live-update failure) appears only in the title bar and only
  while relevant. The selection count is a floating pill at the bottom centre (changed
  2026-12-07): accent-coloured glass with a clear button, to its left a Move circle in the same glass (a
  placeholder that does nothing yet, asked for 2026-12-07), and to its right Move to Trash as its own red-tinted glass circle (coloured glass keeps the neutral glass's edge and
  near its transparency)
  (photos only; not shown when only folders are selected). Both rise together, half its
  height in 160ms and leaving in 120ms (fade only with reduced motion), hidden while the viewer
  is open. A toast sits above it. Photo counts are not shown in the folder view.
- Folder cards show the counts as `N photos | M videos | K folders` (a thin vertical rule, not a
  dot), each part only when its count is non-zero, or `Empty` when nothing is; counts come from
  the lazy `folder_summary` command and split photos from videos.
- Folder cards are drawn as a folder that fills the whole tile (approved 2026-12-06): a neutral back
  panel with the classic tab at its top left (widened to 42 % of the card before its step, and its step deepened to 10.5 %, on 2026-12-07), and a frosted glass front covering the lower 58 % of it (raised from 52 % on 2026-12-07). The front's top edge reads as its own flap: a bright lip, a soft sheen below it and a shadow cast upward (strengthened 2026-12-07). There is no separate tile background. A folder with photos of its own stands up to three
  of them inside as prints (rounded photos on a soft shadow, no frame), fanned left to right
  and slightly tilted, the first in front, standing low enough that well under half of each rises
  above the front; the rest shows through the glass, blurred. The glass is clearer at its top and
  more opaque behind the text. Since 2026-12-22 (asked for by the human) the front has the floating glass's
  material: a 10 px blur with the prints' colour pushed up and the fine grain; its lip, sheen,
  shadow and fill are unchanged. The previews are the folder's own most recently added files first
  (changed 2026-12-07; they were the first by name), photos only; videos only when it has no
  photos. "Added" is when the file arrived in the folder: created, copied or moved in. On Linux it
  is the file's change time, so a photo rotated or saved in place, renamed, or given new
  permissions also comes to the front; files that arrived together go by name. This order is the
  card's own and does not follow the grid's sort. A folder with no photos or videos of its own
  shows the first photos below it instead (changed 2026-12-07): the first ones All photos would
  show for that folder with its defaults (name order, grouped by folder), that is depth first,
  each folder's own photos before its subfolders', possibly from several folders; videos only if
  no photos turn up. The nested search skips what Flat view skips (symlinked, `node_modules`,
  `__pycache__` and `.nomedia` folders, plus hidden entries)
  and reads at most 256 folders. The counts stay direct, so
  a folder holding only folders still reads "3 folders", and one holding nothing is an empty
  folder. If a preview's file has gone (changed outside Kova), its print drops out and the card
  asks for its summary once more, so the next photo takes its place. A video that is still listed
  but has no thumbnail keeps its print with a neutral film icon and "No preview", matching its
  gallery tile. The small fallback appears as soon as the summary arrives, underneath the
  loading thumbnail, so neither decoding nor retries delay it (fixed 2026-12-11). Cards also refresh when the
  window regains focus (if older than 30 s); every in-app change (trash, rotate, save, undo)
  refreshes them at once. The name (13 px) and counts (11.5 px) sit on
  the glass. Hovering darkens the back slightly and lifts the prints by different amounts, one after
  another: with three, the middle one rises first and highest; on leaving they settle back
  together, a little faster (plain `ease`; no lift with reduced motion). A
  selected folder is outlined along its silhouette, tab included, in the accent colour; keyboard focus is drawn along the same silhouette, tab included, in the ring colour and a little
  wider (changed 2026-12-07; it was a rectangle around the tile). While the summary loads the card shows the empty folder and its
  name, and each print fades in once its thumbnail has loaded; a print that keeps failing is left
  out. Previews load through `thumb://` and count as on screen for the thumbnail queue while the
  card is mounted.
- Counts split photos from videos (changed 2026-12-09): a folder holding videos reads "N photos |
  M videos", so a video is never called a photo. Each part (photos, videos, folders) is shown only
  when non-zero.
- Empty states say "No photos or videos…".
- Folder and All photos errors are designed states, not just a line of text (2026-12-21): the
  backend's error code picks the copy. A folder that no longer exists says so, explains it may
  have been moved or deleted, and offers Try again plus Go to parent folder. A permission failure
  says Kova can't open the folder and offers Try again plus Open another folder. Any other
  failure keeps the generic title and both buttons. All photos says "Couldn't load your photos".
  The image viewer's red glass card names the file that failed and offers Open in default app
  beside Back to grid. A render crash anywhere shows the app-level "Something went wrong" screen
  with Try again and Reload window, never a blank window.
- Folders are shown by default; **Show empty folders** can hide empty cards. A shown card with no
  photos, videos or subfolders (`Empty`)
  is dimmed: the folder drawing is faded, full strength on hover, keyboard focus or selection.
  It keeps its place in the order, and nothing is dimmed until its counts have loaded.
- Tooltips use the shared glass `Tip` component (no arrow, never the native `title`). Menus use
  the same glass surface (`src/lib/glass.ts`).

## Sidebar

- Drag the existing right border to resize, from **200px to 400px** (default **224px**).
  Its hairline becomes the accent colour on pointer hover, during resizing or keyboard focus;
  there is no added visible separator or grip. The invisible 8px hit area runs the full height,
  including the title bar. Width persists across collapse/expand, reload and app restart in the
  existing `kova-ui` preferences. Older settings use the default; restored values are validated.
- The resize edge is keyboard focusable: Left/Right change width by 10px, Shift by 50px,
  Home/End choose minimum/maximum. During dragging it tracks directly, coalesced once per frame,
  without open/close easing or a store write per move. Release saves once. Escape, pointer cancel,
  lost capture, window blur or unmount cancels and restores the previous width. No momentum or bounce.
  The history arrows, breadcrumb and gallery follow the live width. Resizing is unavailable when
  collapsed or when a photo is open.

- A full-height docked panel, flush with the window's top, left and bottom edges, with only the
  top-right corner rounded, a hairline top/right border and no footer (changed 2026-12-07).
  Its navigation starts 10px below the title bar; its surface continues behind the leading
  title bar buttons. Menu and toggle stay fixed; history arrows slide to its right edge. Collapsed
  content stays mounted to preserve scrolling, but is inert and hidden from assistive technology;
  the viewer temporarily collapses it without changing the saved preference. The covered grid
  keeps its original geometry so opening and closing the viewer preserves its scroll position.
- Manually opening and closing is one simultaneous 200ms `ease-drawer` slide: sidebar surface and rows
  together, gallery alongside, breadcrumb shifting within a clipped slot, history arrows moving
  to the panel's right edge. No child stagger or bounce. CSS transform transitions reverse from
  their current position on rapid toggles. Gallery and breadcrumb widths change once to the destination layout rather than
  recalculating the virtual grid/path on every animation frame. Reduced motion makes the layout
  change immediate. Viewer entry and exit always change the sidebar and title bar layout instantly,
  even if entry interrupts a manual sidebar animation.
- The sidebar toggle shows its state through its icon, not a background: the inner pane of the
  panel glyph widens from the left when the sidebar is open (`SidebarToggleIcon`).
- When the sidebar is collapsed, resting the pointer on its toggle for 100ms previews it: the
  panel slides in over the gallery and the title bar (as tall as the docked panel, decided
  2026-12-09) with the same 200ms drawer curve and a soft shadow, while the grid and breadcrumb
  stay exactly where they are. The breadcrumb stays behind the panel; the main menu and the toggle
  stay above it, and Back and Forward slide to its right edge on the same curve, as when docked.
  The preview stays while the pointer is inside the panel or on those title bar controls (which
  never open it themselves), and closes 120ms after leaving them all, so crossing from one into
  another does not flicker. It never changes the saved collapsed state; clicking the toggle while
  previewing pins it open, with the shadow fading out as the docked layout slides in. The preview
  is mouse/pen only and is suppressed while a photo is open. Reduced motion makes the change
  immediate.
- Section headings are sentence case ("Places", "Pinned", "Recent", "Folders"), never
  all-caps. Rows are 32px tall with a translucent hover and a subtle active tint. **Home** leads
  the Places list; Pictures, Screenshots, Documents, Downloads and Desktop follow in that fixed order, and
  missing folders are omitted.
- Recent entries have no leading icons. Their remove button appears on hover or keyboard focus;
  pinned and recent rows retain their hover tint while the pointer is over the remove button.
  The remove button has a 24px rounded-square hover background with a 4px inset in the 32px row;
  search's clear button is also rounded-square. Removing an entry only removes it from Recent,
  and opening that folder again adds it back.
  Recent shows up to five folders, excluding Home, pinned folders, and the current folder. A
  bounded history of 30 folders allows older eligible entries to fill the visible slots.

## Settings

- A modal opened from **Settings…** in the main menu or **Ctrl+,**. It layers above the grid, the
  viewer and edit mode; Escape or the close button dismisses it, and the viewer/edit key handlers
  ignore keys while it is open.
- Layout (2026-12-10, decided by the human): a wide dialog (up to 54rem by 40rem) with a sidebar
  on the left: the title **Settings**, then the sections **General**, **Viewer**, **Videos**,
  **AI Search** (sparkles icon) and **Cloud accounts**, each with an icon. Only the chosen section
  shows, on the right under its name as a heading (20px, semibold); below the heading that side
  scrolls on its own. The heading, the card titles and descriptions, and the cards share one left
  edge.
  The sidebar title, the section title and the close button sit on one line, centred 30px from
  the top. The section heading has 16px above and below it; its left inset and the content's
  side and bottom insets are also 16px, matching New folder. The sidebar title and list icons
  sit 16px from the left edge, and the list starts 8px below its title. The close button sits
  16px from the top and right edges. Spacing revised 2026-12-10 at the human's request.
  The sidebar is a vertical
  tab list: Up/Down move between sections. The sidebar uses the main window's sidebar colour
  (`bg-sidebar`) and a hairline border: no glass, and the section area has square corners
  (2026-12-10, decided by the human). Settings opens on General the first time and keeps the
  last section while the app runs.
- Options are grouped in outlined cards: each row has a label (14px), an optional one-line
  description (13px, muted) and its control on the right. Choices are dropdowns (selects); on/off
  options are switches. Everything applies immediately and is persisted. A note about a whole
  card is a description (13px, muted) right under the card's title, never a footnote below the
  card (2026-12-10, decided by the human). Searchable folders: "Kova indexes the photos in these
  folders. Removing a folder deletes its index. Your photos are never changed." Cloud accounts:
  "Kova only reads from your cloud storage. It never changes your files."
- The modal opens like a plain window on top of the app (2026-12-22, decided by the human,
  replacing the dim, blurred scrim): no blur, no dimming and no entrance zoom or fade. A
  transparent overlay covers the window below the title bar and only blocks clicks on the app;
  clicking it closes Settings. The dialog is centred in the area below the title bar, which
  stays usable as for every modal (see Window and title bar). The dialog surface is
  `background` — the app canvas — set apart by a hairline ring and a soft shadow. Other dialogs
  keep the dim, blurred scrim.
- **General**: **Appearance** (System / Light / Dark; the title bar carries no theme button), then
  **App icon** (2026-12-22, decided by the human; `docs/proposals/app-icon-picker.md`): four
  44px tiles in a radio group, black on white (the default), white on black, violet on white and
  violet on black. A click or an arrow key picks one and it applies at once, with no restart and
  no confirmation; Home and End jump to the ends. The picked tile has a 2px ring. The row's
  description says what changes on this computer: the Dock and app grid (Linux), or the taskbar
  icon while Kova is open (Windows). Where nothing can change (no `kova` launcher, or macOS until
  its port) it says "This installation of Kova can't change its icon." and the tiles are
  disabled. A failed change shows its error under the row and goes back to the saved icon. There
  is no option to follow the system's light or dark mode (built, then removed: it could not
  follow while Kova is closed). The About dialog shows the picked icon.
- **Viewer**: **Viewer background**, Plain (default) / Blurred photo, and **Show thumbnail rail**
  (default off; see Viewer).
- **Videos**: **Show videos** (default on; off hides videos in both views) and **Play videos on
  hover** (default on).
- **AI Search** (see AI Search above, `docs/proposals/local-retrieval/`): before setup, a short
  explanation and **Set up AI Search…**. After it, two cards:
  - **Search model** (reworked 2026-12-10, decided by the human): a row for every model Kova
    offers, downloaded or not, each called by its own name ("SigLIP 2 Base", not "Fast"). First
    line: the name with a status dot right after it (Installed, Downloading, Download incomplete,
    Damaged, Not downloaded; the word is its tooltip and accessible name) and the action at the far
    right. Then a detail line: the model's trade-off on the left and its size on the right ("… MB
    download" before it is downloaded), or the download's state. **Download** / **Resume
    download** / **Cancel** are text buttons; removing is a red trash button (tooltip **Remove
    model**) that asks once in the row: **Remove** / **Keep**, with the detail line saying the
    model and its index are deleted and photos and folder choices are kept. A download shows a bar
    in the row; a download or loading error shows as a red line under it.
  - **Switching models** (decided 2026-12-10, `model-switching-plan.md`): every model not in use
    has **Use**, which asks once in the row: "Downloads 517 MB and indexes your photos again, which
    can take hours. SigLIP 2 Base keeps answering searches until it's done, then it's removed."
    **Switch** / **Keep**. When the model in use has nothing indexed, the switch is immediate and
    the line says "Downloads 517 MB and uses it for AI Search instead of SigLIP 2 Base." While a
    switch runs, the new model's row shows its download, then "Indexing 1,200 of 3,000 photos" with
    a bar, and a red trash button **Cancel switch** that asks once ("Deletes EmbeddingGemma 2 and
    what it has indexed. SigLIP 2 Base stays in use." **Cancel switch** / **Keep**). The model in
    use loses its trash button meanwhile, and **Use** is hidden. Folder rows keep showing the index
    that answers searches. Searching works throughout; pausing indexing pauses the switch. When it
    completes, a toast says "AI Search now uses EmbeddingGemma 2." and the old model's row goes
    back to Not downloaded with **Use**.
  - **Searchable folders** (the separate Indexing card was merged into it on 2026-12-10, decided by
    the human). Each fact shows in one place: a folder's state lives in its row, and the title row
    carries only what belongs to no single folder. On the right of the title, two icon buttons
    with tooltips:
    - **Update index** (refresh icon; "Check for changes" before 2026-12-10): looks through every folder for photos added, changed
      or removed outside Kova (nothing watches the folders yet). It spins while that check runs,
      and is greyed out while a check or indexing runs, while paused ("Resume indexing to update the
      index") and without a model.
    - **Pause indexing / Resume indexing** (pause and play icons): stops all background indexing,
      frees the model's memory and lasts across restarts; search keeps working on what is indexed.
      Confirming the setup dialog ends it. The icon itself shows the paused state: no banner.
    There is no overall progress bar and no "Up to date" line: rows show progress and state.
    An error that belongs to no folder (the last pass failed, the pause could not be saved) shows
    as one red line under the description, only while it lasts.
    The list: a row per folder, no icon (2026-12-10), and a last row **+ Add folder…**
    (quiet muted text that darkens on hover; with no folders it is the only row). First line: the name with a status dot right after it (no word; the word is its
    tooltip and accessible name), and **Remove from AI Search** at the far right (a red
    folder-minus button: the photos are never touched, so it is not a trash can). Then the full
    path, small and muted; a bar while indexing or paused; and a detail line with the photo count
    or state on the left and "Updated 5 min ago" on the right. Folders have no pause of their own
    (removed 2026-12-10): the one Pause in the title row covers all
    of them. Statuses, most important first:
    - **Unavailable** (red): Kova can't find the folder, perhaps on a drive that isn't connected.
      Search skips its photos until it is back.
    - **Indexing** (accent, pulsing) or **Paused** (grey) while photos are waiting: a bar and
      "x of y photos indexed".
    - **Out of date** (amber): photos are waiting but nothing is indexing; "n new or changed photos
      waiting".
    - **Incomplete** (amber): the last check couldn't read some subfolders, or the folder has more
      photos than Kova indexes.
    - **Not indexed yet** (grey) before the first check, or **Indexing** with "Looking for
      photos…" while it runs.
    - **Up to date** (green): "n photos" (Updated: just now, minutes ago, today or yesterday at a
      time, then the date).
    Photos that couldn't be indexed are added to the detail ("· 2 couldn't be indexed"). Counts
    refresh at most every 2 seconds while a pass runs.
- **Cloud accounts**: one card per provider (Dropbox today): not connected with **Connect…**, or
  each account's name, email, whether it is still signed in, **Reconnect…** when it is not, and
  **Disconnect…**, which asks once.
- Settings is the home for app-wide options: add them to a section here, not as title-bar
  controls.

## About Kova

- **About Kova** is the last item in the main menu, below a separator after **Settings…** and
  **Keyboard shortcuts**. It opens a small modal in the same surface as Settings: the Kova logo (the app icon in use, Settings → General), the running version (the
  packaged version Tauri reports, with the manifest as the fallback) and one line saying what
  Kova is. Escape or the close button dismisses it; it has no settings or actions.

## Duplicate and paste

In the grid's context menu Masonry layout comes before Flat view, and Paste comes last.

**Menu keys** (decided 2026-12-10, replacing the bare keys of 2026-12-09): a menu shows each
item's real shortcut, the one that works anywhere in the app, and nothing else. While the menu is
open that exact shortcut runs the item, and the menu closes as for a click (zoom items keep the
main menu open). A key without its Ctrl does nothing there: plain letters keep the menu's own
type-to-jump. Items with no shortcut of their own show none.

- Photo, video, folder or selection: F2 Rename, Ctrl+C Copy, Ctrl+D Duplicate, Del Move to
  Trash. Copy path, Show in Files and Flatten folder have none.
- Empty gallery space: Ctrl+2 Masonry layout, Ctrl+1 Flat view, Ctrl+V Paste. New folder has
  none.
- Main menu: Ctrl+O Open folder, Ctrl+2 Masonry layout, Ctrl+1 Flat view, Ctrl+ /
  Ctrl− / Ctrl+0 zoom, Ctrl+, Settings, Ctrl+/ Keyboard shortcuts. New folder has none.
  Refresh has no main-menu entry (F5 only, 2026-12-11).

- **Duplicate** (Ctrl+D, the **Duplicate** item in a photo's context menu and the palette)
  copies each photo or video next to itself. Ctrl+D and the palette act on the selection, or the
   focused photo when nothing is selected; the context menu acts only on its own tile.
   Folders in a selection are ignored.
- **Paste** (Ctrl+V and **Paste** in the empty gallery's context menu) copies the
  photos and videos on the clipboard into the open folder. They come from Kova's Copy or from any
  other app that puts files on the clipboard; anything else on the clipboard (folders, documents,
  text, raw image data) is skipped, and the toast says how many. The menu item is greyed out
  unless the clipboard holds at least one supported file, checked each time the menu opens.
  Paste does nothing in text fields, the viewer, search results, or while a dialog is open.
- **Names:** a copy keeps its name in another folder when that is free; otherwise, and when
  duplicating in place, it becomes "name copy.ext", "name copy 2.ext", and so on. Nothing is ever
  overwritten. The copy keeps the original's modified date, and is verified byte for byte before it
  takes its name.
- **Feedback:** a toast ("Duplicated IMG_2 copy.jpg", "Pasted 3 photos") with **Undo**; a partial
   failure says how many could not be copied and why. Duplicate selects its new copies when they
   show in the open folder. Paste leaves the multiselection unchanged and never checks the new
   files (revised 2026-12-12). Everything one action copied is one undo step.
- **Undo** moves the copies to the Trash, never deleting them, and only while a copy is still
  exactly what was copied: one that was edited since stays, with a message.
- **Platform:** reading the clipboard is Linux-only for now (see `docs/progress.md`); elsewhere
  Paste reports that it is not yet available.

## Image context menu

- Right-click an image or video tile for **Rename…**, **Copy image** (**Copy video** on a video; the file itself goes on the clipboard),
  **Duplicate**, **Copy path**, **Show in Files**,
  and **Move to Trash**. Copy path puts the full path on the clipboard as text; Show in Files opens
  the file manager with the file selected. Actions
  apply only to the clicked tile, even if it is checked, without changing
  which items are checked (see Right-click under Opening and selecting). Rename edits the filename
  stem while preserving its extension; it refuses collisions and is undoable using the Rust
  ledger. Move to Trash uses the existing media Trash/Undo path without a confirmation.
- **Bulk actions**: tile context menus never act on the checked group (revised 2026-12-12).
  Use the selection controls, palette's selection actions, or keyboard shortcuts for bulk work.
  Checking several items does not disable Rename or hide Flatten folder in a tile's own menu.
- **Trash a selection** (decided 2026-12-08): Delete, the selection pill's Trash button and the
  palette's Move to Trash take the selected photos **and folders** together. A folder goes with
  everything inside it. The toast names both (**Moved 3 photos and 2 folders to Trash**) and one
  Undo or Ctrl+Z brings all of them back.
- **Trash confirmation** (decided 2026-12-08): a selection that holds any folder, or 20 or more
  photos, asks first with a title-only AlertDialog like the folder one: **Move 3 photos and 2
  folders to Trash?** (one folder alone: **Move “name” to Trash?**), Cancel focused,
  destructive-primary **Move to Trash**. Fewer than 20 photos with no folder go straight away with
  the usual Undo. A single photo (viewer, context menu) never asks.
- Copy places the validated media file on the system clipboard using Linux `text/uri-list` and
  `x-special/gnome-copied-files`, so it can be pasted into a file manager. Clipboard ownership
  is held by the running app; OS clipboard managers may preserve it after exit. Windows and
  macOS file-clipboard support remains a release follow-up and reports an error for now.

## Folder actions

Approved 2026-12-08, including the dialog sizing, copy and Cancel treatment.

- The empty gallery's context menu also carries the **Masonry layout**, **Flat view** and **Show
  empty folders** checkboxes, the same as the main menu, with their shortcuts, so they are to hand
  where the photos are (decided 2026-12-09).
- **New folder…** is in the main menu and the empty gallery's context menu. It creates a direct
  child of the folder open in the breadcrumb. The name starts selected. The main-menu item is
  disabled in the viewer; search keeps its own text-field context menus.
- Right-click a **folder tile** for **Rename…**, **Flatten folder**, **Copy path**,
  **Show in Files**, a separator and **Move to Trash…**. These act on that folder, without opening
  it; as with photos, right-click leaves the multiselection unchanged. Delete
  and the selection pill trash selected folders too (see Trash a selection).
- **Rename** changes only the folder's name, preserving its contents. New and renamed names
  cannot contain path separators, parent traversal or control characters. Existing names are
  never replaced, even if an empty directory or dangling symbolic link occupies the name.
- **Flatten folder** runs directly from the context menu, without a confirmation. Rust checks
  direct children and every destination for conflicts before moving anything. It lifts every
  direct child, including hidden and non-media files, whole subfolders and symbolic links as
  entries (never their targets). It does not recursively unpack subfolders. The emptied folder
  goes to Trash. A known destination collision blocks the whole action; a later failure reports
  the partial result and keeps every completed move undoable. Newly arrived children keep the
  original folder in place. At most 100,000 direct children are planned in one action. A loading
  toast reports the operation, followed by its result and **Undo**. Conflicts/failures are shown
  in the toast. Duplicate jobs and Rename/Trash on that folder are disabled until it finishes.
  Pending state survives tile unmounting. Dismissing its progress toast does not cancel the job.
- **Move to Trash** opens a title-only shadcn AlertDialog: **Move “name” to Trash?** Cancel has
  initial focus; no operation runs until **Move to Trash** is explicitly chosen. The entire
  directory goes to Trash, including nested contents.
- New folder, Rename and Trash dialogs have 16px titles, 14px supporting text when needed,
  36px-tall buttons, a **secondary** Cancel button and no divider above the actions. The two
  action buttons share the full content width equally, with a 12px gap. Name fields use a column
  layout with a 6px gap between label and input. Dialog padding is 16px; name inputs sit 12px
  above the action buttons, with 16px between the heading and field. **New folder** and **Rename**
  share the left-aligned title, label and input text; New folder adds one supporting line naming
  the parent folder. Both have an accessible top-right close button, disabled while an operation
  is pending. Closing without submitting does not change files.
  Confirmation dialogs use content width: the title and two buttons determine their natural
  width; status and error messages wrap within it, and only the viewport caps the width. There
  is no fixed baseline or minimum width. Loading keeps the action label's space to avoid
  resizing the dialog.
  The Trash confirmation uses **destructive-primary**, matching Mnemee: a red gradient
  (`#dc302b` to `#c52222`), white text in both themes, a red border and darker hover colors.
  These colors live in the existing theme tokens. Trash confirmations show only their title
  and action buttons normally; explanatory descriptions were removed at the human's request.
  Errors appear when relevant. Dialogs omit aria-describedby when no description is rendered.
- Dialogs own the keyboard. Pending operations cannot be submitted twice or dismissed before
  their result is reported. Errors remain in the dialog. Successful rename, flatten and folder
  Trash offer Undo in the toast and through Ctrl+Z; Rust alone issues and consumes the tokens.
  An interrupted undo keeps its progress and can be retried after resolving a conflict.
- References to paths actually renamed or lifted (pinned, recent, navigation and selection)
  follow the move and its undo. Trashed paths and the original flattened container are retained
  as unavailable references until restored. Search-folder registrations remain path based;
  renaming a registered root requires choosing its new path in Search settings. Changes wake
  normal search reconciliation without extending the user's indexing consent to the parent.

## Surfaces and cursors

- Text fields use an accent-colored border on pointer or keyboard focus, without a focus ring;
  invalid fields keep a destructive border. Text selection uses a strong accent tint (90% accent mixed with black) and white text,
  closer to a native selection highlight in both themes.

- The window behind a dialog, a confirmation or the command palette is dimmed and blurred by the
  same 16px (`backdrop-blur-lg`; made stronger and equal on 2026-12-08), except Settings, which
  opens with no scrim. The title bar is never covered by the scrim; only its inert controls dim
  (see Window and title bar).
- Menus, context menus, tooltips, toasts and the viewer's info card share one restrained surface (`GLASS` in
  `src/lib/glass.ts`): mostly opaque, lightly blurred, hairline ring, a barely-there shadow. **No
  inner highlight or gloss, and not highly transparent.** Do not imitate Apple's Liquid Glass.
- Controls that float over content use the clearer `FLOATING_GLASS` (changed 2026-12-06/07, at the
  human's request): the name pills on tiles, the viewer's arrows, zoom island and video player,
  and edit mode's surfaces. More translucent and more blurred, with a faint inner
  highlight so the edge reads over any picture; `ERROR_GLASS` is its red-tinted form for errors.
  They are pills or rounded cards, not `rounded-lg` boxes. Fade gradients are not used.
- Keep it minimal: menus and the sidebar use `rounded-lg` at most, menu rows and tooltips
  `rounded-sm`/`rounded-md`; the sidebar, docked to an edge, carries no shadow, only a hairline
  border.
- User-supplied file and folder names in toast messages are capped at 32 Unicode code points;
  longer names keep the first 20 and last 11 around an ellipsis, preserving recognizable endings
  and common extensions. This is display-only; filesystem paths and names remain unchanged.
- The toast is one floating glass pill, bottom centre (a rounded card if its text wraps). All
  toasts use the same mostly opaque `GLASS` as dropdowns and context menus (changed 2026-12-08);
  error toasts keep a red icon and dismiss control. A toast with an action keeps its message
  and **Undo** together in the main pill; **Dismiss** sits on its own 40px glass circle, 8px
  to the right, vertically centered. Both surfaces enter and leave as one group. Toasts without
  an action keep the inline dismiss button. The message width reserves room for the separate
  circle on narrow windows; long text wraps. Undo and dismiss buttons remain round. Undo has
  an accent tint (12%, 22% on hover); dismiss has the same 14% hover tint as the viewer's glass
  buttons. Informational/success toasts stay 2 seconds, errors 3 seconds, and any toast with an
  action 5 seconds (including partial failures with Undo). A loading toast has a spinner and
  stays until the operation finishes or is dismissed.
  On an error toast the dismiss button is red
  (its ✕, and a red tint on hover).
- The grid keeps the same space (`GRID_PADDING`, 10px, the sidebar's inner gutter) from the title
  bar, the sidebar (or the window edge when it is collapsed) and the bottom. On the right the
  grid reserves the same 10px whether or not a scrollbar is visible, so the tiles stay in place
  when the scrollbar appears or disappears.
- Hover and focus colours inside menus are translucent tints of the foreground
  (`bg-foreground/[0.08]`), never solid `bg-accent`, so they blend with the surface.
- Tab-like switchers (view toggle, aspect presets) share one sliding thumb. The hairline ring is
  on the control (the track), not the thumb; the thumb is only a surface step plus the foreground
  text/icon colour. It is a clipped active-coloured copy of the control, so a label's colour flips
  exactly where the thumb's edge crosses it. Keyboard focus rings stay above the thumb and remain
  fully visible. Options carry no hover fill; hover only changes the text/icon colour.
- Every enabled interactive control (buttons, menu items, links, sliders) shows a pointer
  cursor. This is a base rule in `src/styles/theme.css`; disabled controls keep the arrow.
  Do not give menu items `cursor-default`.
- Breadcrumb separators are a text slash `/` at 60% of the muted colour (changed 2026-12-06; they
  were thin chevrons, nudged down to sit on the lowercase letters). Being a glyph it lines up with
  the names with no nudging. Every crumb has the same horizontal padding so the rhythm is even.
  Outside the home folder the root is written `/` and has no separator after it (`/ mnt / media`).
- The breadcrumb takes the free width of the bar and fits itself to it (changed 2026-12-06).
  A folder name longer than 160 px is cut with an ellipsis (the last segment, 320 px). When the
  whole path still does not fit, the folders in the middle fold into a `…` button, as in file
  managers: the first segment (Home or `/`) and the last always stay, and as much of the end of
  the path as fits is shown after the `…`. The button opens a menu of the folded folders in path
  order; choosing one opens it. The tooltip of every segment is its full path. Widths are
  estimated from the character count (`src/lib/breadcrumb-fit.ts`), slightly generously, so a
  path folds a little early rather than late. With the viewer open, the photo's file name is the
  last segment (`aria-current`, in place of the folder heading; the viewer shows no name of its
  own), after the crumbs of its folder, and it follows as you step through photos.
  The folder's own crumb closes the viewer; the others open that folder.

## Motion

- One motion vocabulary, defined as tokens in `src/styles/theme.css` and mirrored for JS motion in
  `src/lib/motion.ts`. Do not hand-roll curves and never use `ease-in` on UI.
  - `ease-out` `cubic-bezier(0.23, 1, 0.32, 1)` — entering and exiting (menus, tooltips, toasts,
    the viewer and edit overlays).
  - `ease-in-out` `cubic-bezier(0.77, 0, 0.175, 1)` — something moving on screen (the segmented
    thumb).
  - `ease-drawer` `cubic-bezier(0.32, 0.72, 0, 1)` — the sidebar collapse and its icon fill.
  - `ease` (plain) — hover and colour changes only; an enter curve makes a hover feel sluggish.
  - Tailwind's `ease-out` and `ease-in-out` utilities resolve to these strong curves.
- Durations: 100ms press feedback; 150ms hover, popovers, tooltips and dropdowns; 160ms the
  segmented thumb; 200ms panels and sidebar. Photos open in 140ms and return to the grid in 120ms.
  The toast moves
  like the selection pill (changed 2026-12-07): it rises half its height while fading in over
  160ms and leaves the same way in 120ms. A toast that replaces another changes in place: the
  pill eases to the new size in 150ms while the new content fades in. Pressing Undo keeps the
  toast up until the result replaces it. With reduced motion there is only the fade.
- `transition-colors` is the default for hovers; never `transition-all`.
- `prefers-reduced-motion` collapses durations (base rule in `theme.css`), and Motion runs with
  `reducedMotion="user"`.

## Editing

Edit mode replaces the viewer's chrome on the same photo (changed 2026-12-12). Everything is a
preview until saved; the original is never touched by previewing.

- Open with **E** (viewer or grid) or the viewer's Edit button. GIFs cannot be edited (editing
  would flatten the animation); the buttons and keys say so instead of failing.
- The same photo scales and recentres over 160 ms between the viewer and the editing area.
  The crop frame moves with it. The background stays still. Edit controls slide and fade in from
  the top and bottom over 150 ms, starting 10 ms behind the photo so they settle together.
  When zoomed or panned, the rows start beyond the photo's edges as it returns to Fit.
  The rows leave over 110 ms. The thumbnail rail and an open info panel slide away and return
  on exit, preserving the rail's scroll position. Hidden controls do not take clicks or keyboard
  focus. Reduced motion switches immediately.
- Edit controls use the viewer's 12 px edge inset. Leave another 12 px between each row and
  the area where the whole photo fits, also allowing 12 px on both sides. Centre the photo
  in that area without upscaling. The rail's setting does not affect the edit fit. Moving or
  resizing the crop never moves the controls.
- Tools: rotate left/right, flip horizontal/vertical, a draggable crop frame with eight handles,
  aspect presets (Free, Original, 1:1, 4:3, 3:2, 16:9), undo/redo of edit steps, and Reset.
  Presets are landscape on a wide image and portrait on a tall one; rotating a locked crop swaps it.
- Keys in edit mode: **Enter / Ctrl+S** save over the original, **Ctrl+Shift+S** saves a copy
  (below), **Esc** cancels (unsaved changes are discarded without a prompt), **R / Shift+R**
  rotate, **M / Shift+M** mirror (flip horizontally / vertically; **H** / **V** too, added
  2026-12-09), **arrows** nudge the
  crop 1 px (**Shift**: 10 px), **Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y** undo / redo an *edit step*.
  Nothing else reaches the viewer or the grid while editing. Space is deliberately not bound to
  save: it would
  also activate a focused toolbar button.
- The rule-of-thirds guides appear only while dragging the crop. The output size is always shown.
- The edit chrome is glass, like the viewer's, grouped by job (changed 2026-12-07):
  - **Top left, history:** Undo and Redo (the same arrow, mirrored) and Reset on one glass
    surface.
  - **Top centre, the output size** (`3024 × 4032 px`) on its own glass island, in red when the
    crop is too small. The top row is three columns, so it stays centred and never overlaps.
  - **Top right, the decision:** Cancel and Save as copy as glass pills, then Save as the one
    solid pill. No menu (changed 2026-12-07). Tooltips and descriptions never explain the
    mechanics (Trash, file names).
  - **Bottom centre, two surfaces:** the aspect presets as round pills, and the transforms
    (rotate left/right | flip horizontal/vertical). They sit side by side and stack on a narrow
    window.
  - No file name or hint: the name is the breadcrumb's last segment.
- **Save** replaces the original: the original goes to the Trash and the toast offers Undo for 5 s
  (Ctrl+Z later). **Save as copy** writes `name-edited.ext` (`-2`, `-3`, … if taken) and never
  overwrites anything; it is not undoable because nothing was lost. The viewer then moves to the
  copy.
- **Ctrl+S and Enter** save over the original; **Ctrl+Shift+S** saves a copy. Neither asks, and
  there is no Settings choice for them (changed 2026-12-11, replacing the Ctrl+S chooser dialog
  and its remembered-choice preference). The buttons do the same: **Save** replaces, **Save as
  copy** copies.
- A save is refused if the file changed on disk since editing began, and a failed save keeps the
  edit open so nothing is lost.
- Saving keeps the format. Metadata that could not be kept is reported in the toast, not hidden.

### Quick rotate

R / Shift+R rotate without opening the editor, through the same safe replace as a normal edit.
Several photos rotate as one undoable action with progress in the title bar, and a failure on one
file never stops the others (each outcome is reported).

## Dragging photos onto folders

Approved 2026-12-07, for one or several photos and videos. Dragging folders is not built yet.

- Press a photo tile with the primary button and move 6 px to lift the photo. Less movement is a
  normal click. Ctrl and Shift presses and touch never drag.
- The photo in hand (changed 2026-12-07): a copy of the tile's own thumbnail at the tile's size,
  held under the pointer at the point where it was grabbed. It lifts off at the same size (no
  growth; removed 2026-12-07), its soft shadow coming up in 160ms; there is no label. It keeps that size while dragged and shrinks only over a
  target: to the size of a print over a folder card, to a small 44 px chip over a sidebar row,
  and back to the tile's size on leaving it (180ms). Between targets of one list it keeps their size: anywhere over the sidebar (headings, gaps, padding) it stays a chip, with only the row under the pointer highlighted; leaving a folder card it keeps print size for 120ms, so crossing the gap to the next card does not make it grow and shrink. Over a photo tile it returns to full size at once. Its tile stays behind, faded. The cursor is a
  closed hand everywhere and tooltips are hidden.
- Drop targets are folder cards and the sidebar's Places, Pinned and Recent rows. The folder the
  photo is already in is not a target, and dropping anywhere else does nothing. Only the target
  under the pointer is highlighted: a folder card in the grid does not also light up that folder's
  sidebar row.
- A folder card under the photo makes room for it: its prints part only slightly, each moving a
  little away from the middle, rising a touch more than on hover and tilting barely further, so
  they stay inside the folder (toned down 2026-12-07), and the card is outlined in the accent
  colour. The glass front stays still (changed 2026-12-07: tipping it open in 3D did not
  look good). A sidebar row is outlined and tinted. While dragging, sidebar rows meet across
  their 2 px gaps (an invisible hit area), so moving from row to row never leaves a target.
- Dropping: the photo, already at print size, goes into the folder, settling a little smaller as
  it fades (200ms), then the prints close up again.
  Its tile disappears at once. The folder card shows it immediately, before the move has run,
  using the thumbnail it already had until its own has loaded; Rust keeps the moved file's cached
  thumbnails, so none is made again. As the newest arrival it is the front print.
- Giving up (Escape, release elsewhere, or the window losing the pointer): the photo flies back
  onto its tile. The selection is left as it was. The release of a drag never opens or selects a
  tile.
- Moving keeps the file's name and date. It never overwrites: a taken name refuses the move with
  an error toast, and the card is put right. A moved photo shows `Moved <name> to <folder>` with
  **Undo**; Ctrl+Z works as for Trash.
- **Several at once** (2026-12-07): grabbing any selected photo takes every selected photo
  (selected folders stay behind). All of them stack under the grabbed one (up to 40 drawn, so a
  huge selection stays quick), each tilted a few degrees. The others gather in from their tiles in 180ms, leaving from where each tile is on screen and closing on the pointer, so a fast drag does not pull the spread along with it (no gathering with reduced motion). There is a count badge at the top corner
  that keeps its size. The stack scales over targets like a single photo, and all their tiles
  fade. One drop moves them all, the grabbed one last so it leads the folder card; Undo and Ctrl+Z
  undo them as one action. Photos already in the target folder stay. A photo that cannot move (a
  taken name, say) never stops the others, and the toast says how many failed.
- Grabbing an unselected photo drags only that one and leaves the selection alone.

Dragging a folder or photo from outside onto the window opens it (see Opening from outside).

## Trash and undo

- Never permanent: everything goes to the freedesktop Trash.
- Undo works by opaque tokens issued by Rust when a file is trashed or replaced (a recovery
  ledger). The frontend cannot name a file to restore, and a token Rust did not issue does nothing.
- After a move, a toast reads "Moved N photo(s) to Trash" with **Undo** for 5 seconds; Ctrl+Z
  undoes the most recent action later (in-memory history, 20 actions).
- Undoing from the viewer reopens the restored photo. Undo never overwrites a file that
  appeared at the original path; it reports the problem and keeps the item undoable.
- Failures are shown in an error toast; successes in a partly failed batch stay undoable.

## Regression tests

- `src/App.test.tsx` → `describe("command palette (docs/interaction.md)")`: shortcuts, tabs,
  folders, photos, recent photos, grid keys, selection actions, pickers, focus, keys over the
  viewer.

- `src/App.test.tsx` → `describe("selection contract (docs/interaction.md)")` and the `viewer`
  and `application shell` blocks.
- `src/App.test.tsx` → `describe("AI Search (docs/interaction.md)")`: entry and setup, the
  grid staying under an empty field, closing on blur and by the button, results in place with
  Relevance, clearing back to the folder, Enter only, latest request wins, Escape order and
  restored selection, viewer order, Trash from
  results, leaving on navigation, coverage wording, Settings. `src/features/search/search.test.ts`
  covers the wording helpers.
- `src/features/edit/*.test.ts` and `describe("editing")` in `src/App.test.tsx` → algebra and crop
  parity with Rust, edit session history, and every edit/rotate flow.
- `crates/gallery-core/tests/editing.rs` and `tests/crash.rs` → saving, metadata, failure
  injection, and a real process kill mid-save.
- `src/features/grid/GalleryView.test.tsx` → row positions stay contiguous across window
  resizes and zoom changes (the virtualizer's cached offsets must be reset when the tile size
  changes), including folder section headers; `src/features/grid/rows.test.ts` covers section rows
  and vertical moves.
