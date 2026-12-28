# Kova — Live Progress & Handoff

> **Purpose:** this file is the single handoff point for any agent or human picking up the work.
> Update it after every meaningful task. Do not mark a task complete unless its checks actually
> ran and passed.

Last updated: 2026-12-28

## Current milestone

**M1, M2 and M3 are complete** (the human approved M3 on 2026-12-02). **All photos** (approved
2026-12-02) and **video support** (approved 2026-12-03) are built on Linux; their sections below
list what is still unverified. **Do not begin M4 (polish) without approval.** The human is
collecting UI/UX issues from a hands-on review.

## No color palettes for videos (2026-12-23, requested by the human)

- [x] Removed the video part of color T3: `photo_palette` (was `media_palette`) refuses videos, the
      background filler never notes one, and a video's info panel has no Colors row. Color search
      never used video palettes, so its results do not change.
- Video palettes already in a user's metadata cache are left there unread; clearing the cache or a
  new palette version drops them.

## Floating glass finish (2026-12-22, requested by the human)

- [x] `FLOATING_GLASS` and its docked, accent, red and error variants reworked in
      `src/lib/glass.ts`: thinner tint, 20 px blur with saturation 1.8 and a slight brightness
      shift, grain and top sheen (`--glass-texture` in `theme.css`) and a wide soft shadow. The rim
      is the old one (bright top, faint all round); a dark outer hairline and a light bottom line
      were tried and dropped at the human's request, as they set the rim in and evened it out. Hovers keep the grain (`FLOATING_GLASS_HOVER`,
      `DESTRUCTIVE_GLASS_HOVER`); the toast's dismiss button on `GLASS` uses `GLASS_HOVER`.
      Checked on the hidden display over generated pictures (white, black, busy, vivid): text
      contrast at least 4.6:1, and 1080p60 playback with the bar showing at 0 dropped frames
      (`docs/perf.md` "Floating glass").
- [x] The folder card's glass front has the same material (`folder-face.tsx`): blur 6 → 10 px,
      saturation 1.5 → 1.8, the brightness shift and the grain; lip, sheen, shadow and fill kept.
      Scrolling 30 folder cards on the hidden display: 60 fps in both builds and both themes.
- [ ] Native Linux: the human looks at the viewer controls, player bar, rail, tile pills and
      selection pill, and the folder cards, over real photos in both themes.
- [ ] Not checked: the WebKit on macOS and Windows' WebView2 render the same blur, saturation
      and grain; HiDPI scaling of the grain tile.

## Video judder after seeking (2026-12-22, reported by the human)

- [x] Cause found and fixed: WebKit's `pulsesink` audio clock runs 3–4% slow and then fast for
      about 7 s after every seek, and the video follows it. `webkit_env.rs` now ranks
      `pipewiresink` first (`docs/decisions.md`, `docs/perf.md` "Judder after a seek"). Measured
      on the hidden display: 1.00× and 59–61 fps after seeks instead of 0.96–1.04× and 55–58 fps;
      mute, volume, fallback without PipeWire and hover churn checked.
- [ ] Native Linux: seek by clicking on the progress bar (inside and past the buffered range) in
      the human's clips with sound on, through speakers and, if used, Bluetooth headphones.
- [ ] Linux, not covered: storage slower than WebKit's on-disk copy of the file (external or
      network drives). A seek past the copy then waits for it; measured as a 10 s freeze at 40 MB/s.

## Full-height video under the rail (2026-12-22, requested by the human)

- With the thumbnail rail on, a windowed video fills the viewer's full height and the shared rail
  lies over its bottom edge instead of taking 84 px below it (`Viewer.tsx`, `MediaArea.tsx`,
  `ThumbnailRail.tsx` `overVideo`). The player bar floats 8 px above the rail as before.
- Over a video the rail shows and hides with the player bar (`hidden`, fed by the player's
  `onControlsChange`): it hides after two idle seconds while playing, stays while paused, and a
  resting pointer or keyboard focus on it keeps both. Photos are unchanged.
- Fullscreen shows no rail: the rail copy inside the player, its lip and reveal target, and the
  bar's extra bottom room below 80 rem are gone. Page Up/Down still browse files.
- [x] Typecheck, lint, build and the full frontend suite. No Rust changed.
- [ ] Native Linux: landscape and portrait videos in a normal window with the rail on; the rail
      and bar hiding and returning together; a pointer resting on the rail; moving between a
      photo and a video (same rail, same scroll); fullscreen with no rail.

## Seek count on the playhead (2026-12-22, requested by the human)

- A key seek (←/→, J/L) no longer shows the large glass pill over the picture. The playhead turns
  into a small solid pill on the timeline with the seconds moved (+5, +10, −5), growing from the
  playhead and kept inside the track near either end (`SeekBar.tsx`). Key presses already showed
  the controls for two seconds, so the bar is there to carry it, in fullscreen too.
- Accumulation and its 420 ms window are unchanged. `docs/interaction.md` records the change.
- [x] Typecheck, lint, build and the full frontend suite. No Rust changed.
- [ ] Native Linux: the pill's size and legibility in light and dark, at the start and the end of
      a video, in the window and in fullscreen; whether 420 ms feels too brief now that it is
      smaller.

## App icon picker (2026-12-22, approved by the human)

Proposal: `docs/proposals/app-icon-picker.md` (decisions in its section 10).

- T1 (hand test on GNOME 50, Wayland) done: rewriting Kova's per-user icon files changes the Dock
  and app grid, but only once the icon cache is rebuilt (`app-icon/t1-results.md`).
- The four masters in `assets/icon/variants/` now have flat pure white or pure black tiles
  (requested by the human during T1).
- T2 done: `bun run icons:export` (`scripts/export-icons.sh`) exports every size of every variant
  into `assets/icon/variants/<variant>/` and the default icon (from `variants/light.png`) into
  `assets/icon/`, `public/kova.svg` and `src-tauri/icons/`. Re-running it is byte-identical except
  `icon.icns`, which `tauri icon` encodes differently each run.
- [ ] The human looks at the 16–32 px renders (T2 gate). Run `bun run install:local` to see the new
      default icon in the launcher.
- The embedded icon assets moved from T2 to T3, so no unused code landed before it was used.
- T3 built: `src-tauri/src/app_icon/` (embedded icons, the choice in `<config>/kova/app-icon`,
  the Linux launcher writer with its created/replaced record and icon cache rebuild, the window
  icon, Match appearance through `WindowEvent::ThemeChanged`), commands `app_icon_status` and
  `set_app_icon`, event `app-icon-changed`, wrappers in `src/lib/bindings.ts`. Dependencies:
  Tauri's `image-png` feature and `dirs` 6 in `src-tauri` (both already in `Cargo.lock`). With the
  default choice and nothing written, startup touches no icon file.
