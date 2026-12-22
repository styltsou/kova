# Proposal: choosing the app icon

Status: **approved** (2026-12-22), with the human's decisions in section 10. Build it task by
task; T1 (a hand test of the GNOME Dock) is a gate before any app code.

## 1. Summary

Kova now has one icon (glossy black KOVA letters on a white tile) and three more variants of the
same artwork in `assets/icon/variants/`: white letters on a dark tile, and violet `#7437f5`
letters on a white or a dark tile. None of the variants is used yet.

This proposal lets the user pick one of the four in **Settings → General → App icon**. (A Match
appearance option was built and then removed on 2026-12-22; see section 4.) The hard part is not the setting: it is
that each OS decides on its own where the app icon comes from, and Kova can change only some of
those places while it runs.

The short answer per platform:

| Platform | What Kova can change | What stays the default |
|---|---|---|
| **Linux (GNOME, Ubuntu Dock)** | The launcher icon itself, by rewriting Kova's per-user icon files: Dock, app grid, Alt+Tab, running or not. Needs a spike (T1) to confirm GNOME picks it up without a re-login | Nothing, where Kova finds its launcher. Flatpak, Snap and some AppImage setups can't be changed |
| **macOS** | The Dock and Cmd+Tab icon while Kova runs (`NSApplication.applicationIconImage`); a pinned, closed Kova through a Dock tile plug-in; Finder, Launchpad and Spotlight through a custom icon on the `.app` | Nothing, once the plug-in ships (T5). The `.dmg` and installers keep the default |
| **Windows** | The icon of Kova's running window: Alt+Tab and its taskbar button when not pinned | Start menu, desktop and pinned taskbar shortcuts, and Explorer |

**Decided:** build it Linux-first, where the result is complete. On macOS the chosen icon must
stay when Kova is closed, as in apps like Granola and Iris (section 3.2). Windows changes only the
running window, and Settings says so. Installers and the shipped `.app` and `.exe` keep the
default icon.

## 2. What the user sees

### In Settings

**Settings → General**, under **Appearance**, a new **App icon** row:

- **Four icon tiles** (44 px) in a row, as a radio group: black on white, white on black, violet
  on white, violet on black. Clicking one makes it the app icon. Arrow keys move between them.
- The change applies at once. No restart, no confirmation (decided 2026-12-22).
- One line under the row says what changes on this computer:
  - Linux: "Changes Kova's icon in the Dock and the app grid."
  - macOS: "Changes Kova's icon in the Dock and Finder."
  - Windows: "Changes the taskbar icon while Kova is open. Pinned and Start menu shortcuts keep
    the default icon."
  - Linux, when Kova can't find its launcher icon (section 3.1): the row is disabled and the line
    says "This installation of Kova can't change its icon."

The default is today's icon, black on white (decided 2026-12-22).

### Elsewhere

- The **About** dialog shows the icon in use instead of the fixed `/kova.svg`.
- The favicon stays `public/kova.svg`. A desktop app has no browser tab to show it.
- No command palette entry in the first version.

## 3. What can change at runtime

There are two kinds of app icon on every desktop:

- the **window icon**, attached to a running window, which Tauri sets with `set_icon`;
- the **launcher icon**, which the shell reads from the installed app (the `.desktop` file and
  icon theme on Linux, the `.app` bundle on macOS, the `.lnk` shortcut and `.exe` on Windows).

Which one each shell shows for a *running* app decides what a picker can do.

### 3.1 Linux

The human's desktop is Ubuntu 26.04 with GNOME Shell 50 on Wayland (GNOME 50 has no X11 session).

**Window icon (`set_icon`).** Tauri passes it to GTK's `gtk_window_set_icon`. On X11 that sets
`_NET_WM_ICON`, which X11 taskbars (Xfce, KDE on X11) show. On Wayland the core protocol has no
window icon. The newer `xdg-toplevel-icon-v1` protocol exists and KDE Plasma reads it, but GTK 3
(what Tauri and WebKitGTK use) does not send it, and GNOME's Mutter, as far as is known, does not
read it. Kova also has no title bar (`decorations: false`). **On the human's desktop, `set_icon`
changes nothing visible.** It is still worth calling: it costs nothing and helps X11 desktops.

