# App icon picker, T1: does the GNOME Dock pick up rewritten icon files?

Date: 2026-12-22. Machine: the human's Ubuntu 26.04.1, GNOME Shell 50.1, Wayland. Kova installed
with `bun run install:local` (per-user `kova.desktop`, `Icon=kova`, icons in
`~/.local/share/icons/hicolor`, which already had an `icon-theme.cache`).

Script: [`t1-swap.sh`](t1-swap.sh) (`backup`, `swap <variant> [--cache]`, `restore`). It scales a
master with the Tauri CLI (`tauri icon --png 16,…,512`), replaces each `kova.png` and the
`kova.svg` wrapper atomically (write beside, rename), and touches the `hicolor` folder.

## Results

| Try | What was written | Refresh | What the human saw |
|---|---|---|---|
| 1 | dark variant, all sizes and SVG | files replaced, `hicolor` folder touched | **Still the old icon** |
| 2 | the same | the same, plus `gtk-update-icon-cache -f -t` | **The dark icon** |

So route A (rewrite the per-user icon files) works on GNOME 50, but **only once the icon cache is
rebuilt**. With a cache present, replacing the files and touching the theme folder is not enough.

Not recorded: how many seconds the change took, and whether Kova's own Alt+Tab icon changed while it
ran (the human moved on to the artwork before answering). Kova's Wayland app id and whether
`Window::theme()` follows Ubuntu's Appearance switch are checked in T3, which needs app code.

## Found in the T4 check (2026-12-22)

Picking an icon in the installed app rewrote the files and rebuilt the cache, but the **Dock kept
the old icon** until the human opened the app grid. The Shell re-reads its icon theme only when
something looks an icon up, and the Dock does not. Touching Kova's `.desktop` file (time only)
right after made the Dock switch at once: the Shell watches that folder and reloads the launcher.
Kova now does that after every change (`linux::nudge_launcher`). For a package, whose `.desktop`
file is not the user's, it touches the user's `applications` folder instead; not yet checked.

Second round: the Dock then waited for the Settings dialog to close. The Shell applies the
reload just before its next screen repaint, and an idle screen does not repaint, so Kova redraws
its window a few times after a change. Third round: the Dock changed by itself after a few
seconds. Switching `Icon=` to a separately installed name (`kova-dark`) was tried by hand and was
not faster. The Shell checks the icon folders at most every 5 seconds or so; Kova touches the
launcher once more about 5.5 s after a change, so the Dock is current within about 6 s. Instant
would need changing the user's icon theme setting, which Kova does not do.

## Artwork found during T1

The dark tile read as dark grey, not black. The renders had a vertical grey gradient on every tile.
The human asked for pure black or white tiles and letters as close to black or white as possible.
All four masters in `assets/icon/variants/` were redone that way (method in that folder's
README). The default icon exports (`assets/icon/*.png`, `kova.svg`, `public/kova.svg`,
`src-tauri/icons/`) still hold the old render until T2 exports them again.

## Consequences for T3

- After writing the files, Kova must rebuild the cache. `gtk-update-icon-cache` comes from GTK's
  own packages and is installed on the human's Ubuntu, but may be missing elsewhere. Options, to
  settle in T3:
  1. Run `gtk-update-icon-cache -f -t <hicolor>` when it exists (as `install-local.sh` does).
  2. When it does not, and Kova finds an `icon-theme.cache` that it cannot rebuild, remove only that
     cache file. GTK and GNOME Shell then scan the folder directly. The cache is an index, not
     anyone's data, and the next run of the tool recreates it. Needs the human's approval, since
     the file is not Kova's.
  3. Write the cache format from Rust. Not worth it.
- A `.deb` install's per-user override folder usually has no cache at all, so the cache step may not
  be needed there. To check when testing a package.
- Route B (a separate icon name per variant in `Icon=`) was not needed.

## Gate

Route A works on the human's desktop. Waiting for the human to look at the new dark artwork in the
Dock, and for approval to go on to T2.