- [ ] Not yet seen in the native window (needs T4's Settings row): the Dock change through the
      app, `Window::theme()` following Ubuntu's Appearance switch, and Kova's Wayland app id.
- [ ] Without `gtk-update-icon-cache`, the cache is not rebuilt and GNOME may keep the old icon
      (T1). Deleting the stale cache instead needs the human's decision.
- T4 built: Settings → General → **App icon** (four tiles, a radio group) and **Match
  appearance** (`src/features/app-icon/`), the platform line and the disabled state, and the
  About dialog showing the icon in use. `docs/interaction.md` updated; 9 new frontend tests.
- T4 check, first round (2026-12-22): the Dock kept the old icon until the app grid was opened.
  Fixed: after each change Kova touches its `.desktop` file so the Shell reloads the launcher
  (checked by hand first; `app-icon/t1-results.md`).
- T4 check, second round (2026-12-22): the Dock waited for the Settings dialog to close. GNOME
  applies the reloaded launcher on its next screen repaint, and an idle screen does not repaint;
  Kova now redraws its window at about 150 ms, 500 ms and 1.5 s after a change. Match appearance
  removed (it could not follow while Kova is closed; the human decided a toggle is not worth it),
  and no confirmation after a pick (the human's call).
- T4 check, third round (2026-12-22): the Dock changed by itself, but only after a few seconds.
  A separate icon name per variant, switched in `Icon=`, was tried by hand and was not instant
  either: GNOME Shell checks the icon folders at most every 5 seconds or so, and there is no
  faster way short of changing the user's icon theme setting. Kova now touches its launcher
  again about 5.5 s after a change and redraws, so the Dock is up to date within about 6 s.
- [x] The human's check in the native Linux window (T4 gate), 2026-12-22: the Dock follows every
      pick by itself within about 6 seconds, with Settings still open.
- [ ] Not confirmed separately: back to black on white restores the installed icon; About shows
      the picked icon. (Rust and frontend tests cover both.)

## Empty and error states (2026-12-21, M4 polish; the human approved this slice)

- The gallery error state now uses the real backend code instead of a generic one
  (`use-gallery-data.ts`), so it can tell states apart: a folder that is gone says "This folder no
  longer exists", explains it may have been moved or deleted, and offers Try again plus **Go to
  parent folder** (the root has no parent). A permission failure says "Kova can't open this
  folder" with Try again and Open another folder. Other failures keep the generic copy. All
  photos says "Couldn't load your photos", not "this folder".
- A folder deleted or made unreadable while open now turns into that error state: the watcher's
  `notFound` / `permissionDenied` event re-reads the listing instead of leaving stale tiles under
  a tiny warning icon (`use-folder-listing.ts`). Other watcher errors keep the title-bar tip.
- The empty folder state now says "No photos or videos here" (the documented convention), which
  stays true for a folder whose files are all unsupported.
- The image viewer's failure card names the file and adds **Open in default app** beside Back to
  grid (`ViewerMessage`, `MediaArea`, `Viewer`), matching the video fallback. Corrupt images and
  unsupported encodings share it.
- New app-level `AppErrorBoundary` (`src/app/AppErrorBoundary.tsx`, used in `main.tsx`): a render
  crash shows "Something went wrong" with Try again and Reload window instead of a blank window.

Already designed before this pass and checked in the audit: loading skeletons, the per-tile
"Preview unavailable"/video placeholder, the viewer's "no longer available" card, the video
fallback, thumbnail-queue and scan activity in the title bar, search setup/no-results/error notes,
palette empty and error rows, settings loading/error/empty sections, sidebar "No places found",
inline dialog errors, and save/trash/undo failure toasts.

- [x] `bun install`, typecheck, lint, production build, and the full frontend suite (60 files,
      669 tests, `--maxWorkers=2`; re-run 2026-12-22). Prettier on the changed files. The existing bundle-size
      warning remains. No Rust changed.
- [ ] Native Linux: a folder deleted while open; a folder made unreadable (`chmod 000`); a
      corrupt photo in the viewer; the empty folder line; light and dark.

## Compact video controls (2026-12-11, requested by the human)

- The existing full-width bottom dock is 56 px tall at the default text size (was 72 px), with
  4 px vertical padding and the same 32 px button targets. The timeline is 3 px, growing to 5 px
  on hover/focus. Play has a quiet circular fill and the seek controls use numbered 10-second
  arrows. Playback, shortcuts, scrubbing and auto-hide behavior are unchanged.
- `DOCKED_GLASS` keeps the image controls' frost, blur and saturation, with only a faint top
  highlight instead of a rim around the dock. Other glass surfaces are unchanged.
- Human review follow-up: restored the volume track to 6 px, made the time control a full pill,
  and balanced icon weight. Outlined controls share 20 px / 1.75 stroke; fullscreen is reduced to
  18 px after screenshot review to balance its wide corners. Filled Play/Pause use 16 px without
  a stroke so Pause no longer dominates the 10-second controls. Button targets stay 32 px.
- [x] Browser preview with a generated video: light/dark appearance, 56 px measured height,
      32 px button targets, playback and elapsed/remaining time. Follow-up checked icon proportions,
      6 px volume track and the time pill in both themes. Temporary preview files removed.
- [x] `bun install`, typecheck, lint, all 528 frontend tests (`--maxWorkers=2`), production build,
      changed-source formatting and diff checks; Cargo fmt, workspace clippy and workspace tests.
      Rust tests needed loopback access after sandbox socket denials. An initial frontend run
      caught a folder-preview test during concurrent work; its targeted and full reruns passed.
      The existing production bundle-size warning remains.
- [x] Fullscreen size follow-up: install, typecheck, lint, build, formatting and diff checks pass;
      Cargo fmt/clippy pass and workspace tests pass serially after the parallel run reached the
      OS watch limit. Frontend full run: 527 passed, one unrelated AI Search timing failure;
      that search test passed on its own, as did all 27 player tests.
- [ ] Native Linux: review the compact dock over bright/dark video and in fullscreen. Windows
      and macOS still need their own native visual checks. This is the requested video-control
      refinement only; the broader M4 gate remains in place.

## Sidebar and search close controls (2026-12-10, requested by the human)

- Pinned and recent sidebar rows keep their hover tint over the remove button, while selected and
  drag-target styling take precedence. Sidebar remove and search clear use rounded-square corners.
- The search spinner replaces the search icon; Clear appears only with query text, including
  while searching. It cancels pending search and keeps the field focused. Escape closes search
  directly and restores the folder; the title-bar search button and Ctrl+F also toggle it.
- [ ] Native Linux: check the hover tint and corner shape on both light and dark themes.

## Solid folder search restored (2026-12-11, requested by the human)

- Returned to the solid, square-cornered, in-flow search row after the glass trial. Removed the
  overlay, scroll-driven ring, shared MotionValue reporting and grid-padding adjustment/animation.
- Normal grid padding remains. The scroll gutter fix stays, so thumbnails do not crowd the search
  row while scrolling. Escape closes directly; the text-only Clear button and spinner placement stay.
- [x] Validation: all 524 frontend tests, typecheck, lint, production build and diff checks pass.
- [ ] Native Linux: check opening/closing at the top and while scrolled, and the clear gutter.

## Hover cleanup across the app (2026-12-10, requested by the human)

- Shared document hover lifecycle clears pointer-owned state and timers on window exit, focus
  loss, pointer cancellation and document hiding. Fresh mouse/pen input restores hover; focus
  alone does not. Sidebar preference, selection, keyboard focus and viewer playback are retained.
- Existing Tailwind transitions stay in place. A guarded `hover` variant also covers `group-hover`
  and portals, while focus and selection styles remain independent. Tooltip, sidebar, grid video
  and player hover state share the reset. No new animation library or dependency.
- Linux: `src-tauri/src/hover.rs` forwards GTK pointer exits before WebKitGTK handles them, as a
  fallback for missed DOM leave events. Focus uses Tauri's native window event on every platform.
- [x] Validation: `bun install`, typecheck, lint, all 501 frontend tests
      (`bun run test --maxWorkers=2`), production build, changed-source formatting and diff checks;
      Cargo fmt, workspace clippy and workspace tests. Rust socket tests passed with loopback
      access after the sandbox blocked their binds. The build retains its bundle-size warning.
- [ ] Native Linux: rapidly leave each window edge after hovering the sidebar toggle, a photo,
      a video, a tooltip and player controls; switch apps, minimize, and return. Confirm selected
      and keyboard-focused tile captions/checks remain and previews restart on fresh movement.
- [ ] Windows/macOS: verify shared DOM exit and native focus handling. Add equivalent native
      pointer-exit routing if either webview drops DOM exits; the GTK bridge is Linux-only.

## Automatic search maintenance plan (2026-12-10)

- [x] Wrote the [detailed implementation plan](proposals/local-retrieval/automatic-maintenance-plan.md)
      for automatic action/watcher updates, fallback checks, root identity/relocation, protected
      retention, migrations, UI integration and native evidence (AM1–AM9).
- Human decisions: consent follows verified selected-folder moves; disconnected drives must never
  expire under the 30-day missing-folder cleanup. Manual checking is a recovery tool.
- The plan proposes counting only verified eligible missing time, excluding disconnected, closed,
  suspended and uncertain intervals; this can take longer than 30 calendar days. Engineering
  defaults, native identity evidence and formats remain subject to the plan's review gates.
- [ ] Review the plan, then explicitly authorize an AM task. No implementation started. Existing
      search native-review and M4 gates remain in force.

## Settings redesign (2026-12-10, requested by the human)

- [x] Settings is a wide dialog with a sidebar (General, Viewer, Videos, AI Search, Cloud accounts),
      larger text, dropdowns instead of segmented controls, and one header line for the sidebar
      title, the section title and the close button (`docs/interaction.md`, Settings).
- [x] AI Search shows a progress bar for each searchable folder ("x of y ready"), an overall bar
      while a pass runs, and a bar for the model download. Search coverage now counts photos per
      folder in `gallery-core` (`FolderCoverage::photos/ready/unusable`, Rust test in `t5_tests`).
- [x] Per-folder pause removed end to end; one global Pause remains (`docs/decisions.md`). Old
      folder lists that mark a folder paused load it as active (Rust test in `folders.rs`).
- [x] Removing a folder is a red folder-minus button, not a trash can: the photos are never touched.
- [x] The Search model card lists every model in the catalog by its own name ("SigLIP 2 Base") with
      its trade-off, status dot and size; removing the model is a red trash button that asks once
      in the row (`docs/decisions.md`). `search_status` sends `models` beside `model`.
- [ ] Linux: the human checks the Search model row in the native window (download, cancel, remove).
- [ ] Model switching and a second model (EmbeddingGemma 2, PRD §2.2) are not built: the list has
      one row, and only the model in use has actions.
- [x] vitest and eslint skip `.claude/`, where other git worktrees live.
- [x] Required checks pass (2026-12-10).
- [ ] Linux: the human looks at Settings in the native window: sizes, alignment with the close
      button, dropdowns opening above the dialog, and the folder bars moving during a real pass.
- [ ] Rename the rest of "photo search" in the UI (setup dialog title, command palette entry,
      search view label) to AI Search if wanted; only Settings says AI Search so far.

## Palette name search and match floor (2026-12-09, approved by the human)

Step 1 of 3: name search and ranking. Step 2 calibrates the floor on a real library (a read-only
query run the human scores); step 3 sets it.

- [x] `gallery_core::retrieval::names`: photos and folders by name across searchable folders,
      graded exact, prefix, word start, contains; rebuilt only when the catalog changes; files
      that went away are skipped. `SearchService::find_names`, Tauri `search_names`.
- [x] `ModelSpec::close_match_floor` per model; search hits carry `close`. SigLIP 2's 0.08 was
      measured on the human's library (80 photos) on 2026-12-10 and kept; re-check on a larger one.
- [x] Palette: chips removed; one Photos list (strong names, close meaning, other names). Rust and
      frontend tests cover grading, scope, stale files, the floor and grouping.
- [x] Loose matches removed from the palette and the folder search (2026-12-10): nothing below the
      floor is shown; "No results available" invites a better description instead.
- [x] Folder search empty state: "No results available" and a line naming both ways to search,
      then a still of both (file name, description); no "0 matches"; Clear centred under Close
      (2026-12-10, `docs/decisions.md`). Checked in a browser preview, light and dark.
- [x] The palette's Search tab shows the same empty state when a typed search finds nothing.
- [ ] Native Linux: check the empty state in the folder search and the palette, and the search
      row's alignment with the title bar.
- [ ] Videos by name: the search catalog skips videos, so adding them needs a catalog change (V2 in
      `docs/proposals/video-search/video-search.md`, proposed 2026-12-23, not approved).
- [ ] Folders without photos of their own anywhere below are not found by name.
- [ ] Native Linux: check speed of name search on a large library and the grouping by eye.

## Instant sidebar hiding in the viewer (2026-12-08, requested by the human)

- [x] Opening a photo or video instantly collapses the full-height sidebar and moves the history
      arrows, breadcrumb and toggle icon into the collapsed layout. Closing the viewer instantly
      restores the saved expanded/collapsed state and width. Manual sidebar toggles keep their
      existing animation, including after repeated viewer visits.
- [x] Sidebar content remains mounted; the covered grid keeps its geometry to preserve scroll.
      The saved sidebar preference is never changed by viewing. Regression tests cover both
      sidebar states, repeated visits, next-photo navigation, Escape and Back to grid.
- [x] Validation: Bun install, typecheck, lint, all 377 frontend tests, production build and changed
      source formatting; Cargo fmt, workspace clippy and workspace tests. The Rust suite passed
      with loopback access after the sandbox blocked the video-server tests from binding sockets.
- [ ] Native Linux: verify instant entry/exit, opening during a manual sidebar slide, sidebar/grid
      scroll retention, and video/edit mode. Windows/macOS: confirm the same behavior in their
      webviews. This uses shared frontend code and adds no platform-specific implementation.

## Input focus and text selection (2026-12-08, requested by the human)

- Text inputs in folder dialogs and photo search use the accent border on focus, without the
  previous ring. Invalid fields retain a destructive border. Text selection uses 90% accent
  mixed with black and white text for a stronger, native-like highlight. The generated shadcn Input
  remains intact; a shared wrapper supplies Kova's focus treatment.
- [x] Bun install, typecheck, lint, production build and all 387 frontend tests pass. A narrowly
  filtered search test lacked the tree mock supplied by the full suite; the full run passed.
- [ ] Native Linux: verify focus visibility and selection contrast in light/dark WebKitGTK,
  including pointer, keyboard focus and the invalid-name state.

## Toast durations (2026-12-08, requested by the human)

- Informational/success messages: 2 seconds; errors: 3 seconds; toasts offering an action
  (including partial failures with Undo): 5 seconds. Loading remains until completion or
  dismissal. Ctrl+Z can undo after the toast has gone. The `emil-design-eng` skill describes
  notification behavior but does not prescribe visibility durations; these are design choices.
- Bun install, typecheck, lint, production build and five targeted timer/Undo tests passed.

## Toast name length (2026-12-08, requested by the human)

- [x] User-supplied names in folder create/rename/flatten/Trash, image Copy, file moves, saved
  copies and search preparation toasts are shortened to at most 32 Unicode code points; the
  first 20 and final 11 remain, with an ellipsis. Full filesystem names are unchanged. Short
  names remain unchanged. Existing wrapping and accessible status/error content remain.
- [ ] Native Linux: check long names, non-Latin characters and emoji in toast layout.

## Image context menu (2026-12-08, requested by the human)

- [x] Image/video tiles have Rename, Copy and Move to Trash actions for the clicked item.
      Rename keeps the extension, uses atomic no-replace and Rust-issued undo; Trash uses the
      existing media Trash/Undo flow. Copy provides a file URI and GNOME copied-files clipboard
      target via native GTK, validating media in Rust. Errors are surfaced in a toast.
- [x] Validation: Bun install, typecheck, lint, production build and 382 frontend tests; a
      subsequent targeted run passed all four image-context tests (including clipboard failure).
      Cargo formatting/clippy and Rust workspace tests passed across split runs. The full serial
      Rust run hit the known search-worker SQLite lock; that test passed alone and the rest of
      the workspace passed separately with loopback access. The rename fixture covers collision,
      extension preservation and Undo. No real photo folder was used in tests.
- [ ] Native Linux: verify copy/paste into Files on Wayland and X11, including spaces, Unicode,
      clipboard replacement and behavior after exit; test rename, collision, Trash and Undo.
- [ ] Windows/macOS: implement and test native file clipboard formats; Copy currently reports a
      clear unavailable error there. No new dependencies or broad clipboard capabilities.
- [ ] Windows/macOS: reading files from the clipboard (Paste, `clipboard_media` and `paste_files`
      in `src-tauri/src/clipboard.rs`) is Linux-only (GTK `request_uris`); elsewhere it reports
      "not yet available". Duplicate needs no clipboard and works everywhere.
- [ ] Native Linux: check Ctrl+V of files copied in Files (Nautilus and others), Kova's own Copy
      then Paste into another folder, a name clash, Undo, and a clipboard owner that has exited.

## Folder actions and menu-glass toasts (2026-12-08, requested by the human)

- [x] Folder tiles have Rename, Flatten folder and Move to Trash in a glass context menu.
      New folder is available from the main menu and empty gallery space. Global dialogs stay
      mounted across tile virtualization/refetches, own the keyboard and prevent duplicate
      submission or dismissal while a command is pending. Errors stay in the dialog.
- [x] Move to Trash uses the generated shadcn AlertDialog with Cancel initially focused.
      Folder Trash preserves the whole tree; the media Delete shortcut still skips folders.
      Rename, flatten and folder Trash use Rust-issued undo tokens and descriptive undo messages.
- [x] Flatten runs directly from its context-menu item, without a confirmation. Rust checks
      direct children and destination conflicts before moving; all direct entries are lifted one
      level only, preserving subfolders. Known collisions block all moves. Later failures return
      an undoable partial receipt and a warning; interrupted undo keeps progress for retry. The
      emptied container goes to Trash. No user-data tests use real photo folders.
- [x] Rust folder operations live in `gallery-core/src/folders.rs`; Tauri only adapts commands.
      Atomic no-replace rename uses Linux GNU `renameat2`, macOS `renamex_np` or Windows
      `MoveFileExW`. No unsafe overwrite fallback or new dependencies. Only exact moved prefixes
      remap UI path references and undo; search reconciliation is woken without widening consent.
- [x] Dialog feedback applied: 16px titles, 14px descriptions, 36px-tall buttons, shorter copy,
      secondary Cancel buttons and no divider above actions. Follow-up feedback: centered
      content and equal-width buttons spanning the content width with a 12px gap. Spacing
      tightened to 16px dialog padding, a 6px label/input gap, 16px heading/field spacing and
      12px between name inputs and actions. Latest correction: Rename's title, label and input
      text are left-aligned and its description is removed; Rename has a top-right close button
      which cannot dismiss pending operations. Flatten's confirmation and close control were
      removed when it became a direct action. Confirmations now size to title/
      button content (with a viewport cap), with wrapping errors and stable loading width.
      Trash confirmations show only the title and buttons, with errors shown as needed. Direct
      Flatten reports loading/results/conflicts through toasts and offers Undo on success or
      partial success. An in-flight guard prevents duplicate jobs and other context actions on
      that folder. Its loading toast does not auto-expire while the job runs. The primary
      danger variant copies Mnemee's red gradient, border, white text and hover palette into the
      existing theme tokens, in both themes. Layout is scoped to the feature; shadcn controls and
      the shared button primitive are retained. All toast backgrounds now use
      dropdown/context-menu `GLASS`, preserving error icons, Undo duration and existing motion.
- [x] Undo/action toast layout: message and action share the main glass pill; Dismiss is an
      independent 40px glass circle, with an 8px gap and a shared entrance/exit. Main-pill width
      morphing remains; responsive text wrapping reserves room for the circle. Non-action toasts
      keep their inline dismiss control. No timer, action or Rust behavior changes.
- [x] Toast-island validation: Bun install, typecheck, lint, production build, formatting and
      13 notification/Undo/folder UI tests pass. Rendered actual Toaster markup with built styles
      in headless Chrome: independent 40px dismiss circle, 8px gap, vertical centering, and
      wrapped/narrow layouts checked. Native GTK visual behavior remains a manual check.
- [x] Direct-Flatten follow-up: Bun install, typecheck, lint, production build, formatting and
      all 379 frontend tests pass (`bun run test --maxWorkers=2`); the ten folder-action UI tests
      also pass after the final recovery-order check. Coverage includes immediate execution,
      conflict errors, loading/duplicate prevention, partial-result Undo and retained folder
      Trash confirmation. Rust code and its preflight/recovery logic are unchanged.
      Changed: folder action controller/store/menu/dialog, toast store/renderer, UI tests and
      setup, interaction guide and decision record.
- [x] Title-only confirmation follow-up: Bun install, typecheck, lint, build and ten folder-action
      UI tests pass. Tests cover confirmation/preflight, Cancel focus, close controls and Undo.
- [x] Mnemee reference follow-up: inspected its alert/button components and theme palette. Bun
      install, typecheck, lint, build, source formatting and ten folder-action UI tests pass. A
      generated local fixture rendered with the built CSS in headless Chrome: descriptions do
      not widen the dialog; loading keeps its width; buttons stay equal; long titles cap at the
      viewport; the red gradient and white text match in both themes. No native GTK visual claim.
- [x] Dialog layout and close-control follow-up: Bun install, typecheck, lint, production build,
      changed-source formatting and all ten folder-action UI tests pass. Rename's close control
      is covered without invoking file mutations. No Rust code changed in this follow-up.
- [x] Frontend validation: Bun install, typecheck, lint, production build and 375 tests. Rust
      formatting/clippy pass. Ten new folder fixture tests pass, including late collisions,
      partial failure, entry replacement, hidden/non-media items, symlinks/non-UTF-8 names and
      whole-folder Trash/undo.
- [x] All Rust tests pass across split runs: the timing-sensitive existing search test
      `retrieval::t5_tests::queries_are_answered_while_paused_or_while_a_pass_runs` passed alone;
      the remaining workspace suite passed serially with just that test excluded and loopback
      access enabled for the video-server tests.
- [ ] A clean standard workspace run: the search test above hit `search catalog: database is
      locked` in both the first full run and a serial full run. Its search/catalog code was not
      changed by this task. The first parallel frontend run also hit the existing grid resize
      test's 5s timeout; a separate full frontend rerun passed all 375 tests.
- [ ] Native Linux: final context-menu/context-key, dialog focus, short-window and large-name
      checks; create and drag into a folder, rename, one-level flatten, whole-folder Trash and
      all corresponding undo paths on generated fixture folders.
- [ ] Windows/macOS: build and exercise the native no-replace rename and Trash adapters,
      context keys and path/display handling. Other targets, including Linux musl, currently
      refuse folder rename/flatten rather than using an unsafe fallback.
- Known path-based behavior: renaming a configured Search root leaves its old registration
  unavailable until its new path is selected in Search settings. Flatten never enables search
  of the broader parent implicitly. The broader M4 and local-search T7 gates remain unchanged.

## Browse and Layout menu toggles (2026-12-08, requested by the human)

- [x] Moved Folders / All photos from the title bar to a Browse radio group above Layout in the
      main menu. The active option stays checked; Browse is disabled in the viewer.
- [x] Ctrl+1 now toggles Browse and Ctrl+2 toggles Grid / Masonry; their hints sit beside the
      section labels. Preferences persist. Repeat, Shift/Alt combinations, text fields, the
      viewer, Settings and search setup do not trigger either shortcut.
- [x] Browse leaves search and clears selection; Layout works without leaving search. Updated
      app integration tests, the interaction contract and the decision record. No backend,
      dependency or preference-format changes; the broader M4 gate remains unchanged.
- [x] Validation: Bun install, typecheck, lint, 367 frontend tests, production build and changed
      source formatting; Cargo fmt, workspace clippy and workspace tests. The Rust suite passed
      with loopback access after the sandbox prevented the video-server tests from binding sockets.
- [ ] Native Linux: check menu placement, keyboard toggles, persisted preferences and Browse
      switching with populated folders. Windows/macOS: confirm native shortcut handling.

## Full-height sidebar (2026-12-07, requested by the human)

- [x] Sidebar resizes from 200px to 400px (default 224px) by dragging its existing right border;
      the border alone highlights in the accent colour. Width persists in `kova-ui` across reloads
      and app restarts, with validation and an older-settings default. Keyboard resizing, pointer
      capture, cancellation and direct tracking are implemented. History arrows follow the width.
- [x] Browser checks: drag to 330px, reload restores 330px, top/title-bar edge resizes, maximum
      400px at the 900px minimum window, Home to 200px, keyboard steps and accent focus border.
- [x] Sidebar surface reaches the top of the window, retains the rounded top-right corner, and
      slides beneath the fixed main menu and toggle. Back/forward animate together to its far right
      (6px inset) when expanded and return beside the toggle on collapse. Breadcrumb and gallery move
      alongside it; right-side tools stay fixed. Uses the existing 200ms drawer curve, CSS
      transforms, interruptible transitions and the reduced-motion override. Content stays
      mounted and is inert while collapsed or covered by the viewer.
- [x] Required checks: Bun install, typecheck, lint, 361 frontend tests, production build; Cargo
      fmt, workspace clippy and workspace tests. Rust's video-server tests need loopback sockets,
      so the workspace suite was rerun outside the restricted sandbox and passed.
- [x] Browser shell checked expanded/collapsed, quick repeated toggles, dark/light themes and the
      900px minimum window width. Menu/toggle and right-tool positions stay fixed; history arrows move to the sidebar edge.
- [ ] Native Linux: feel-check with a populated folder (grid and masonry), long breadcrumbs,
      Ctrl+B, mid-slide reversals, sidebar scroll retention, reduced motion, dragging the window,
      maximize/restore and the viewer/edit overlay. No native session was exercised for this change.
- [ ] Windows/macOS: confirm the same layout, clipping and motion in WebView2/WKWebView.

## Platform follow-ups (2026-12-02)

Linux is the first development and release target because the human uses Ubuntu and can test it
there. Windows and macOS releases are planned, with native behavior validated on each platform.

- [ ] Verify Documents in Places on Linux, Windows and macOS, including redirected or missing
      Documents folders. Resolution uses each platform's directory through the `dirs` crate.

Trackpad pinch must never magnify the whole interface. It should adjust the grid's thumbnail size
and column count, or the photo zoom when the viewer is open.

- [x] Linux implementation: consume native GTK touchpad pinch events before WebKit page
      magnification and forward scale changes to the grid/viewer (`src-tauri/src/pinch.rs`).
- [ ] Linux: confirm with a physical trackpad in the rebuilt native app. The earlier JavaScript
      guard alone did not prevent native WebKitGTK pinch magnification.
- [ ] Windows: implement or configure equivalent WebView2 pinch handling, then test on a precision
      touchpad (grid, viewer, and app chrome).
- [ ] macOS: implement or configure equivalent WKWebView pinch handling, then test on a trackpad
      (grid, viewer, and app chrome).
- [ ] On each platform, verify that two-finger scrolling works normally and window chrome stays
      at a fixed scale. Do not treat Linux test results as cross-platform validation.

Mouse Back and Forward:

- [x] Linux routes GTK mouse buttons 8 and 9 before WebKitGTK handles them (`src-tauri/src/mouse_history.rs`).
- [ ] Confirm with a physical mouse on Linux, and check the shared `auxclick` path in WebView2
      and WKWebView before their releases.

Window size between runs (2026-12-22, bug report from the human):

- [x] The main window keeps its size and maximized state in `<config>/kova/window`
      (`src-tauri/src/window_size.rs`): saved on close and at exit, applied at startup, clamped to
      the 900×600 minimum and the monitor. Not the position: Wayland gives apps no say over it.
- [x] Linux, 2026-12-22: the human resized, closed and reopened Kova in the native window; it works.
- [ ] Windows and macOS: the same check. Restoring the position there could be added, with a
      check that it is still on a connected monitor.

App icon picker (2026-12-22):

- [ ] macOS (T5): Dock icon at launch; Dock tile plug-in for a pinned,
      closed Kova; custom `.app` icon for Finder, reapplied after updates; Dock cache; Gatekeeper
      with the custom icon; Icon Composer `.icon` for macOS 26.
- [ ] Windows (T6): real 16–48 px window icons through `WM_SETICON`. Shortcuts keep the default
      icon.
- [ ] Linux, other desktops (KDE Plasma, Xfce; X11 and Wayland): the icon theme route works there
      too.

Drag to move (2026-12-07):

- [ ] Linux: the human checks dragging a photo onto folder cards and sidebar rows in the native
      window (ghost, opening front, instant card update, Undo). Automated checks pass.
- [ ] Windows and macOS: folder cards order their previews by the later of creation and
      modification time, which a move within one volume keeps, so a moved photo does not come to
      the front. Find a real "arrived" time (macOS `kMDItemDateAdded`; on Windows perhaps the NTFS
      change time) in `gallery_core::scan::added_ns`.
- [ ] Windows and macOS: pointer-event dragging and the `grabbing` cursor in WebView2 / WKWebView.

Video (see `docs/proposals/video.md` §5). Each OS has its own frame backend and its own webview
codecs, so each needs its own run:

- [ ] Linux: the human checks video thumbnails, playback and seeking (local video server), the
      player bar and hover to play in a normal session. Automated and log checks pass.
- [ ] Windows: Media Foundation backend tests run on Windows (CI or a real machine); WebView2
      playback and seeking over `media://`; HEVC with and without the HEVC extension.
- [ ] macOS: AVFoundation backend tests run on a Mac; WKWebView playback and seeking over
      `media://`; WebM and MKV fall back cleanly.
- [ ] CI: Windows and macOS runners (needs a remote; CI is Ubuntu-only today).

Performance pass (2026-12-09, `docs/decisions.md`):

- [ ] Linux: the human checks scrolling a folder of photos and videos, window resizing (no grey
      strip) and dragging the scrubber in the installed app. Automated checks pass; frame rates on
      the real display are not measured.
- [ ] Linux: the human checks in the installed app that dragging the scrubber pauses and resumes
      without black frames, that the spinner no longer stays over a playing video, and describes
      the hover flicker (not reproduced on the hidden display, `docs/perf.md`).
- [x] (2026-12-10) Linux without a hardware decoder (GStreamer 1.28.0–1.28.2): the udmabuf shim
      mixed old frames into playback after every seek. The workaround is now chosen per machine
      (`docs/decisions.md`): the GL sink is turned off where H.264 is decoded on the processor.
- [ ] Check it on a real machine without hardware decoding (an NVIDIA laptop without
      `nvidia-vaapi-driver`, or Intel without `intel-media-va-driver`): seeking and hover loops,
      and that memory no longer grows with each hover.
- [ ] Windows and macOS: lower the thumbnail workers' priority (`gallery_core::priority` is Linux
      only; `SetThreadPriority`, a QoS class).
- [ ] Windows and macOS: check that `syncWindowBackground` hides the unpainted strip while resizing.
- [x] Linux packaging: the .deb recommends `va-driver-all` and the .rpm `libva-intel-media-driver`,
      so a default install also gets Intel's VA-API driver (the one Ubuntu leaves out). Decided by
      the human: packaging only, no in-app hint and no change to hover previews.
- [ ] Linux: in the installed app, right-click inside a selection of several photos and use Copy
      (paste into Files), Show in Files (all selected there) and Copy paths (2026-12-10, automated
      tests only).
- [ ] Windows and macOS: Show in Files with several items (the opener plugin's multi-item reveal),
      and copying several files to the clipboard (file clipboard is Linux-only today).
- [ ] Fedora: install the .rpm on a Fedora machine, with and without RPM Fusion's
      `intel-media-driver`, and confirm the weak dependency neither fails nor clashes; check that
      Fedora's free build decodes H.264 and HEVC (not verified).

Cloud accounts (see `docs/proposals/cloud/t1-results.md`):

- [ ] Linux: the human connects, restarts and disconnects a real Dropbox account (T1 gate). The
      GNOME Keyring round trip passes (`cargo test -p cloud -- --ignored system_keyring`).
- [ ] Windows and macOS: sign-in through the default browser, and the refresh token in Credential
      Manager / Keychain (`keyring` crate). Untried.

## All photos (2026-12-02, approved by the human)

- [x] Tasks T0–T10 of `docs/proposals/all-photos-plan.md` are built and committed.
- [x] Full required checks passed once, on the tree that also held the uncommitted UI polish.
- [x] Logic checked in the real app on a generated tree (views, grouping, sorting, headers, viewer,
      live updates, trash and undo, skip rules). This found and fixed a bug where switching views
      cancelled the search, and one where the development build dropped the launch folder.
- [ ] Look and feel, large trees and speed are not judged. T11 (release-build measurements) was not run.
- [x] (2026-12-03) Changes made between the first search and live updates starting are picked up:
      once the tree is watched it is read one more time and the differences are applied.
- [x] (2026-12-03) Folders and files that could not be read are counted in the title bar. The
      count comes from the search; live updates do not change it, F5 does.
- Accepted limitation (human, 2026-12-03: nobody is expected to reach this scale; no work
  planned): above 10,000 folders live updates are off, so changes, including trash and edits made
  in Kova, stay stale until F5, and changes made during the first search are not re-checked. The
  limit is checked only when watching starts.

## Video support off by default (2026-12-28, requested by the human)

One Cargo feature, `video`; see `docs/decisions.md` and "Video support" in the README.

- [x] Rust, native shell, packaging, interface, scripts, CI and tests, with and without the feature.
- [ ] The human checks the default build in the native window: no videos, no video settings, and
      whether the lag and freezes are gone in the folders that had them.
- [ ] Find the cause of the freezes (a build with videos): the page or the native process, and
      whether it needs hover to play. Reported as complete freezes, not only lag.

## Video (2026-12-03, approved by the human)

Spec `docs/proposals/video.md`, tasks `docs/proposals/video-plan.md`. Linux, Windows and macOS.

- [x] T0: blueprint, decisions, AGENTS.md and this file updated.
- [x] Wave 1: T1 media kinds and shared contract (2026-12-03).
- [x] Wave 2: T2 Range in `media://`, T3 header readers, T5 viewer (2026-12-03). T3 checked
      against ffmpeg-made H.264 MP4, HEVC MOV, VP9 WebM, MKV, a rotated clip and `moov` at the end.
      Without a Range header, `media://` answers 206 with the first 4 MiB: Tauri's protocol
      responder cannot stream a body. Chunk size not yet measured in WebKitGTK.
- [ ] Gate: the human plays and seeks H.264 MP4, HEVC MOV and VP9 WebM on Linux. The cause of the
      failure below is fixed by T12; the human's own check is still open (Platform follow-ups).
      **Failed on 2026-12-03, by design of WebKitGTK, not a codec problem.** Logged with
      `GST_DEBUG`: WebKit's media player refuses custom schemes (`isProtocolAllowed: media
      (allowed: no)`). `WEBKIT_GST_ALLOWED_URI_PROTOCOLS=media` passes that check, but then
      `uridecodebin` reports `No URI handler implemented for "media"`: WebKit's media source
      element only loads http(s)/blob. Tauri's asset protocol is also a custom scheme on Linux,
      so the proposal's fallback fails the same way. Also fixed: the CSP had no `media-src`.
      Decided with the human the same day: a private local HTTP server for video (proposal
      §4.3), and Kova's own player controls ported from mnemee. Plan revised (T12, T13).
- [x] T12 local video server and T7 grid tiles + settings (2026-12-03). **Playback verified in the
      native window on Linux** with the human's 442 MB, 40-minute OBS recording (H.264 + AAC,
      `moov` at the end): WebKit fetched the index at the end over Range, logged `PAUSED to
      PLAYING` with sound. Known limitation: WebKitGTK copies a playing video into an unlinked
      `/var/tmp/WebKit-Media-*` file (on disk, deleted afterwards), so opening a large video
      writes that much to disk; not avoidable from the page (`preload="metadata"` is upgraded by
      `play()`).
- [x] T13 player controls ported from mnemee and T8 hover to play (2026-12-03). Full required
      checks pass (typecheck, lint, 280 frontend tests, build, fmt, workspace clippy, all Rust
      tests). In the native window, H.264+AAC MP4 (`moov` at the end), 4K HEVC MOV, VP9 WebM,
      H.264 MKV and a rotated portrait MP4 all reach `PLAYING`. Not yet judged by eye: the player
      bar's look, fullscreen, the hover preview's feel.
- [x] T4 frame crate with the Linux GStreamer backend and T6 video thumbnails (2026-12-03).
      Software decoders only (see `docs/decisions.md`). Thumbnails fill the bucket on their
      shorter side like photos, from the header's displayed size. Release build, bucket 256, one
      at a time, first visit: 1080p H.264 / VP9 / MKV 64–119 ms, the human's OBS recording
      133 ms, 4K HEVC 345 ms; a second visit 0.7–1.2 ms from the disk cache. In the native window
      the gate folder's seven clips got thumbnails at both buckets; the rotated clip is upright.
      Over the 150 ms target: 4K HEVC, because the pipeline then decoded the first frame to
      preroll and then the keyframe it seeks to (changed 2026-12-05, below).
- [x] Fixes from the human's first look (2026-12-03): hover previews froze on their first frame
      (a WebKitGTK race with muted video; see the next entry), the player layer covered the viewer's
      toolbar and previous / next buttons (`isolate` on the player), and a volume restored by the
      sound server was saved as the user's (0.0013 in the human's profile; store v6 resets it).
      Checked in the native window with logging: the preview's clock advances, the toolbar
      buttons are the top element while the chrome shows, the viewer starts at full volume.
- [x] Second look (2026-12-03): previews still hitched or froze. Cause found in WebKitGTK's
      suspension of invisible muted video; Kova now sets
      `WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS=1` on Linux and reveals a preview once its
      frames move (the 300 ms restart workaround is removed). Checked natively: sixteen previews
      in a row, every format, all in real time, no main-thread stalls.
- [x] Previews preload 100 ms after the pointer reaches a tile and play the moment the 400 ms
      rest ends: measured in the native window, 76–133 ms from the end of the rest to a moving
      picture (was 205–505 ms), starting about 0.07 s into the clip.
- [x] The human asked for a 300 ms rest instead of 400 ms. Measured again in T11: the shorter
      preload head start is still enough (4K HEVC moves about 170 ms after the rest).
- [ ] Windows and macOS: check whether WebView2 / WKWebView pause muted previews the same way.
- [x] `.deb` and `.rpm` require the GStreamer base and good plugins and recommend the codec
      packages (2026-12-04). Not yet tried on a fresh Ubuntu or Fedora system.
- [ ] AppImage: no GStreamer plugins are bundled; decide before a release.
- [x] T9 Windows and T10 macOS frame backends written (2026-12-04): **built, not run on Windows
      or macOS.** `cargo check` and `cargo clippy` pass for `x86_64-pc-windows-msvc` and
      `aarch64-apple-darwin` from Linux; nothing has been linked. Testing steps for friends are in
      `docs/video-backend-testing.md`.
- [ ] Windows, unverified: rotation of portrait clips, the Explorer thumbnail cache, the GPU path
      (a software fallback hides its failures), error codes for missing codecs, network shares,
      HDR colour.
- [ ] macOS, unverified: error codes for WebM/MKV, which keyframe is returned, cancel latency,
      HDR colour, Intel Macs (target not checked).
- [ ] Windows N editions without the Media Feature Pack lack `mfplat.dll`; the whole app would
      likely fail to start. Delay-load it or require the pack before a Windows release.
- [x] T11 measurements on Linux (2026-12-04), numbers in `docs/perf.md`. Met: cached thumbnails
      about 1 ms; 500 clips scroll as smoothly as 500 photos. Hover shows motion 60–170 ms after
      the 300 ms rest; the viewer shows a first frame in 150–290 ms. Missed: first-time 4K HEVC
      thumbnail 223 ms (target 150); 1080p H.264 62 ms (target 60).
- [x] The web process grew from 176 MB to 744 MB over 160 hover previews. Cause: a leak in
      GStreamer 1.28.0–1.28.2; worked around (2026-12-04, `docs/decisions.md`). It now levels off
      near 380 MB. Not yet checked: the real display, and an installed `.deb` or AppImage.
- [x] A thumbnail test could hang the whole test run under load: its helper joined the video
      worker without waking it. Fixed (2026-12-04).
- [x] `generates_distinct_images_with_a_progress_callback` could fail: a caller got its result
      before the job stopped counting as pending. Fixed (2026-12-04) by removing it first.
- [x] Making video thumbnails left the native process at about 1 GB after 150 clips. Fixed
      (2026-12-04): decoders thread inside a frame and freed memory goes back to the system. It
      now settles near 110 MB; numbers in `docs/perf.md`. Not yet checked: the real display.
- [x] First-time video thumbnails on Linux no longer decode the first frame before the one they
      seek to (2026-12-05). Release build in the app, headless, bucket 256, on mains power:
      4K HEVC 169 → 126 ms (target 150), 1080p H.264 60 → 44 ms (target 60): both met. On battery
      both are still missed (235 and 95 ms; `docs/perf.md`). Not yet checked: the real display, the
      human's own videos.
- [x] That change could crash Kova: cancelling the thumbnail of a clip that ends right after its
      keyframe segfaulted in GStreamer's libav plugin. Found and fixed the same day (2026-12-05);
      such clips are decoded twice.
- [x] Draining the decoder after the keyframe, to gain about 10 ms at 4K: tried and rejected, it
      crashed the same way (2026-12-05).
- [x] A clip whose picture starts after its sound by more than the thumbnail's seek target (10% of
      the duration, at most 3 s) got no thumbnail on Linux, and a late HEVC MKV could get a mostly
      grey one. Fixed (2026-12-05): the thumbnail is made from the picture the demuxer gives first.
      Checked on generated MP4, MOV, MKV and WebM clips with H.264, HEVC, VP8, VP9 and AV1: 8-70 ms
      where a failure took about 500 ms (about 150 ms after ten minutes of sound alone), and cancel
      stress on a debugger found no crash. Not yet checked: the real display, the human's own
      videos.
- [ ] An MP4 or MOV whose picture covers less than 20% of the file's length gets no thumbnail:
      GStreamer takes such a track for a preview picture and skips it (seen on generated clips,
      2026-12-05; playback not checked).
- [ ] Intra-refresh H.264 clips get a mostly grey thumbnail, before and after the change above.
- [x] Thumbnail memory cache lowered from 150 MB to 48 MB with approval (2026-12-04): 50–70 MB
      less for the whole app after browsing 5,000 photos.
- [x] The interface could freeze for good while stepping through large photos (a deadlock in Mesa
      under WebKit's GPU painting threads). Fixed (2026-12-04) by using none. Not yet checked: the
      real display, other graphics hardware.
- [ ] The web process is now the largest cost: about 170 MB idle, 290 MB after browsing, about
      1 GB at the peak of stepping through 24 MP photos, 300 MB after closing the viewer.
      WebKit's "document viewer" cache model is rejected.
- [x] Viewer preload distance stays at two each way, decided by the human (2026-12-04). Known
      cost: stepping unhurried through 24 MP photos takes about 310 ms, as with no preload, against
      135-165 ms with one neighbour (`docs/perf.md`). Why two helps so little is not confirmed.
- [ ] Not measured on the real display (the screen was locked): hover, viewer, scrolling, memory.
- [x] Two Linux backend bugs found while writing T9, reproduced and fixed (2026-12-04): a 1 px
      black edge on some scaled thumbnails, and a panic for an absurd seek target. Thumbnails
      already in the cache keep the line until their file changes or the cache is cleared.

Checks by hand, on each OS (Linux: not yet confirmed by the human; Windows and macOS: not run):

- A folder of photos and clips: badges, thumbnails, Masonry shapes, portrait clips tall.
- Rest the pointer on a clip: it plays muted; move away, it stops; scroll past clips, nothing
  starts; click a playing clip, the viewer continues from that moment with sound.
- Viewer: play, pause, seek with the scrubber and Shift+arrows, M, step to a photo and back.
- An HEVC clip on a system without the codec: the fallback and Open in default app.
- Delete a clip, undo. R on a mixed selection. Settings: Show videos, Play videos on hover.
- All photos with videos, sorted by Date taken.
- Seen while testing: launched from a terminal into the All photos view, the tree listing did
  not reach "ready" in the test window. Not reproduced in Folders view; check in the human's
  normal session.
- [ ] Wave 5: T11 is measured on Linux; the per-OS checks remain (Platform follow-ups above).

## Folder cards with previews (2026-12-06, requested by the human)

Blueprint P1 "folder cover mosaics", drawn as a folder at the human's request: back panel with a
tab filling the whole tile, up to three photos as tilted prints inside, and a frosted glass front over the lower half
with the name and counts (rules in `docs/interaction.md`). `summarize_folder` (gallery-core) keeps
the first three names in natural order while it counts, then stats only those, so previews cost no
extra directory read. The `folder_summary` DTO carries them as `previews`; `FolderTile` loads
them through `thumb://` at the small bucket. Mounted cards' preview files are added to the
`set_visible` set so the queue neither starves nor cancels them. Trash already invalidates folder
summaries; other changes inside a subfolder show after the summary's 30 s stale time, as the
counts already did. The design was prototyped in a plain browser page before the port.

- [x] Rust tests: natural order and limit, videos only without photos, no subfolders, hidden or
      unsupported files, no symlinks. Frontend: preview card and empty card in `App.test.tsx`,
      preview paths in `src/hooks/use-folder-summary.test.tsx`.
- [ ] Not yet checked in the native window: the look in light and dark at small and large tile
      sizes, a folder of clips only, and scroll smoothness with many folder cards on screen (each
      glass front is a `backdrop-filter` blur; if WebKitGTK struggles, a more opaque front
      without blur is the fallback).
- [ ] Photo tiles' name pill and video badges are frosted glass too (2026-12-06). Check scrolling
      a folder of many videos natively: every video tile now has an always-on backdrop blur. The
      fallback is a more opaque pill without blur.

## Breadcrumb (2026-12-06, requested by the human)

- [x] The viewer's file name moved into the title bar's breadcrumb as its last segment; the
      viewer toolbar no longer shows it. Long segments are cut with an ellipsis and a long path
      folds its middle into a `…` menu (`src/app/Breadcrumb.tsx`, `src/lib/breadcrumb-fit.ts`,
      tests in `breadcrumb-fit.test.ts` and `App.test.tsx`).
- [x] The title bar's pin button is hidden until the human picks a new place for it. The store's
      `togglePinned` and the sidebar's Pinned section are unchanged; to bring the button back,
      render it from `Breadcrumb`'s neighbour in `TitleBar`.
- [ ] Not yet checked in the native window: the real text widths against the estimate (the
      layout was checked against Geist in a browser and never overflowed except where the last
      segment alone is wider than the bar), and the `…` menu's look and keyboard use.
- [ ] While the viewer is open there is no `h1` (the dialog has its own label and the grid under
      it is inert); check a screen reader announces the file name from the breadcrumb.

## Viewer chrome (2026-12-06, requested by the human)

- [x] The viewer's top bar and fade are gone. The title bar becomes contextual while a photo is
      open: no view switch or sort, but Rotate left/right, Edit and Info (the viewer portals them
      into a slot the title bar provides, `viewerToolsRef`). The `n / total` counter is disabled
      (kept commented out in `Viewer.tsx` for the human to bring back if wanted). Zoom out / level
      / in sit on one glass island at the top right, Back to grid is a glass arrow at the top left
      again, and the arrows are glass too (`FLOATING_GLASS` in `src/lib/glass.ts`, shared with the
      name pills). The info panel is a floating glass card, and the island and Next arrow move out
      of its way (the Next arrow used to hide behind the panel). The Trash button and the fit
      button are removed; Delete and `0` still work.
- [x] The viewer dialog no longer says `aria-modal`: its tools now live in the title bar, outside
      its DOM, and the grid under it is `inert` anyway.
- [ ] Not yet checked in the native window: how the glass pills look over real photos (light and
      dark, very bright and very dark pictures), the island's move when the info panel opens, and
      that the title-bar tools are reachable by keyboard (Tab) and by a screen reader.
- [x] The video player is glass too: the bar floats inset from the edges instead of a gradient
      strip, and the centre play button and seek feedback use `FLOATING_GLASS`; the scrubber's
      time bubble uses the menu glass. Not yet checked natively: the bar over bright and dark
      video frames, and the scrubber's time bubble above it.
- [x] Errors in the viewer are red-tinted glass instead of a gradient strip or a plain block
      (`ERROR_GLASS` in `src/lib/glass.ts`): the video "can't be played here" card (floating at
      the bottom, in the player bar's place) and the image "can't be displayed" / "no longer
      available" card. The tint is the 14% in `ERROR_GLASS` if it should be quieter or louder.
- [x] Edit mode restyled as glass (2026-12-06), then regrouped (2026-12-07): history (undo, redo,
      Reset) top left, the output size on its own island top centre, Cancel and a two-half Save
      pill top right, aspect presets and transforms (rotate, flip) as two surfaces at the bottom. The name card
      and hint are gone (the breadcrumb has the name). The Save menu entries say what each does to
      the files. `SegmentedControl` gained an opt-in `shape="pill"` (round options, tint thumb,
      bare track); the title bar's view switch is unchanged. The viewer's title bar lost its
      rotate buttons (R / Shift+R still work). Not yet checked natively: the look over a real
      crop, and the bottom surfaces stacking on a narrow window.
- [x] Edit mode did not open in `tauri:dev` (reported by the human, 2026-12-07). Not slowness:
      the development build runs under StrictMode, which mounts, unmounts and remounts each
      component once, and edit mode's cleanup cancelled its own session in that rehearsal. The
      cleanup now waits a microtask and cancels only if nothing mounted back; a real exit (Esc,
      Cancel, closing the viewer) still drops the session. Release builds were never affected.
      Covered by "opens and stays open when effects run twice (the development build)".
- [x] The crop dimming is one layer with the crop cut out (an even-odd `clip-path` polygon), not
      four rectangles: where those met at fractional pixels a faint lighter line ran across the
      whole photo along the crop's top and bottom (reported by the human; reproduced and measured
      in a browser, one row 6 levels lighter, gone with the single layer).
- [x] Toasts are floating glass (2026-12-07): a pill in `FLOATING_GLASS` (errors in
      `ERROR_GLASS`), round Undo and dismiss buttons, and Motion enter/exit: up from its own height
      with a fade, 350ms in and 150ms out, replacing toasts overlapping. Not yet checked natively:
      the motion's feel (watch it at 2-5x slow if in doubt), and blur over a busy grid.
- [x] The accent is the website's violet (2026-12-07; decision in `docs/decisions.md`):
      `--kova-accent #7437f5` plus `--kova-accent-text` (`#6427df` light, `#a07cff` dark) for the
      three places the accent is words; the dark theme's accent is a lighter `#9061ff` (the dark
      sidebar made `#7437f5` only 3.1:1). The blueprint still says `#0A84FF`. Not yet checked
      natively: the violet on real photos (selection ring, check, folder outline). Open: the
      website's app preview (`kova-website`, `hero-app-preview.css`) still shows the blue.
- Direction (human, 2026-12-06): move away from fade gradients in general. The title bar is now
  one flat colour. Left on purpose: the folder card's glass front (glass that is clearer at the
  top). Say if it should go too.

