# Color palettes — T3 results

T3 (2026-12-12): the viewer's info panel shows each photo's and video's colors. Approved the same
day; the swatches are circles of one size (first built as equal-width bars, changed the same day); video palettes were added to T3 because T2 had skipped them. With
T3, part 1 (palettes) is built. It is finished once the human has checked it in the native Linux
window.

> **Changed 2026-12-23:** video palettes were removed at the human's request. The command and
> function are `photo_palette` again and refuse videos, the filler never notes one, and a video's
> info panel has no Colors row. What follows describes T3 as it was built.

## What the user sees

The behaviour is recorded in `docs/interaction.md` (Viewer, **Colors**):

- The info panel's last row, **Colors**, shows up to six circles of one size (36 px), most salient color
  first.
- Hovering or focusing a swatch shows its hex. Clicking copies the hex (lowercase, `#rrggbb`) and
  shows a check on the swatch for 1.2 s, dark or light to suit the color.
- A video's row is labelled **Colors (thumbnail frame)**.
- While the palette is read, six placeholder circles pulse (static with reduced motion). A file
  without a palette (unreadable, or no visible pixels) shows no row.
- The palette is only asked for while the panel is open, once per file version (it is cached in
  the query cache for the session and in Rust's metadata cache across sessions).

Info panel changes the human asked for while reviewing (2026-12-12): the swatches are 6 px apart
and stay the last row, 36 px circles with a copy icon on hover that cross-fades into a check on copy; the **Folder** row only shows in All photos (in Folders it repeated the
breadcrumb and the path); **Modified** moved out of the rows into a muted footer pinned to the
bottom of the card without a separator, a file-with-pen icon and the date, with a "Modified" tooltip.

**Find photos with this color** is part 2 (T5): it needs color search.

## What was built

- **Rust:** the command is now `media_palette` (`color::media_palette`) and accepts videos: a
  video's palette comes from its 512 px thumbnail frame, rendered by the video thumbnail lane if it
  is not cached. The background filler notes videos too but never decodes one: it fills a video's
  palette only when the 512 px thumbnail is already cached, and otherwise forgets the note so the
  video is noted again later. The indexer path stays photos only.
- **Frontend:** `mediaPalette` binding, `PaletteColor` type, `useColorPalette` query hook, and
  `ColorSwatches` (`src/features/viewer/`), added to `InfoPanel` with one line. The component is
  named for colors because "palette" already means the command palette in this codebase.

## Not covered

- **Not yet checked in the native window.** Hover tooltips, clipboard access in WebKitGTK and how
  the swatches look on the glass card in light and dark themes need the human's eye.
- Clipboard: `navigator.clipboard.writeText`, as **Copy path** already uses.

## Checks

- `cargo fmt --check`, `cargo clippy --all-targets --workspace -D warnings`: pass.
- `cargo test --workspace`: pass (gallery-core 366 passed; all crates pass). New: a video's
  palette is its thumbnail frame's, and the filler never decodes a video.
- `bun run typecheck`, `bun run lint`, `bun run build`: pass. `bun run test`: 597 passed, 9 new
  (`ColorSwatches.test.tsx`: order and the six-color limit, placeholder, copy and the check, video
  label, no row without a palette, nothing asked for while closed; `InfoPanel.test.tsx`: no Folder
  row in Folders, the Folder link in All photos, Modified in the footer after the colors).