**What GNOME Shell and Ubuntu Dock show.** For a running window, the Shell finds the matching
`.desktop` file (by the Wayland app id, or `StartupWMClass`, which `install-local.sh` sets to
`kova`) and shows that file's `Icon=` as looked up in the icon theme. A window it cannot match
gets a generic icon. So the Dock, the app grid and Alt+Tab all show whatever the name `kova`
resolves to in the icon theme, running or not.

**So the one lever is what `kova` resolves to for this user.** Two ways:

- **A. Rewrite Kova's per-user icon files (recommended).** Write the chosen variant to
  `~/.local/share/icons/hicolor/<size>/apps/kova.png` for 16–512 px, and
  `…/scalable/apps/kova.svg`. The per-user icon folder is searched before `/usr/share/icons`, so
  this also overrides the icon of a `.deb` or `.rpm` install. Then make the icon theme notice:
  replace each file atomically (write beside it, then rename), touch the `hicolor` folder so its
  modification time changes, and run `gtk-update-icon-cache` if it is installed (as
  `install-local.sh` already does). The cache only lists names and sizes, which do not change, so
  it is not required.
- **B. Ship four named icon sets and change `Icon=`.** Install `kova`, `kova-dark`,
  `kova-violet` and `kova-violet-dark` once, and rewrite the `Icon=` line of Kova's `.desktop`
  file. The Shell watches `.desktop` files, so this should refresh reliably. But it only works
  when the `.desktop` file is Kova's own per-user file (`install-local.sh`). For a package, the
  file is in `/usr/share`; a per-user copy would hide it and, after the package is removed, stay
  behind as a launcher for a program that no longer exists. Fallback only, if A does not refresh.

**Not known yet, and the reason for the T1 gate:** whether GNOME Shell 50 notices replaced icon
files within seconds, only after a re-login, or not until the Dock icon is re-created. GTK-style
icon themes rescan when a theme folder's modification time changes, and the Shell drops its cached
icon textures when its theme reports a change, so a live update is expected. It has to be seen.

**Which installations can change.**

| Installation | Can change? |
|---|---|
| `bun run install:local` (what the human uses) | Yes: the files are Kova's, per user |
| `.deb` / `.rpm` | Yes, by a per-user override of the system icon (section 5.3 covers what is left behind) |
| AppImage | Only if an integration tool installed a launcher with `Icon=kova`; such tools often rename the icon. Detected, not assumed |
| Flatpak / Snap | No: the sandbox cannot write the host's icon folders. Kova does not ship these today |

Kova decides by looking, not guessing: at startup it looks for a `kova.desktop` (or the package's
`.desktop` file) in the XDG data folders whose `Icon=` is `kova`. If none exists, the setting is
disabled with the line from section 2.

On Linux the result is the best of the three platforms: the chosen icon is the launcher icon, so it
stays when Kova is closed.

### 3.2 macOS

- **While running:** setting `NSApplication.sharedApplication.applicationIconImage` changes the
  Dock tile, Cmd+Tab and the icon in system alerts. It lasts until Kova quits, so Kova sets it at
  every launch, in `setup`, before the window shows (otherwise the Dock first shows the default).
  Tauri's window `set_icon` does nothing on macOS, where windows have no icons, so this is a few
  lines of AppKit through `objc2-app-kit` (already in the lockfile through Tauri).