## Local photo search (2026-12-07, approved by the human)

Approved 2026-12-07 (`docs/proposals/local-retrieval/`), task by task. T0 recorded the approval in
the blueprint and `AGENTS.md`. T1 chose the model direction
([`t1-results.md`](proposals/local-retrieval/t1-results.md)); T6 is done and **waiting at its
gate** for review in the native window.

- Spike: `spikes/embedding-t1/`, outside the Cargo workspace (adds `ort`, `tokenizers`,
  `fast_image_resize`; not part of the app build or its checks).
- EmbeddingGemma 2 is ported exactly (cosine 1.000000 against transformers.js) but takes ~3–11 s
  per image on this laptop's CPU. SigLIP 2 base takes ~0.1 s with somewhat weaker screenshot search.
- Model files live in `~/.cache/kova-t1*`, outside the repository.
- [x] Human picked a direction (2026-12-07): interchangeable models from a short tested list;
      SigLIP 2 base first, EmbeddingGemma 2 later (PRD §2.2).
- [x] T2 index feasibility (2026-12-07): [`t2-results.md`](proposals/local-retrieval/t2-results.md).
      One SQLite catalog, vectors as 16-bit floats (~2.3 KB per photo), exact in-memory search
      (~6 ms at 50k photos, ~27 ms at 200k), BLAKE3 hashes. Spike: `spikes/index-t2/`.
