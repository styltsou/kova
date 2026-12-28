# Review queue

Everything still waiting on a human look, a measurement or a decision. The context for each
item is in `docs/progress.md` (and the proposal it links); this file is the complete checklist so
nothing gets lost. Check items off here as they are done.

Last updated: 2026-12-28.

## Local search (AI Search)

- [ ] T6 review in the native Linux window: the search view, setup dialog, empty and partial
      states, placement, entry, Escape order.
- [ ] **S4 gate:** switch SigLIP 2 Base → EmbeddingGemma 2 on a small folder, search while it
      indexes, switch back. Record memory and timing.
- [ ] Memory with both models loaded during a switch (unmeasured; at most two are loaded).
- [ ] Browsing, scrolling and the viewer while a pass runs (open since T4).
- [ ] Settings → Search model row: download, cancel, remove.
- [ ] Settings in the native window: sizes, alignment with the close button, dropdowns opening
      above the dialog, folder bars moving during a real pass.
- [ ] Setup dialog, then the first real HTTPS download of the model (~400 MB): progress,
      cancel, resume, the "ready" toast. Only a local-file install has run so far.
- [ ] Inline folder search: field look over the grid at narrow widths and dark mode; focus
      (Ctrl+F, toggle keeping focus, closing on blur, Arrow Down into the grid); Escape order;
      the folder's scroll and selection coming back after clearing results.
- [ ] Trash, rotate, edit and Ctrl+Z from search results on real files (use a copy).
- [ ] Packaged offline smoke test: installed `.deb`/AppImage, model from setup, network off,
      a pass completes and search answers.
- [ ] Review the 30 labelled queries behind the T1 quality figures.
- [ ] Name search: empty state in folder search and the palette; the search row's alignment
      with the title bar; speed on a large library; grouping by eye.
- [ ] A clean standard workspace run: a search test once hit `search catalog: database is
      locked` in two full runs. Re-check.

At large library sizes (unmeasured):

- [ ] Each search rebuilds the in-memory index while a pass runs; coverage counts are read
      every 2 s.
- [ ] Queries wait while the worker lists a folder (up to 120 s, then an error).

Not built yet (decide whether to do them):

- [ ] Indexing time estimate in setup.
- [ ] Settings: verify contents thoroughly, rebuild index, clear search index, disable search
      and remove its data, storage used, Locate folder….
- [ ] Undoing a Trash re-prepares the photo (its vector is dropped when trashed).
- [ ] Video search, by name and by meaning: decide on `docs/proposals/video-search/video-search.md`
      (D1–D5). Its V2 covers videos by name, which the catalog skips today.
- [ ] Folders that have no photos of their own anywhere below are not found by name.
- [ ] Rename the remaining "photo search" in the UI (setup title, palette entry, search label)
      to AI Search, if wanted; only Settings says AI Search so far.
- [ ] Search porting gaps: Windows file IDs, WTF-8 path keys, a real-path check without
      `/proc`, no-follow opens, background priority, free-space check and memory trim outside
      Linux glibc, ONNX Runtime binaries for Windows/macOS.

## Open with Kova (T7)

- [ ] Cold open and already-running open of a folder with spaces and non-ASCII names.
- [ ] Install and uninstall the launcher (`bun run install:local`, `bun run uninstall:local`).

## Viewer and video

The video items need a build with videos (`bun run install:local -- --video`).

- [ ] The default build has no videos: open the folders that lagged or froze and see whether they
      still do.
- [ ] Compact dock over bright/dark video and in fullscreen.
- [ ] In the installed app: video thumbnails, playback, seeking, the player bar and hover to
      play in a normal session.
- [ ] Scrubber drag pauses and resumes without black frames; the spinner no longer stays over a
      playing video; describe the hover flicker (not reproduced on the hidden display).
- [ ] On a machine without hardware decoding (NVIDIA without `nvidia-vaapi-driver`, Intel
      without `intel-media-va-driver`): seeking and hover loops, and memory not growing per
      hover.
- [ ] Scrolling a folder of photos and videos, window resizing (no grey strip) and dragging the
      scrubber in the installed app; frame rates on the real display are not measured.

## Grid, folders, drag and drop

- [ ] Empty and error states in the native window (2026-12-21): a folder deleted while open (the
      parent-folder action), a folder made unreadable (`chmod 000`, then restore it), a corrupt
      photo in the viewer (Open in default app), the empty-folder line, light and dark.
- [ ] Drag a photo onto folder cards and sidebar rows: ghost, opening front, instant card
      update, Undo.