- **When closed (decided 2026-12-22: the chosen icon must stay).** Without help, Finder,
  Launchpad, Spotlight and a pinned Dock icon show the bundle's `icon.icns`. Apps that keep a
  chosen icon after quitting (Granola, written up in
  [their blog](https://www.granola.ai/blog/so-you-think-its-easy-to-change-an-app-icon); Iris)
  combine two mechanisms, and Kova would too:
  - **A Dock tile plug-in** for the Dock. `NSDockTilePlugIn` is a small bundle in
    `Contents/PlugIns` (Tauri copies it there through `bundle.macOS.files`). The Dock loads it
    even when the app is not running and lets it draw the tile. The plug-in reads the choice Kova
    saved (section 5.1) and draws the matching image, which the plug-in bundle carries itself. It
    is a few dozen lines of Objective-C or Swift, built and signed with the app. Apple allows it
    outside the Mac App Store only, and calls the API old; Kova is not sold through the App Store.
  - **A custom icon on the `.app`** for Finder, Launchpad and Spotlight, with
    `NSWorkspace.setIcon(_:forFile:options:)`, the same as pasting an image in Get Info. It is
    stored as an `Icon\r` file and an extended attribute on the bundle folder, outside the signed
    `Contents`, so the app keeps running; `codesign --verify --strict` will complain about it,
    which T5 checks against Gatekeeper on a quarantined copy. It needs write access to the `.app`
    (true for a drag-installed app owned by the user). An update replaces the bundle and drops
    the icon, so Kova reapplies it at every launch. Choosing the default icon again removes the
    custom icon.
  - **The Dock's cache.** The Dock keeps the icon it saw at launch, so going back to the default
    can leave the old icon showing. Granola forces a refresh through a private API; Kova would try
    public routes first and, failing those, accept that the Dock catches up after a restart of
    the Dock or a re-login. T5 decides.
- **macOS 26:** the system lets the user choose Default, Dark, Clear or Tinted icons for all apps,
  and apps provide those looks through an Icon Composer `.icon` file compiled into the bundle. If
  Tauri's bundler can ship one (to check at the macOS port), "follow light/dark" for the bundle
  icon becomes the system's job. macOS 26 also shows icons not drawn for its rounded-square grid
  shrunk inside a grey tile; Kova's square tile may need a macOS-specific master. Both are porting
  gaps, not part of this feature.

### 3.3 Windows

- **While running:** `set_icon` sends `WM_SETICON`, which changes Alt+Tab and the taskbar button
  of the running window **when Kova is not pinned**. Tauri builds the small and big icons from one
  image, and Windows scales it down blurrily; sending real 16/24 px and 32/48 px images through
  `WM_SETICON` (the `windows` crate is already in the lockfile) looks better.
- **Shortcuts:** the Start menu, the desktop and a pinned taskbar button use the `.lnk`
  shortcut's icon, which the installer points at `kova.exe`'s first icon resource. A pinned
  button keeps that icon while Kova runs. Changing it would mean embedding all four icons in
  `kova.exe` (the signature is kept, since they are part of the build) and rewriting the
  `IconLocation` of Kova's Start menu shortcut and of the pinned copy under
  `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar`, then telling Explorer
  (`SHChangeNotify`), whose icon cache is slow to let go. A per-machine install keeps its Start
  menu shortcut where only an administrator can write. Invasive and fragile, so not in the first
  version (decided 2026-12-22).
- **Explorer** shows `kova.exe`'s first icon. Unchanged.

## 4. Following the system's light or dark appearance: removed

A **Match appearance** switch was built (T3, T4): it kept the chosen letter color and took the
white or black tile to match the system, read through Tauri's `Window::theme()` and
`ThemeChanged`. On Linux it could only follow **while Kova runs**, since the icon is files Kova
writes; with Kova closed, the launcher kept the last icon until the next start. The human decided
on 2026-12-22 that a toggle which does not follow when Kova is closed is not worth having, and it
was removed. A file saved with `matchAppearance` still reads; the key is ignored.

If it comes back: on Ubuntu, switching Appearance also switches the icon theme (`Yaru-blue` and
`Yaru-blue-dark`), so placing the dark icon inside the dark theme might let GNOME follow with Kova
closed. Untested, and plain GNOME does not switch icon themes. On macOS 26, an Icon Composer
`.icon` would let the system do it for the bundle icon.

## 5. Where the choice lives and where the code goes

### 5.1 Persistence

Kova's other settings live in the webview's `localStorage` (`kova-ui`). This one cannot: Rust needs
it before the webview exists (the macOS Dock icon at launch, the window icon before the window
shows, Linux's startup reconcile).

So it is a small JSON file next to the AI Search folder list: `<config>/kova/app-icon`
(`~/.config/kova/app-icon` on Linux), for example
`{"icon":"accent-dark"}`, where `icon` is one of `light`, `dark`, `accent-light`, `accent-dark`
(the variant names in `assets/icon/variants/`). It also records which Linux icon files
Kova wrote (section 5.3). On macOS the choice also goes where the Dock tile plug-in can read it
(Kova's preferences domain); T5 settles the detail.

- Missing file: the default. Damaged file: the default, logged without paths, and overwritten on
  the next change. Nothing depends on it the way AI Search's folder list records consent.
- Written atomically (temporary file, then rename).

### 5.2 Code placement

Choosing and installing an app icon is OS integration with no gallery logic, so per `AGENTS.md`
it belongs in **`src-tauri`**, not `gallery-core`:

```text
src-tauri/src/app_icon/
  mod.rs      state, startup apply, sync of window and launcher icons
  choice.rs   the four variants, load/save the file
  assets.rs   the embedded icon images (section 6)
  linux.rs    launcher detection, the per-user icon writer, cache refresh   (Linux only)
  macos.rs    applicationIconImage, the custom .app icon, the plug-in's copy
              of the choice                                                 (macOS only)
src-tauri/macos/DockTile/   the NSDockTilePlugIn bundle                     (macOS only)
  windows.rs  WM_SETICON with real small and big icons                      (Windows only)
```

- The Linux writer takes the data folder as a parameter, so its tests run against a temporary
  folder and never touch the real `~/.local/share`.
- The frontend gets a typed wrapper in `src/lib/tauri/`, the Settings row, and the About image.
  Image bytes do not cross IPC: the frontend shows its previews from four small PNGs it ships as
  its own assets.
- `set_app_icon` validates the choice in Rust and takes no paths.

### 5.3 Linux file safety

- Kova writes only the fixed names `kova.png` and `kova.svg` under
  `<XDG_DATA_HOME>/icons/hicolor/*/apps/`. It never writes in `/usr`, never writes `.desktop`
  files (unless route B is chosen after T1, and then only Kova's own per-user file).
- **Kova never deletes a file it did not create.** The first time it writes, it records, per file,
  whether a file was already there. Going back to the default icon then rewrites files that were
  there before (the `install-local.sh` case: the default art comes back) and removes the ones Kova
  created (the package case: the system icon shows again).
- `uninstall-local.sh` already removes these file names, so it cleans up after Kova too. A package
  uninstall does not touch home folders: a user who picked a variant keeps a per-user override.
  Harmless, but it would hide a future package's new default icon. Accepted by the human on
  2026-12-22.

## 6. Producing the sizes

**Build time, committed, embedded in the binary. Not runtime resizing.**

- An export script, `scripts/export-icons.sh` (`bun run icons:export`, built in T2), makes every
  size from the four masters with the Tauri CLI that is already a dev dependency
  (`bun run tauri icon <master> --png 16,24,…,512 -o …`):
  - `assets/icon/variants/<variant>/{16,24,32,48,64,128,256,512}.png` and a `kova.svg` wrapper
    (needed because GNOME prefers the scalable icon at large sizes: leaving the default SVG in
    place would show the default art there);
  - the default set it replaces today: `assets/icon/<size>.png`, `assets/icon/kova.svg`,
    `public/kova.svg` and `src-tauri/icons/` (plain `tauri icon`).

  This also makes the current, hand-run export repeatable. A second run gives the same bytes for
  every file except `icon.icns`, which `tauri icon` encodes differently each time.
- Rust embeds the per-variant files with `include_bytes!`. Sizes 16–512 are about 200 KB per
  variant, so about 0.8 MB for four, next to a 53 MB release binary. The SVG wrappers use the 512 px
  image to stay small. macOS adds the 1024 px master per variant, on macOS builds only.
- The window icon needs decoded pixels. Tauri can decode PNGs with its `image-png` feature (one
  Cargo feature change, to approve in T3); otherwise the export writes raw RGBA for the one size it
  needs.
- Why not ship the masters and resize at runtime: `image` and `fast_image_resize` exist in
  `gallery-core`, but that adds work and image code to an OS-integration path, gives no control
  over how the bubble letters survive 16–32 px, and saves nothing on disk (the masters are 1.35 MB,
  more than every exported size together).
- The 16, 24 and 32 px renders of glossy bubble letters may be mush. Build-time export leaves room
  for hand-tuned small sizes later; T2 shows them to the human.
- The bundle icon (`src-tauri/tauri.conf.json`) stays the default on every platform.

## 7. What does not change

- The installed or bundled icon: `.deb`, `.rpm`, AppImage, `.app`, `.exe`, installers.
- `install-local.sh` keeps installing the default icon. Kova changes it afterwards if asked.
- No new runtime dependency on Linux. No network, no user photos, no file paths in IPC.

## 8. Platform scope and porting gaps

Linux first, matching the project's direction. To add to the **Platform follow-ups** in
`docs/progress.md`:

- [ ] macOS (T5): Dock icon at launch; the Dock tile plug-in for a
      pinned, closed Kova; the custom `.app` icon for Finder, reapplied after updates; the Dock
      cache on going back to the default; Gatekeeper with the custom icon on a quarantined copy;
      whether Tauri can bundle an Icon Composer `.icon` for macOS 26's Dark and Tinted looks;
      whether Kova's square tile needs a macOS-shaped master.
- [ ] Windows (T6): real 16/24/32/48 px window icons through `WM_SETICON`. Shortcuts keep the
      default icon.
- [ ] Linux, other desktops: KDE Plasma and Xfce, X11 and Wayland, are expected to follow the icon
      theme like GNOME. Check before release.
- `src-tauri/src/app_icon/linux.rs` joins the Linux-only files listed in `AGENTS.md`.

## 9. Tasks and gates

| Task | What | Gate | State |
|---|---|---|---|
| T1 | **Linux spike, no app code.** On the human's Ubuntu 26.04: replace the per-user `kova` PNGs and SVG with the dark variant (a script in `docs/proposals/app-icon/`, which backs up and restores the installed files), and record whether the Dock, app grid and Alt+Tab update, with Kova running and closed, how fast, with and without `gtk-update-icon-cache`; try route B if A fails. Also record Kova's Wayland app id and whether `Window::theme()` follows Ubuntu's Appearance switch. Results in `app-icon/t1-results.md` | **Yes:** the human looks at the Dock and decides whether the Linux picker goes ahead, and by which route | Done (`app-icon/t1-results.md`): works once the icon cache is rebuilt; the human checks the new artwork |
| T2 | Export script (`bun run icons:export`); committed sizes for all four variants in `assets/icon/variants/<variant>/`; default set exported again from the new `light.png`. The embedded assets moved to T3, which first uses them | **Light:** the human looks at the 16–32 px renders | Done 2026-12-22; waits for the human's look |
| T3 | Rust: embedded icon assets (`app_icon/assets.rs`), choice model, `app-icon` file, commands, startup apply, `ThemeChanged`, Linux launcher detection and writer with the created/replaced record and an icon cache rebuild (T1), window `set_icon`. Rust tests on temporary folders | No (the `image-png` feature, if used, is approved here) | Built 2026-12-22: `src-tauri/src/app_icon/`, commands `app_icon_status` and `set_app_icon`, typed wrappers in `src/lib/bindings.ts`. Tauri's `image-png` feature and `dirs` added (no new crates in `Cargo.lock`). Not yet run in the native window |
| T4 | Settings row (four tiles; the Match appearance switch was removed after the first check), platform line, disabled state, About dialog; `docs/interaction.md` and its tests | **Yes:** the human's check in the native Linux window (the interaction itself was decided on 2026-12-22) | Built 2026-12-22 (`src/features/app-icon/`). First check: the Dock waited for the app grid (fixed: Kova touches its `.desktop` file), then for the dialog to close (fixed: Kova redraws its window a few times after a change, so GNOME repaints the screen); Match appearance and a confirmation note removed. Third check passed 2026-12-22: the Dock follows every pick within about 6 s (a second nudge at 5.5 s); instant is not possible on GNOME without changing the user's icon theme setting |
| T5 | macOS: running icon, Dock tile plug-in, custom `.app` icon (section 3.2) | At the macOS port | |
| T6 | Windows: running window icon (section 3.3) | At the Windows port | |

## 10. Decisions (2026-12-22)

1. **Default icon:** black on white, today's icon.
2. **Match appearance:** first decided to follow the system, then removed after the first check,
   because it cannot follow while Kova is closed (section 4).
3. **Linux:** Kova may rewrite its icon files in `~/.local/share/icons`, including over a package's
   icon; an override left after a package uninstall is accepted.
4. **Controls:** four icon tiles.
5. **Windows:** the running window only. Shortcuts keep the default icon.
6. **macOS:** the chosen icon stays when Kova is closed: Dock tile plug-in plus a custom `.app`
   icon, as Granola and Iris do.
7. **About dialog:** shows the chosen icon.

## 11. Not in scope

- Icons the user makes or imports, other accent colors, animated or badged Dock icons.
- Changing the installer or bundle icon per variant.
- A tray icon (Kova has none).