- [x] Human approved T2 (2026-12-07), including the `blake3` dependency.
- [x] T3 catalog, searchable folders and reconciliation (2026-12-07):
      [`t3-results.md`](proposals/local-retrieval/t3-results.md). `gallery-core/src/retrieval/`,
      41 tests: moves keep vectors (also between folders), nothing removed on partial or
      unavailable walks, symlink and folder-swap reads refused, content ids never reused.
      Not wired into Tauri or the UI.
- [x] Human approved T3 (2026-12-07).
- [x] T4 model installation, runtime and background worker (2026-12-07):
      [`t4-results.md`](proposals/local-retrieval/t4-results.md). New crate `crates/search-model`
      (`ort`, `tokenizers`, `fast_image_resize`, `ureq`; approved). The app starts the worker at
      launch; it stays inert until a model is installed and a folder chosen (`search-dev` until
      there is UI). Real pass: ~0.2 s per photo, 40–84 MB after idle unload, +32 MB binary.
- [x] Human approved T4 (2026-12-07). Still open from it: browsing while a pass runs, checked in
      the native window.
- [x] T5 search API and action integration (2026-12-07):
      [`t5-results.md`](proposals/local-retrieval/t5-results.md). Commands, DTOs, the
      `search-status` event and TypeScript wrappers, with no UI yet. Exact scoped ranking, with
      results checked against the disk. The newest search wins, and queries are answered while a
      pass runs or is paused. Trash, undo, save and rotate update search at once. Real model:
      warm queries take ~16 ms; Hit@5 is 0.93, the same as T1.