- [ ] Folder actions: context menu and context key, dialog focus, short window, large names;
      create and drag into a folder, rename, one-level flatten, whole-folder Trash, and every
      undo path, on generated fixture folders.
- [ ] A big tree with no photos near the top (the 256-folder bound), and the cost of focus
      refetches with many cards on screen.
- [ ] All photos look and feel, large trees and speed; T11 release-build measurements were not
      run.

## Sidebar, menus, focus and hover

- [ ] Sidebar hover tint and corner shape on light and dark themes.
- [ ] Folder search opening and closing at the top and while scrolled; the clear gutter.
- [ ] Hover cleanup: rapidly leave each window edge after hovering the sidebar toggle, a photo,
      a video, a tooltip and player controls; switch apps, minimize, return. Captions and checks
      stay; previews restart on fresh movement.
- [ ] Full-height sidebar feel-check: populated folder (grid and masonry), long breadcrumbs,
      Ctrl+B, mid-slide reversals, sidebar scroll retention, reduced motion, dragging the window,
      maximize/restore, and the viewer/edit overlay.
- [ ] Instant sidebar hiding in the viewer: entry/exit, opening during a manual slide,
      sidebar/grid scroll retention, video and edit mode.
- [ ] Focus visibility and selection contrast in light/dark WebKitGTK.
- [ ] Browse and Layout menu toggles: placement, keyboard toggles, persisted preferences,
      switching with populated folders.
- [ ] Documents in Places on every platform, including redirected or missing Documents.

## Context menu, clipboard and multi-select

- [ ] Image context menu: Ctrl+V of files copied in Files (Nautilus and others), Kova's own Copy
      then Paste into another folder, a name clash, Undo, and a clipboard owner that has exited;
      on Wayland and X11, with spaces and Unicode.
- [ ] In the installed app, multi-select: right-click inside a selection and use Copy (paste
      into Files), Show in Files (all selected there) and Copy paths.

## Palette, toasts and small UI

- [ ] Command palette: the glass over the grid and over a photo in WebKitGTK, light and dark;
      Ctrl+P not opening a print dialog; real thumbnails in results; focus after commands that
      open a dialog, edit mode or the search field.
- [ ] Toast layout with long names, non-Latin text and emoji.

## Platform follow-ups

Linux:

- [ ] Physical trackpad pinch in the rebuilt app (the JS guard alone did not stop native
      WebKitGTK magnification); two-finger scrolling normal and window chrome at a fixed scale.
- [ ] Dropbox: connect, restart and disconnect a real account (T1 gate). The GNOME Keyring
      round trip already passes.
- [ ] Fedora: install the `.rpm` with and without RPM Fusion's `intel-media-driver`; confirm the
      weak dependency neither fails nor clashes; check free-build H.264/HEVC decoding.

Windows and macOS (not blocking Linux):

- [ ] Pinch handling and testing; two-finger scrolling and chrome scale.
- [ ] Hover cleanup: confirm shared DOM exit and native focus handling; add native pointer-exit
      routing if a webview drops DOM exits.
- [ ] Video: Media Foundation / AVFoundation backend tests on the real OS; playback and seeking;
      HEVC with and without the extension; WebM/MKV fallback.
- [ ] Clipboard: native file clipboard formats for Copy, and reading files from the clipboard.
- [ ] Folder rename/Trash: native no-replace rename and Trash adapters, context keys, path and
      display handling; pointer dragging and the `grabbing` cursor.
- [ ] Folder card previews: a real "arrived" time (macOS `kMDItemDateAdded`, maybe NTFS change
      time).
- [ ] Thumbnail worker priority (`SetThreadPriority` or a QoS class).
- [ ] `syncWindowBackground` while resizing.
- [ ] Show in Files with several items; copying several files.
- [ ] Cloud sign-in through the default browser and the refresh token in Credential Manager /
      Keychain.
- [ ] CI: Windows and macOS runners (needs a remote; CI is Ubuntu-only).

## Known gaps

- The packaged bundles (deb/rpm/AppImage) do not yet write image or folder `MimeType`s; only
  `scripts/install-local.sh` does. Decide before release.

## Decisions waiting

- [ ] **M4 polish:** needs explicit approval before the polish pass starts.
- [ ] **Automatic maintenance:** review the plan, then explicitly authorize an AM task. Nothing
      has started.

Outdated entries left in `docs/progress.md` (already answered by later work, kept for history):
the "model switching is not built" note, and the old video playback gate that T12/T13 fixed.