- [x] Human approved T5 (2026-12-07).
- [x] T6 search, setup and settings UI (2026-12-07):
      [`t6-results.md`](proposals/local-retrieval/t6-results.md). Placement, entry, Escape order
      and the setup dialog were decided by the human first; the behaviour is in
      `docs/interaction.md` (Photo search). The view is temporary over the folder (Ctrl+F, the
      title-bar button, Find photos…). Settings → Photo search manages the model and folders. 19
      new frontend tests; no Rust changes.
- [ ] Human reviews T6 in the native Linux window before T7 (checklist below).

### Model switching and EmbeddingGemma 2 (approved 2026-12-10, built 2026-12-12)

Plan: [`model-switching-plan.md`](proposals/local-retrieval/model-switching-plan.md).

- [x] S1 EmbeddingGemma 2 runtime (`crates/search-model/src/gemma.rs`, 140 image tokens, 768
      dims). Opt-in parity test against the T1 spike (`KOVA_GEMMA_SRC`, `KOVA_GEMMA_REF`):
      queries cosine 1.000000, images ≥ 0.9993 (JPEG decoder difference; PNGs exact), ~3 s per
      image, 401 MB resident while loaded. Real HTTPS download verified (517 MB, 298 s); a real
      pass on the 69-image Pictures folder took 241 s, 851 MB peak, 96 MB after idle unload.
- [x] S2 switching in the search service: the choice file `<config>/kova/search-model` (also the
      journal of models to delete), one pass that indexes the model in use and then the incoming
      one, commit when the incoming stage finished, cancel, start-up cleanup, model-pinned search.
      11 Rust tests in `retrieval/switch_tests.rs`. Fixed on the way: two connections opening a
      new catalog at once could fail with "database is locked".
- [x] S3 commands (`search_use_model`, `search_cancel_switch`; install and remove take an id), the
      `search-model-changed` event, Settings rows, setup choice, toast, tooltip. 7 Vitest tests in
      `src/test/integration/search-switch.test.tsx`.
- [ ] **S4 gate:** the human switches SigLIP 2 Base → EmbeddingGemma 2 on a small folder in the
      native Linux window, searches while it indexes, and switches back. Record memory and timing.
- [x] EmbeddingGemma 2's close-match floor: 0.665, measured on the 69-image Pictures folder
      (`docs/decisions.md`, 2026-12-12). Short queries about people ("a selfie") find nothing with
      it there, while SigLIP 2 finds them: for the human to judge at S4. Re-check on a larger
      library.
- [ ] Unmeasured: memory with both models loaded during a switch (at most two are loaded; the
      unused one unloads after the idle time).

### T7, Linux folder opening

Technical plan §9 and PRD §7. A way to choose **Open with Kova** on a folder in the file manager,
without Kova becoming the default folder handler.

- [x] Desktop registration (2026-12-14): `scripts/install-local.sh` lists `inode/directory`
      beside the image types, so Kova is offered in "Open with" for folders. Nothing sets a
      default; `docs/interaction.md` was updated ("Open with").
- [x] Folder and `file://` URI arguments were already resolved in `gallery-core/src/launch.rs`
      (`kova some/folder` and a second launch forwarded to the running window). A new Rust test
      covers non-ASCII names from both a path and a URI.
- [ ] Native Linux: cold and already-running opening with spaces and non-ASCII names, and
      install/uninstall with the launcher. See `docs/review-queue.md`.
- Opening a folder this way never downloads the model or makes the folder searchable.

After it: T8 (integration and release evidence: required checks, native safety, performance and
quality report). T9 (indexing while Kova is closed) is optional and not in this release.

### To check by hand (never yet seen in the native window)

- [ ] Command palette (2026-12-08): the glass over the grid and a photo in WebKitGTK, light and
      dark; Ctrl+P not opening a print dialog; real thumbnails in results; focus after commands
      that open a dialog, edit mode or the search field.

- [ ] Setup dialog, then the first real HTTPS download of the model (~400 MB): progress, cancel,
      resume, and the "ready" toast. Only a local-file install has run so far.
- [ ] Searching while the first pass runs, and whether browsing, scrolling and the viewer stay
      smooth during it (open since T4).
- [ ] Inline folder search (reworked 2026-12-08): the field's look over the grid at narrow widths
      and in dark mode; focus (Ctrl+F, the toggle button keeping focus, closing on blur, Arrow
      Down into the grid) and the Escape order in WebKitGTK; the folder's scroll and selection
      coming back after clearing results.
- [ ] Trash, rotate, edit and Ctrl+Z from search results on real files (use a copy of a folder).
- [ ] Packaged offline smoke test: installed `.deb`/AppImage, model installed from the setup
      dialog, then network off; a pass completes and search answers.
- [ ] Review the 30 labelled queries behind the quality figures (T1; not reviewed by the human).

### Fixed after T6 (2026-12-07)

- [x] Pausing now ends the running pass at the next photo and unloads the model. A search while
      paused loads it again until it is idle.
- [x] The global Pause is remembered across restarts (an empty `search-paused` file next to the
      folder list). Confirming the setup dialog ends an earlier pause.
- [x] `search_add_folder` returns `coveredBy`, as the TypeScript type says.

### Unmeasured at large library sizes

- [ ] While a pass runs, each search rebuilds the in-memory index, and coverage counts are read
      again every 2 s.
- [ ] Queries wait while the worker lists a folder (up to 120 s, then an error).

### Not built yet

- [ ] Indexing time estimate in setup (PRD §4).
- [ ] Settings: verify contents thoroughly, rebuild index, clear search index, disable search and
      remove its data, storage used, **Locate folder…** (PRD §4, §8).
- [ ] Undoing a Trash re-prepares the photo: its stored vector is dropped when it is trashed.
- [ ] Porting gaps (search): Windows file IDs for move detection, WTF-8 path keys, a real-path
      check without `/proc`, no-follow opens outside Linux glibc, background priority, free-space
      check and memory trim outside Linux glibc, ONNX Runtime binaries for Windows/macOS.

## Folder previews from subfolders (2026-12-07, requested by the human)

- [x] A folder with no media of its own previews the first photos below it, in All photos'
      default order (depth first, natural names, each folder before its subfolders), within 256
      folders and with All photos' skips (`summarize_folder` → `nested_previews` in
      `gallery-core/src/scan.rs`; tests there). Its own photos, then its own videos, still win.
- [x] Staleness, checked: every in-app change already refreshes all folder summaries
      (`refreshListings`), ancestors included. Not covered were changes made outside Kova inside
      subfolders (the open folder's watcher is not recursive): a card now refetches its summary
      once when a preview's file is missing (`FolderTile.test.tsx`), and summaries refetch on
      window focus.
- [ ] Not yet checked natively: a big tree with no photos near the top (the 256-folder bound),
      and the cost of focus refetches with many cards on screen.

## UI polish (human review, 2026-12-02)

- [x] Grid outer padding 16px → 10px, equal to the sidebar's inner gutter on all four sides
      (`GRID_PADDING`); the scroll area's separate 24px bottom padding is now the same 10px.
      The right 10px is the scrollbar's reserved gutter (`scrollbar-gutter: stable`), so the
      visual inset matches the left even when no scrollbar is needed; the grid's own right
      padding is `GRID_RIGHT_PADDING` (0). `docs/interaction.md` updated. Layout tests updated.
- [x] Sidebar top inset 8px → 10px, dead equal with the grid's top padding.
- [x] New `SegmentedControl` (`src/components/shared/segmented-control.tsx`): one sliding thumb
      drawn as a clipped active-coloured copy of the control, so text colour flips at the moving
      edge. No hover fill on options. Used by the Folders | All photos toggle and the aspect
      presets. CSS `clip-path` transition (160ms, strong ease-in-out), no animation library. The
      hairline ring sits on the control, not the thumb.
- [x] One motion vocabulary across the app: `--ease-out`, `--ease-in-out`, `--ease-drawer` in
      `src/styles/theme.css` (overriding Tailwind's weak defaults) plus their JS mirrors in
      `src/lib/motion.ts`. Hovers use plain `ease`; menus, tooltips, toasts, overlays, the
      segmented thumb and the sidebar were all retuned to those curves and 100/150/200ms.
      `transition-all` removed from the button primitive.
- [x] Settings modal (`src/app/SettingsDialog.tsx`) opened from **Settings…** in the main menu
      or **Ctrl+,**, layered above grid, viewer and edit mode. Home is now the first Place. The
      title-bar appearance button was removed; appearance (System/Light/Dark) lives in Settings
      as a full-width segmented control. Viewer and edit-mode key handlers ignore keys while the
      modal is open, so Escape only closes Settings.
- [x] Places: Home leads the list; Screenshots uses the capture-frame (corner bracket) glyph
      instead of a monitor or camera.
- [x] Modal backdrop reworked: the frosted `background/40` veil was replaced by a dim scrim
      (`black/20` light, `black/50` dark) plus a 12px blur. The white bloom around the dialog was
      reproduced in a real WebKitGTK window and traced to `backdrop-filter` sampling the dialog
      (a later sibling) into the backdrop; nesting the dialog inside the filtered overlay removes
      it. The dialog surface now uses `background` (the app canvas) instead of `popover`.
- [x] Grid tiles share one hover ring: photos and folders both go `ring-black/5 → /20` (white in
      dark mode), faded over 150ms. The photo ring moved to `::after` because an inset ring on the
      button paints under the `<img>` — the hover and selected rings were both invisible before.
- Not yet judged in the native window; the human is reviewing spacing, the thumb and the motion.

## Speed and "Open with" (2026-12-02, requested by the human)

- [x] Scaled JPEG decoding for thumbnails and huge-image renditions (`gallery_core::fastdecode`)
- [x] Aspect-preserving thumbnails (cache v2) and an instant thumbnail placeholder in the viewer
- [x] Neighbours preloaded *and decoded*
- [x] "Open with": launch arguments, `file://` URIs, single instance, launcher `%F` + image MIME types
- Numbers in `docs/perf.md` (cold thumbnails ~9× faster; 100 MP open 9.2 s → 1.9 s)
- Installed 2026-12-02 after fixing a build memory blow-up (Tailwind was scanning `target/`).
- Not verified in the native window: the placeholder swap, and "Open with" from GNOME Files.

## M3 status (2026-12-02)

- [x] Edit operation algebra (D4 matrices) in Rust and TypeScript, with parity tests
- [x] Crop geometry: normalized rect, clamping, zero-pixel rejection, defined rounding, tested
- [x] Preview transforms (CSS from the same `quarterTurns`/`mirrored`/`crop`)
- [x] Undo/redo within an edit session, Reset
- [x] Save as copy (`-edited`, `-2`, … never overwrites)
- [x] Safe replace (temp, fsync, validate, Trash original, link into place, restore on failure)
- [x] Metadata: EXIF (Orientation → 1, dims updated), ICC, XMP (JPEG)
- [x] Quick rotate: R / Shift+R, multi-select, progress, Undo, per-file outcomes
- [x] Failure-injection tests at every stage; original intact; no leftover temp files
- [x] Process-kill test: original recoverable after a crash mid-save
- [x] Restore tokens issued and validated by Rust (`RecoveryLedger`)
- [ ] JPEG lossless transform: **not feasible here** (needs libjpeg-turbo + cmake/nasm); JPEG
      rotate/flip re-encodes at q95. See `docs/decisions.md`.
- [ ] Lossy WebP at quality 90 (written lossless instead), XMP for non-JPEG, EXIF thumbnail removal

### Not yet verified in the real app

- The whole editing UI (crop dragging with a real pointer, handle feel, preview/saved agreement)
  has only been exercised in jsdom; the crop math is unit-tested but the interaction is not.
- Saves against real photos from a camera, including CMYK and very large files, and the
  Trash/replace/undo round trip against the real home Trash (tests use `/tmp`'s own mount).
- Behaviour on filesystems without hard links (the code falls back to check-then-rename).

Checks run 2026-12-02: typecheck, lint, 127 Vitest tests, `cargo fmt --check`, clippy `-D warnings`,
95 Rust tests (67 unit, 26 editing, 2 crash), plus the ignored 100 MP test run separately.

## M2 status (2026-12-02, completed earlier)

- [x] `media://` protocol (`gallery-core::media`, `src-tauri/src/protocols.rs`, CSP `media:`)
- [x] Open / close; grid state preserved; viewing never changes the selection
- [x] Fit, zoom 10%–800%, pointer-anchored zoom, drag pan
- [x] Previous/next with no wraparound; two neighbours preloaded each way
- [x] Info panel (I): file facts plus camera, lens, focal length, aperture, shutter, ISO
      (`gallery_core::read_details`, read on demand; absent fields are not shown)
- [x] **Trash and undo**: Delete in the viewer (advances to the next photo, else the previous,
      else closes) and in the grid (selected photos only; folders are never trashed). Undo
      toast for 6 s; Ctrl+Z keeps working afterwards (up to 20 actions). Restore never
      overwrites a file that has appeared at the original path.
- [x] **TIFF and images over 8,000 px**: served as an upright, downscaled rendition
      (`MediaService`, at most one decode at a time, 3 cached). Ordinary images are still
      served byte-for-byte.
- [x] **100 MP test** (`hundred_megapixel_image_opens_as_a_bounded_upright_rendition`, `#[ignore]`,
      run in release; numbers below)
- [x] Missing/deleted file while open → recoverable state (core and UI tests)
- [ ] Shared-element transition (a plain fade is used, as the blueprint allows)

### Not yet verified

- Native trash/undo against the real home Trash was not exercised in the app; the core tests use
  `/tmp` fixtures (their own mount, so they never touch the home Trash).
- A real 100 MP *file* opened through the installed app, and TIFF display in WebKit.

### 100 MP measurement

See `docs/perf.md` ("Viewer: 100 MP").

## UI changes after M2 slice (2026-12-02)

- Selection mode (see `docs/interaction.md`): plain click opens without checking; Ctrl+click checks; once anything is checked, plain clicks toggle and unchecked tiles show empty checks; Esc clears; viewing never selects.
- (superseded wording) Plain click opens photos and folders; Ctrl/Shift+click selects. The repeat click of a
  double-click is ignored (`event.detail > 1`).
- **Frameless window with Kova's own title bar** (`src/app/TitleBar.tsx`, same approach as
  Glade): `decorations: false`, drag by the bar, double-click maximizes, minimize/maximize/close
  buttons, edge resize via `window-resize-handles.tsx`. Capabilities added in
  `src-tauri/capabilities/default.json`. Window controls only render inside Tauri.
- One bar, left to right: main menu (open folder, refresh, grid zoom, sidebar), sidebar toggle,
  back/forward, plain breadcrumb (folder name is the `h1`, no hover background), a separate pin
  button, then activity, sort, theme, window controls. "Up one folder" is gone (breadcrumbs).
- The status bar is gone. `Activity` shows only transient state in the title bar: selection
  count, background work (spinner + tooltip), and a live-update failure.
- Folder cards show "N photos · M folders" (or "Empty") via the lazy `folder_summary` command
  (`gallery_core::summarize_folder`, shallow, same rules as scanning). No photo count in the
  folder view itself.
- Glass surfaces: `src/lib/glass.ts` is shared by tooltips (no arrow, `Tip` helper replaces
  native `title`) and dropdown menus.
- Grid zoom: Ctrl+scroll / pinch, Ctrl `+`/`-`, Ctrl `0`, main menu.
- **Bug fixed:** resizing the window (or changing zoom) left tiles overlapping or gapped,
  because TanStack Virtual caches row offsets and `measure()` was never called when the tile
  size changed with the column count unchanged. Fixed with a layout effect; regression test in
  `src/features/grid/GalleryView.test.tsx` (verified to fail without the fix).
- Not visually checked in the native window.

## M1 status

M1 (blueprint §21: workspace, scanning, metadata, thumbnails, Tauri integration, virtualized grid,
watcher, stress script) is complete and approved. The old per-task checklist was never ticked
while the work was done, so it has been removed rather than ticked after the fact.

- [ ] `docs/perf.md` has no record of the M1.8 cold and warm 5,000-image timings or of X11 notes.
      It does have later 5,000-photo memory and scrolling measurements.

## Architecture decisions made in M1

Record new decisions in `docs/decisions.md`. Current M1-relevant decisions:

- `thumb://localhost/{bucket}/{urlsafe-base64-path}?v={mtime}-{size}`; no image bytes in IPC.
- Paths crossing the Tauri boundary are UTF-8 strings, canonicalized and re-validated in Rust.
- Thumbnail buckets: 256 and 512, selected from tile CSS size × device pixel ratio.
- Own thumbnail cache under `~/.cache/kova/thumbs`, with a validated freedesktop `large` cache
  lookup as a secondary source.
- Listing is non-recursive; name sort never waits for EXIF.
- Metadata is loaded separately from listing (`list_folder` → `load_metadata`).
- Frontend state: TanStack Query owns server/backend data; Zustand owns interaction/persisted UI.

## Environment and commands

```bash
bun install
bun run typecheck
bun run lint
bun run test
bun run build
cargo fmt --check --manifest-path Cargo.toml
cargo clippy --manifest-path Cargo.toml --all-targets --workspace -- -D warnings
cargo test --manifest-path Cargo.toml --workspace
bun run tauri:dev
bun run tauri:build
```

- `bun run check` chains the required checks.
- Use Bun only for JS/TS.
- Never point destructive tests at a real photo directory; use generated temporary fixtures.
  `bun run stress <empty-dir> [count] [--videos <n>]` makes a large one.
- The workspace is a git repository on `main` with no remote, so the GitHub Actions workflow
  (`.github/workflows/ci.yml`, Ubuntu only) has nowhere to run yet.
- If port 1420 is occupied, identify the owning project before doing anything; use a temporary
  Tauri config override on another port rather than killing it.
- Wayland session available: `WAYLAND_DISPLAY=wayland-0`, `DISPLAY=:0`.

## Known constraints / gotchas

- Kova uses a new application identifier and settings key; previous preferences are not migrated.
  The cache uses `~/.cache/kova`; the old cache is left alone.
- Tauri capabilities must stay minimal; only add dialog permissions actually used.
- Do not put scanning, metadata, thumbnail, watcher, or cache logic in `src-tauri`.
- Avoid adding empty milestone directories.
- `.agents`, `.claude`, `.aider-desk`, `skills-lock.json` are agent-tooling artifacts, not app code.

## Current state / next action

**Current state:** no approved feature task is waiting to be built. First-time video thumbnails
meet their targets on mains power in the headless app, not on battery (`docs/perf.md`).

**Next action:** the human checks the app on Linux (Platform follow-ups, the Video hand checks,
the end of `docs/proposals/all-photos-plan.md`, and "Not yet verified in the real app" under M3).
What that finds feeds the M4 polish list, which needs approval before work starts.

Open before a release: Windows and
macOS runs and CI runners, and All photos release-build measurements (its T11). Only for a release with
videos: AppImage GStreamer plugins and `mfplat.dll` on Windows N editions.

Local photo retrieval (`docs/proposals/local-retrieval/`) is a draft, not approved.

## Validation log

| Date | Command | Result |
| --- | --- | --- |
| 2026-12-01 | M0 full check suite | Pass (9 frontend tests, native dev + bundle) |
| 2026-12-02 | M3: typecheck, lint, Vitest, fmt, clippy, Rust tests | Pass (127 frontend, 95 Rust, plus the ignored 100 MP test) |
| 2026-12-02 | All photos: full required checks | Pass (tree also held uncommitted UI polish) |
| 2026-12-03 | Video T13 and T8: full required checks | Pass (280 frontend tests, all Rust tests) |
| 2026-12-05 | Video thumbnail seek and crash fix, merged with main: full required checks | Pass (283 frontend, 295 Rust, 3 ignored) |
| 2026-12-05 | Thumbnails for late-starting pictures: full required checks | Pass (283 frontend, 296 Rust, 3 ignored) |
