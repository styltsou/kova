# Kova --- Product Specification & Agent Implementation Blueprint

**Document:** v2.0\
**Date:** 30 November 2026\
**Status:** Implementation baseline\
**Product:** Kova (working name; verify name availability before public
release)\
**Initial platform:** Ubuntu 24.04+ / GNOME, Wayland and X11\
**Primary package manager:** Bun for JavaScript/TypeScript; Cargo for
Rust\
**Audience:** Human developer and coding agents, including smaller/fast
models

------------------------------------------------------------------------

# 0. How to use this document

This document expands the original Gallery App PRD into an
implementation specification. It is intentionally explicit because
implementation may be delegated to coding agents with limited context
windows or weaker planning ability.

The implementation agent MUST:

1.  Read this entire document and `AGENTS.md` before changing code.
2.  Work on exactly one task or milestone at a time.
3.  Inspect the existing repository before creating, replacing, or
    moving files.
4.  Follow the architecture and file ownership rules below.
5.  Prefer the simplest implementation that satisfies the acceptance
    criteria.
6.  Never silently change product scope, dependencies, architecture, or
    data formats.
7.  Run the required checks before declaring a task complete.
8.  Report what changed, commands run, test results, known limitations,
    and the next task.
9.  Stop at milestone gates when instructed. Do not continue to the next
    milestone without an explicit go-ahead.
10. Never claim a test passed unless it was actually run and its exit
    status was successful.

## 0.1 Agent operating rules

-   Do not implement multiple milestones in one pass.
-   Do not make speculative abstractions for future platforms.
-   Do not add a backend, cloud service, account system, telemetry
    service, or photo library database. Connecting the user's own cloud
    storage accounts is allowed as approved on 2026-12-09
    (`docs/proposals/cloud/`): Kova still has no backend and no Kova
    account.
-   Do not add features listed as out of scope.
-   Do not replace Bun with npm, pnpm, or yarn.
-   Do not use `npx`, `npm install`, `npm run`, `pnpm`, or `yarn` in
    project instructions or scripts. Use `bun`, `bunx`, and `bun run`.
-   Cargo is expected for Rust workspace/dependency/build operations.
-   Do not use Tauri v1 APIs, configuration formats, or allowlist
    examples.
-   Do not invent Tauri permissions/capability identifiers. Check the
    installed Tauri v2 plugin documentation and generated project before
    editing capability files.
-   Do not give the frontend direct filesystem access.
-   Do not pass image byte arrays/base64 through Tauri IPC.
-   Do not put filesystem or image processing logic in `src-tauri`
    command handlers. Those handlers adapt Tauri to `gallery-core`.
-   Do not call blocking image decoders, filesystem scans, or encoders
    on the UI thread or Tauri async runtime thread.
-   Do not use `unwrap()`/`expect()` on user-controlled paths, files,
    image data, or recoverable runtime operations. Return typed errors.
-   Do not log full user file paths in routine logs or user-facing
    errors unless necessary.
-   Do not overwrite, delete, or mutate user files outside the approved
    save/trash pipelines.
-   Never run stress tests or destructive tests against a real user
    photo directory. Use generated temporary fixtures.
-   Do not mark a task complete with placeholder buttons, fake data,
    nonfunctional controls, or TODO-only implementations unless the task
    is explicitly a UI-only prototype.
-   If a requirement is ambiguous, choose the least surprising safe
    behavior, document the assumption in `docs/decisions.md`, and add
    `TODO(prd)` only if the ambiguity cannot be resolved locally.
-   If a dependency API is uncertain, inspect the installed version's
    docs/types/source. Do not guess.

## 0.2 Source of truth and conflict resolution

Priority order:

1.  This document's product safety and architecture requirements.
2.  Explicit acceptance criteria for the current milestone.
3.  Existing architecture decisions recorded in `docs/decisions.md`.
4.  Existing code and tests.
5.  Agent preference.

If existing code conflicts with this specification, do not silently
rewrite broad areas. Explain the conflict and propose the smallest safe
correction.

## 0.3 Definition of done for any task

A task is done only when:

-   The requested behavior exists.
-   Empty, loading, error, and success states are handled where
    relevant.
-   Types are explicit and no new TypeScript `any` has been introduced.
-   User-facing actions are keyboard accessible.
-   Tests cover important pure logic and safety-sensitive behavior.
-   Relevant formatting, lint, typecheck, and tests pass.
-   No unrelated files or dependencies were changed.
-   The agent provides a concise implementation report.

------------------------------------------------------------------------

# 1. Product definition

## 1.1 One-sentence description

Kova is a fast, beautiful, folder-first image gallery for Linux that
makes ordinary image folders feel like a modern photo application,
without importing files into a library or taking ownership of the user's
collection.

## 1.2 Product promise

**Open a folder. See your images immediately. Browse, inspect, and make
safe quick edits. Your filesystem remains your library.**

Kova should feel closer to macOS Photos crossed with Finder Gallery
than to a traditional file manager or professional photo editor.

## 1.3 Problem

Linux users commonly choose between:

-   Lightweight viewers that are good at opening one image but weak at
    browsing a folder visually.
-   Folder browsers with dated or inconsistent interfaces.
-   Photo managers that import/index collections into a database and
    introduce library concepts the user may not want.

Kova fills the space between these categories: a high-quality visual
browser operating directly on normal folders.

## 1.4 Target users

### Primary user

A developer/designer on Ubuntu who has folders containing screenshots,
photographs, renders, visual references, exported assets, and
miscellaneous images.

### Secondary users

Linux desktop users who want to browse image folders without importing
them into a library.

### User needs

-   Understand a folder visually at a glance.
-   Find a particular image quickly.
-   Open images without waiting for a full folder scan.
-   Navigate with mouse, trackpad, and keyboard.
-   Inspect image dimensions and EXIF metadata.
-   Make simple edits without opening a heavyweight editor.
-   Trust that the original file can be recovered after an edit.
-   Keep folders and filenames under their own control.

## 1.5 Product principles

1.  **Folders are the library.** The filesystem is the source of truth.
    No required database import.
2.  **Instant feedback.** UI feedback should appear within 100 ms. Heavy
    work continues in the background.
3.  **Visible content first.** Prioritize thumbnails currently visible
    or about to become visible.
4.  **Content first.** Photos dominate; chrome is quiet and purposeful.
5.  **Safe by default.** Preview edits without touching disk.
    Replacement saves preserve a recoverable original in Trash.
6.  **Keyboard complete.** Every core action has a shortcut and visible
    focus.
7.  **Portable core.** Image and filesystem logic belongs in a
    Tauri-independent Rust crate.
8.  **Offline by default.** No network access is required for core
    functionality.
9.  **Predictable.** No hidden imports, surprise file moves, or silent
    destructive behavior.

------------------------------------------------------------------------

# 2. Scope

## 2.1 v1 platform

-   Ubuntu 24.04 and newer.
-   Linux x86_64.
-   GNOME desktop.
-   Wayland and X11.
-   Tauri 2.
-   WebKitGTK 4.1.
-   ARM64 is a stretch target, not a release blocker.

macOS and Windows are explicitly not part of v1.

**Platform direction clarified by the human, 2026-12-02:** Windows and macOS releases are planned.
Linux comes first because the human uses Ubuntu and can test there. Platform-specific fixes must
be documented with their porting follow-ups; Linux-first implementation does not imply Linux-only
product direction. Validate native interactions separately on each platform before shipping it.

## 2.2 Supported formats

P0:

-   JPEG / JPG
-   PNG
-   WebP
-   GIF (static first-frame thumbnail and static viewer image in P0)
-   BMP
-   TIFF

P1:

-   Animated GIF playback.
-   Video (approved 2026-12-03): MP4 / M4V, MOV, WebM, MKV. Thumbnail,
    duration, hover-to-play in the grid and playback in the viewer, on
    Linux, Windows and macOS; no editing. See `docs/proposals/video.md`.

Out of scope for v1:

-   HEIC / HEIF
-   AVIF
-   RAW camera formats
-   SVG
-   PDF

Unsupported files must not crash the app. They should either be excluded
from the image listing or shown as unsupported only if the user
explicitly enables a future "show unsupported files" feature.

## 2.3 P0 functionality

1.  Open the Pictures folder on first launch.
2.  Restore the last folder on subsequent launches if it still exists.
3.  Open another folder using native dialog, sidebar, breadcrumb, folder
    tile, drag-and-drop, or CLI argument.
4.  Show subfolders first, then supported images.
5.  Render a virtualized square thumbnail grid.
6.  Sort by name, date taken, date modified, or file size.
7.  Select one or multiple images.
8.  Open a full-window viewer.
9.  Zoom, pan, navigate previous/next, and inspect EXIF details.
10. Crop, rotate 90 degrees, flip horizontally/vertically, undo and
    redo.
11. Save as copy or replace safely.
12. Move files to Trash and undo.
13. Reveal a file in the system file manager.
14. Copy a file path.
15. Persist user settings.
16. Follow system light/dark mode and allow manual override.

## 2.4 P1 functionality

-   Filename filtering.
-   Hidden files toggle (removed 2026-12-09; hidden entries remain excluded).
-   Justified grid layout.
-   Folder cover mosaics.
-   Animated GIF playback.
-   Viewer filmstrip.
-   Fullscreen viewer.
-   Inline rename.
-   Copy image to clipboard.
-   Open with default application.
-   Single-instance behavior.
-   All photos view: every supported image under the open folder, at any depth,
    grouped by folder or continuous (see `docs/proposals/all-photos.md`).
-   Video support: video files listed with photos, real thumbnails,
    duration, muted hover-to-play in the grid, playback in the viewer
    (see `docs/proposals/video.md`).
-   Moving photos and videos, one or a selection, by dragging them onto a
    folder card or a sidebar folder, never overwriting, with undo
    (approved 2026-12-07).
-   Folder actions (approved 2026-12-08): create, rename, flatten exactly one
    level into the parent, and confirmed whole-folder Trash. Rename, flatten
    and Trash are undoable by Rust-issued token; collisions never overwrite.
    See `docs/interaction.md` for the decided controls and dialogs.

## 2.5 Explicit non-goals

Do not implement:

-   Library database or import workflow.
-   Albums, tags, ratings, or favorites.
-   Cloud sync (two-way or background upload). Browsing connected cloud
    storage is approved (2026-12-09, `docs/proposals/cloud/`), built task
    by task.
-   A library-wide timeline that spans folders the user did not open, or any
    import/database of photos.
-   Slideshow.
-   Side-by-side comparison.
-   Color/exposure adjustments.
-   Filters.
-   Batch copy, and batch move other than dragging onto a folder or the
    approved one-level folder flattening action.
-   AI image search, except the optional local photo search approved on
    2026-12-07 (`docs/proposals/local-retrieval/`), built task by task.
-   Duplicate detection.
-   Video editing, trimming, transcoding, or frame export.
-   RAW processing.
-   Cross-platform UI in v1.

------------------------------------------------------------------------

# 3. UX and visual design specification

## 3.1 Overall visual direction

The interface should feel calm, premium, native, and content-focused.

Reference direction:

-   macOS Photos for image-first presentation.
-   Finder Gallery for folder-first browsing.
-   GNOME conventions for desktop integration.
-   Avoid looking like a web dashboard.
-   Avoid excessive borders, gradients, shadows, badges, and nested
    cards.

The application should feel like a desktop tool, not a website inside a
window.

## 3.2 Design tokens

Create one source of truth in `src/styles/theme.css`.

Initial tokens:

-   Base UI font: Inter variable if available, otherwise system
    sans-serif.
-   UI base font size: 13px.
-   Small labels: 11--12px.
-   Main header: 52px.
-   Sidebar: 240px expanded.
-   Status line: 28px.
-   Tile corner radius: 6px.
-   Panel/menu radius: 10px.
-   Default grid gap: 4px.
-   Adjustable grid gap: 0--12px.
-   Accent: system-blue-like `#0A84FF`, exposed as a token.
-   Neutral gray surfaces.
-   Light and dark themes.
-   System theme by default.

All colors, radii, spacing, and typography values must be tokens. Avoid
one-off hard-coded colors in feature components.

Use CSS variables compatible with Tailwind CSS v4 and shadcn/ui.
Components should consume semantic tokens such as background,
foreground, muted, border, accent, destructive, and ring.

## 3.3 Window layout

### Header bar

Height: 52px.

Custom title bar is the intended design, but it must be implemented
carefully and tested under GNOME Wayland and X11.

Left to right:

-   Sidebar toggle.
-   Back.
-   Forward.
-   Breadcrumb path.
-   Flexible spacer.
-   Filename filter (P1).
-   Sort menu.
-   Layout toggle (P1 when justified layout exists).
-   Thumbnail size control.
-   Window controls.

Window controls must work correctly with GNOME. If custom decorations
create accessibility, Wayland, or window-management problems, prefer
native decorations for the first functional release and document the
tradeoff. Do not sacrifice reliability for a custom title bar.

### Sidebar

Width: 240px, collapsible with Ctrl+B.

Sections:

**Places** - Pictures. - Screenshots, only if the directory exists. -
Home. - Desktop, only if it exists. - Downloads, only if it exists.

**Pinned** - User-pinned folders. - Context action to pin/unpin.

**Recent** - Last five folders. - Most recently opened first.

Rules:

-   Missing special folders are omitted.
-   A folder that becomes unavailable is removed from the current
    display and a useful message is shown.
-   Pinned folders are user-managed.
-   Do not recursively scan the sidebar.

### Main grid

-   Folder tiles appear before images.
-   Folder tile P0: icon, folder name, image count if known.
-   Image tiles are square and use cover crop.
-   Hover reveals filename at the bottom over a subtle gradient.
-   Hover reveals a selection checkbox.
-   Selected tile uses a 2px inset accent ring.
-   Focused tile has a visible keyboard focus ring.
-   Loading tile shows a neutral placeholder.
-   Thumbnail fades in over approximately 150ms.
-   Avoid layout shifts.
-   Do not apply expensive shadows or filters to every tile.

### Status line

Optional 28px strip:

-   Total item count.
-   Selected count.
-   Thumbnail progress.
-   Metadata sorting progress.
-   Background operation status.

Do not show noisy status text when nothing is happening.

## 3.4 Viewer

-   Opens from a selected grid tile.
-   Image initially fits the available window.
-   Toolbar floats at top and hides after 2 seconds without pointer
    movement.
-   Info panel slides in from the right, width approximately 320px.
-   Background follows theme; a future setting may force dark viewer
    background.
-   Transparent PNG uses a subtle checkerboard.
-   Viewer must handle very large images without freezing the interface.
-   Closing viewer returns to the same grid scroll position and
    selection.

Motion:

-   Use Motion (`motion/react`) only where it improves spatial
    continuity.
-   Shared-element transition from tile to viewer is desirable.
-   Target approximately 250ms.
-   Respect `prefers-reduced-motion`.
-   Never animate layout continuously while scrolling.
-   If shared-element transitions are unreliable with virtualization,
    use a simple opacity/scale transition rather than fragile custom
    behavior.

## 3.5 Edit mode

-   Edit mode replaces viewer chrome.
-   Image remains centered.
-   Crop frame has corner and edge handles.
-   Rule-of-thirds guides appear while dragging.
-   Outside-crop region is dimmed.
-   Bottom toolbar: aspect presets, rotate left/right, flip H/V, reset.
-   Presets: Free, Original, 1:1, 4:3, 3:2, 16:9.
-   Top-right: Cancel and split Save control.
-   Save control offers Save and Save as copy.
-   Preview operations never modify the original on disk.

## 3.6 Empty, loading, and error states

Every state must be intentionally designed.

Required states:

-   Empty folder.
-   Folder contains subfolders but no supported images.
-   Folder scan in progress.
-   Thumbnail generation in progress.
-   Permission denied.
-   Folder deleted while open.
-   Image removed externally while viewer is open.
-   Corrupt image.
-   Unsupported image encoding.
-   Save failed.
-   Trash operation failed.
-   Restore failed.
-   Cache unavailable or corrupt.

Never leave a blank white or black window as the only feedback.

------------------------------------------------------------------------

# 4. Repository architecture

## 4.1 Required structure

``` text
kova/
├── AGENTS.md
├── README.md
├── LICENSE
├── package.json
├── bun.lock
├── tsconfig.json
├── tsconfig.app.json
├── tsconfig.node.json
├── vite.config.ts
├── components.json
├── index.html
├── docs/
│   ├── decisions.md
│   ├── perf.md
│   ├── qa.md
│   ├── architecture.md
│   └── release-checklist.md
├── crates/
│   └── gallery-core/
│       ├── Cargo.toml
│       ├── src/
│       │   ├── lib.rs
│       │   ├── error.rs
│       │   ├── model.rs
│       │   ├── scan.rs
│       │   ├── meta.rs
│       │   ├── thumbs.rs
│       │   ├── queue.rs
│       │   ├── edit.rs
│       │   ├── save.rs
│       │   ├── watch.rs
│       │   └── trash.rs
│       └── tests/
│           └── fixtures/
├── src-tauri/
│   ├── Cargo.toml
│   ├── build.rs
│   ├── tauri.conf.json
│   ├── capabilities/
│   └── src/
│       ├── main.rs
│       ├── lib.rs
│       ├── commands.rs
│       ├── protocols.rs
│       ├── events.rs
│       └── state.rs
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── app/
│   │   ├── AppShell.tsx
│   │   ├── HeaderBar.tsx
│   │   ├── Sidebar.tsx
│   │   ├── StatusBar.tsx
│   │   └── routes.ts
│   ├── features/
│   │   ├── grid/
│   │   ├── viewer/
│   │   ├── editor/
│   │   ├── folders/
│   │   └── settings/
│   ├── components/
│   │   ├── ui/
│   │   └── shared/
│   ├── hooks/
│   ├── lib/
│   │   ├── bindings.ts
│   │   ├── urls.ts
│   │   ├── shortcuts.ts
│   │   ├── format.ts
│   │   └── utils.ts
│   ├── stores/
│   ├── styles/
│   │   └── theme.css
│   └── types/
├── scripts/
│   └── make-stress-folder
└── tests/
    └── e2e/
```

Do not create every directory as an empty placeholder. Create
directories when the corresponding milestone needs them.

## 4.2 Dependency direction

Allowed dependency direction:

``` text
React UI
   |
   v
Typed frontend API wrappers
   |
   v
Tauri commands / events / custom URI protocols
   |
   v
gallery-core Rust crate
   |
   v
Filesystem + image libraries
```

`gallery-core` must not depend on Tauri.

`src-tauri` may depend on `gallery-core`.

The React frontend must not access the filesystem directly.

## 4.3 Core ownership

### `gallery-core`

Owns:

-   Folder scanning.
-   Natural sorting.
-   Image format validation.
-   Metadata extraction.
-   Thumbnail generation.
-   Thumbnail priority queue.
-   Filesystem watching.
-   Image edit operations.
-   Encoding and decoding.
-   Safe save pipeline.
-   Trash/restore behavior.
-   Cache management.
-   Typed domain errors.

### `src-tauri`

Owns:

-   Tauri app startup.
-   Tauri commands.
-   Tauri events.
-   Custom URI scheme registration and response adaptation.
-   Plugin initialization.
-   Application state wiring.
-   Capability configuration.
-   OS integration.

It must not own business logic.

### React frontend

Owns:

-   Layout and visual presentation.
-   Interaction state.
-   Keyboard shortcut mapping.
-   Grid virtualization.
-   Viewer zoom/pan interaction.
-   Crop handles and editor controls.
-   Theme presentation.
-   Calling typed backend APIs.
-   Displaying progress and errors.

It must not read or write arbitrary filesystem paths.

------------------------------------------------------------------------

# 5. Technology stack

Use current stable compatible releases at scaffold time. Pin the
resolved dependency graph in `bun.lock` and `Cargo.lock`. Do not write
guessed version numbers into package manifests.

## 5.1 Frontend

-   React.
-   TypeScript strict mode.
-   Vite.
-   Bun.
-   Tailwind CSS v4.
-   shadcn/ui.
-   Radix primitives as selected by the shadcn preset.
-   Lucide React icons.
-   Motion (`motion/react`).
-   `@tanstack/react-virtual`.
-   Zustand for local UI state.
-   TanStack Query for asynchronous backend data/cache where it provides
    value.
-   Vitest for unit tests.
-   React Testing Library for component tests.

Do not add a state library merely to wrap simple local state. Keep state
ownership clear.

## 5.2 Backend

-   Rust stable.
-   Cargo workspace.
-   Tauri 2.
-   Tauri plugins only when required.
-   `image` crate for general decoding/encoding.
-   `turbojpeg` for JPEG accelerated decode and lossless transforms,
    after verifying the selected crate's current API and system
    requirements.
-   `fast_image_resize` for thumbnail resizing.
-   `kamadak-exif` for EXIF reading.
-   `img-parts` and/or another verified metadata segment-preservation
    approach for EXIF/ICC/XMP.
-   `imagesize` for header-level dimension reads where appropriate.
-   `notify` and `notify-debouncer-full` for folder watching.
-   `trash` for freedesktop Trash integration.
-   `dirs` for XDG directories.
-   `natord` for natural sorting.
-   `rusqlite` for metadata cache.
-   `tokio` for async orchestration where needed.
-   Dedicated bounded worker pool for CPU-heavy image operations.
-   Video frames for thumbnails (crate `crates/video-frames`, one backend
    per OS, in-process): GStreamer on Linux (`gstreamer`,
    `gstreamer-app`, `gstreamer-video`), Media Foundation and the Shell
    thumbnail cache on Windows (`windows`), AVFoundation on macOS
    (`objc2` bindings). No bundled FFmpeg. Video duration, size,
    rotation and date come from Kova's own MP4/MOV and EBML header
    readers in `gallery-core`.

The agent must verify crate compatibility and current APIs before adding
dependencies. Prefer fewer libraries when one well-supported library can
do the job without compromising requirements.

## 5.3 Tauri plugins

Potential plugins:

-   Dialog.
-   Opener.
-   Store.
-   Window state, only if a maintained compatible plugin is selected and
    verified.
-   Clipboard manager, P1.
-   Single instance, P1.

Use Tauri's v2 plugin installation instructions. Do not copy v1
allowlist or API patterns.

------------------------------------------------------------------------

# 6. Exact Ubuntu development environment

These instructions target Ubuntu 24.04+.

## 6.1 System packages

Run:

``` bash
sudo apt update

sudo apt install -y \
  libwebkit2gtk-4.1-dev \
  build-essential \
  curl \
  wget \
  file \
  libxdo-dev \
  libgstreamer1.0-dev \
  libgstreamer-plugins-base1.0-dev \
  libssl-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  patchelf \
  pkg-config
```

These are system packages, not JavaScript dependencies.

The two GStreamer development packages are for video thumbnails. At
runtime GStreamer is already required by WebKitGTK. Which video codecs
play and get thumbnails depends on the installed plugins:
`gstreamer1.0-plugins-good` for VP8/VP9, and `gstreamer1.0-libav` for
H.264 and HEVC. Hardware playback decoding needs the VA plugin from
`gstreamer1.0-plugins-bad`; thumbnails always decode in software. Kova works without any of them; affected
videos show a placeholder and offer to open in the default app.
The `.deb` and `.rpm` packages require the base and good plugin sets and
recommend the codec packages (`bundle.linux` in `tauri.conf.json`).

If the application builds but fails at runtime because a shared library
is missing, inspect the actual missing library and install its Ubuntu
runtime package. Do not randomly install unrelated packages.

## 6.2 Rust

Install Rust through rustup:

``` bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

Restart the shell or load the environment:

``` bash
source "$HOME/.cargo/env"
```

Verify:

``` bash
rustc --version
cargo --version
rustup show
```

Use the stable toolchain. Do not pin an old Rust toolchain unless a
verified dependency requires it.

## 6.3 Bun

Install Bun using the official installation instructions for the
machine. Then open a new shell and verify:

``` bash
bun --version
bun --help
```

Bun is the required JavaScript package manager and script runner.

## 6.4 Environment verification

Before scaffolding, verify:

``` bash
rustc --version
cargo --version
bun --version
pkg-config --modversion webkit2gtk-4.1
```

If a command fails, stop and resolve the environment before generating
project code.

------------------------------------------------------------------------

# 7. Exact project scaffolding

## 7.1 Create the Tauri project

From the parent directory where the repository should live:

``` bash
bun create tauri-app
```

Choose the following options in the interactive prompts:

``` text
Project name: kova
Identifier: com.kova.gallery
Frontend language: TypeScript / JavaScript
Package manager: bun
UI template: React
UI flavor: TypeScript
```

If the CLI offers a different identifier format or validates it
differently, use a valid reverse-domain identifier and keep it
consistent in `src-tauri/tauri.conf.json`.

Then:

``` bash
cd kova
bun install
```

Do not manually recreate the Tauri scaffold. Let the official scaffold
generate its initial configuration.

## 7.2 Verify the untouched scaffold

Run:

``` bash
bun tauri dev
```

Expected result:

-   A native desktop window opens.
-   The React starter page renders.
-   No Rust compilation error occurs.
-   No Vite error occurs.
-   Closing the window exits the dev application cleanly.

Do not proceed until this works.

## 7.3 Add shadcn/ui to the existing Vite React project

Run from the project root:

``` bash
bunx --bun shadcn@latest init
```

Follow the CLI prompts. Choose a neutral, restrained preset suitable for
a desktop application. Prefer CSS variables and a semantic token system.
Do not choose a visually loud dashboard preset.

If the CLI cannot detect the project correctly, stop and inspect the
current `vite.config.ts`, TypeScript config files, and `components.json`
requirements. Do not blindly overwrite the Tauri scaffold.

After initialization, inspect:

-   `components.json`
-   `src/index.css` or the stylesheet selected by the CLI
-   `src/lib/utils.ts`
-   TypeScript path aliases
-   Vite alias configuration
-   Installed dependencies

Do not maintain two conflicting global theme files. Consolidate tokens
into `src/styles/theme.css` and import it once from the app entry point.

## 7.4 Add shadcn components as needed

Use `bunx --bun shadcn@latest add` from the repository root.

Initial useful component set:

``` bash
bunx --bun shadcn@latest add button
bunx --bun shadcn@latest add tooltip
bunx --bun shadcn@latest add dropdown-menu
bunx --bun shadcn@latest add context-menu
bunx --bun shadcn@latest add separator
bunx --bun shadcn@latest add scroll-area
bunx --bun shadcn@latest add slider
bunx --bun shadcn@latest add dialog
bunx --bun shadcn@latest add alert-dialog
bunx --bun shadcn@latest add toast
bunx --bun shadcn@latest add sheet
bunx --bun shadcn@latest add command
```

The exact available component names can change with shadcn CLI releases.
If a command is rejected, inspect the current official CLI/component
documentation and use the supported name. Do not hand-write a fake
shadcn component to imitate a missing CLI component.

Only add components when a milestone uses them. Do not install the
entire component catalog.

## 7.5 Add frontend dependencies

Install the core dependencies:

``` bash
bun add lucide-react motion zustand @tanstack/react-query @tanstack/react-virtual
```

Install development/test dependencies:

``` bash
bun add -d vitest @testing-library/react @testing-library/user-event @testing-library/jest-dom jsdom
bun add -d eslint prettier typescript
```

If the scaffold already includes any of these, do not add duplicate
packages. Inspect `package.json` first.

## 7.6 Add Tauri plugins

Use the Tauri CLI's v2 plugin helper when supported by the installed
CLI:

``` bash
bun tauri add dialog
bun tauri add opener
bun tauri add store
```

After each plugin addition:

1.  Inspect `src-tauri/Cargo.toml`.
2.  Inspect `src-tauri/src/lib.rs`.
3.  Inspect the generated capability configuration.
4.  Inspect the plugin's current official v2 documentation.
5.  Confirm the JavaScript package was added if the frontend uses it.
6.  Run `bun tauri dev`.

Do not add a plugin "just in case". The dialog plugin is required for
folder selection. Opener is required for reveal/open-with integration if
its API supports the desired operation. Store is optional; the core may
use a small Rust-managed settings file or SQLite instead. Make one
persistence decision and document it.

## 7.7 Tauri v2 security configuration

-   Keep Tauri v2 capability files restrictive.
-   Grant only the permissions actually required.
-   Do not enable broad filesystem access for the webview.
-   Do not enable shell execution for the frontend.
-   Do not expose arbitrary Rust commands.
-   Validate all incoming paths in Rust.
-   Canonicalize paths before accessing files.
-   Validate file extensions and regular-file status.
-   Ensure custom protocol handlers do not allow path traversal.
-   Use a strict Content Security Policy compatible with the custom
    protocols.
-   Never copy a permissive example from an unrelated Tauri project
    without reviewing it.

## 7.8 Bun scripts

The final `package.json` must expose consistent scripts. Preserve
scripts generated by Tauri where appropriate, but use Bun to run them.

Required script intent:

``` json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "preview": "vite preview",
    "tauri": "tauri",
    "tauri:dev": "tauri dev",
    "tauri:build": "tauri build",
    "typecheck": "tsc -b --pretty",
    "lint": "eslint .",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "test": "vitest run",
    "test:watch": "vitest"
  }
}
```

The exact TypeScript build command must match the generated Vite
TypeScript project. If the scaffold uses a different valid `tsc`
invocation, keep the generated working command and make the script names
consistent.

Run scripts with:

``` bash
bun run dev
bun run build
bun run typecheck
bun run lint
bun run test
bun run tauri:dev
bun run tauri:build
```

Do not run `bun run tauri` if it conflicts with the generated Tauri
script; inspect `package.json` and use the exact defined script.

------------------------------------------------------------------------

# 8. Frontend engineering rules

## 8.1 TypeScript

-   `strict: true`.
-   No `any`.
-   Avoid type assertions unless justified and localized.
-   Prefer discriminated unions for operation states and errors.
-   Backend types must be generated or shared through a verified binding
    strategy.
-   Do not duplicate backend data types by hand in multiple frontend
    files.

## 8.2 Component rules

-   Components should be small and have one responsibility.
-   Feature-specific components live under their feature directory.
-   Shared primitives live under `src/components/shared`.
-   shadcn-generated components live under `src/components/ui`.
-   Do not modify generated shadcn files unless the design requires it;
    prefer variants/wrappers.
-   Do not build one enormous `App.tsx`.
-   Keep data access out of presentational components.
-   Keep keyboard shortcut registration centralized.
-   Do not create a component for every trivial div.

## 8.3 State ownership

Use:

-   React local state for local ephemeral UI state.
-   Zustand for cross-feature UI state such as selected items, active
    view, sidebar visibility, viewer state, and settings draft state.
-   TanStack Query for asynchronous backend queries that benefit from
    caching, invalidation, and request lifecycle.
-   Rust as source of truth for filesystem state and image metadata.

Never store a second authoritative copy of the folder listing in
multiple unrelated stores.

## 8.4 Async behavior

-   All backend calls are asynchronous from the UI perspective.
-   Show immediate interaction feedback.
-   Cancel stale requests where possible.
-   Ignore responses belonging to a folder that is no longer active.
-   Keep scroll position stable when results update.
-   Use explicit loading/error/empty states.
-   Do not block rendering while a large folder is scanned or thumbnails
    are generated.

## 8.5 Accessibility

-   All icon-only buttons require accessible labels.
-   Tooltips are helpful but do not replace accessible names.
-   Keyboard focus must be visible.
-   Menus and dialogs must support keyboard navigation.
-   Do not trap focus incorrectly.
-   Respect reduced motion.
-   Use sufficient contrast in both themes.
-   Provide screen-reader descriptions for image tiles, including
    filename and useful metadata.
-   Do not communicate selection only through color.

------------------------------------------------------------------------

# 9. Backend domain model

The Rust core should use explicit domain types. The following are
conceptual starting points; adapt to idiomatic Rust while keeping the
semantics.

## 9.1 Sort model

``` rust
enum SortKey {
    Name,
    DateTaken,
    Modified,
    Size,
}

enum SortDirection {
    Ascending,
    Descending,
}

struct SortOptions {
    key: SortKey,
    direction: SortDirection,
}
```

Name sorting must be natural: `IMG_2` sorts before `IMG_10`.

Date-taken sorting uses EXIF DateTimeOriginal when available, falling
back to filesystem modified time. Missing values must have deterministic
ordering.

Name sort must never wait for EXIF extraction.

## 9.2 File entry

``` rust
struct FileEntry {
    path: PathBuf,
    name: String,
    size: u64,
    modified_at_ms: u64,
    kind: MediaKind,
}

enum MediaKind {
    Jpeg,
    Png,
    WebP,
    Gif,
    Bmp,
    Tiff,
    // Video (see docs/proposals/video.md)
    Mp4, // .mp4, .m4v
    Mov,
    WebM,
    Mkv,
}
```

Videos are listed with images, but edit, save and rotate refuse them.

Do not send arbitrary platform-specific path objects to the frontend.
Serialize paths as strings at the Tauri boundary and validate them again
when received.

## 9.3 Folder entry

``` rust
struct FolderEntry {
    path: PathBuf,
    name: String,
    image_count: Option<u32>,
}
```

Do not recursively count all descendants. A folder count may be computed
lazily and cached, or remain unknown until computed.

## 9.4 Folder listing

``` rust
struct FolderListing {
    path: PathBuf,
    folders: Vec<FolderEntry>,
    images: Vec<FileEntry>,
}
```

Folders and images are non-recursive direct children.

In All photos view, the listing is recursive. See the `TreeListing` contract in
the All photos proposal (`docs/proposals/all-photos.md`).

## 9.5 Image metadata

``` rust
struct ImageMeta {
    path: PathBuf,
    width: u32,
    height: u32,
    orientation: u8,
    date_taken_ms: Option<i64>,
    duration_ms: Option<u64>, // video only
    codec: Option<String>,    // video only
}
```

Width and height should represent display orientation after EXIF
orientation is applied. For video they are the displayed size after the
stored rotation, `orientation` is 1, and `date_taken_ms` is the recording
date (ignored when 0 or before 1990). Video metadata comes from container
headers only, never from decoding.

## 9.6 Edit operations

``` rust
struct EditOps {
    rotate: Rotation,
    flip_h: bool,
    flip_v: bool,
    crop: Option<NormalizedRect>,
}

enum Rotation {
    Deg0,
    Deg90,
    Deg180,
    Deg270,
}

struct NormalizedRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
```

Crop coordinates are normalized to 0--1 and expressed in the coordinate
space after rotation and flips, matching what the user sees in the
editor.

Operation order is fixed:

1.  Apply EXIF orientation to establish upright source pixels.
2.  Apply user rotation.
3.  Apply horizontal/vertical flips.
4.  Apply crop.
5.  Encode output.
6.  Normalize metadata orientation to 1.

Do not change this order without updating tests and documenting the
reason.

------------------------------------------------------------------------

# 10. Backend API contract

Tauri commands should be thin adapters. The core owns the behavior.

## 10.1 Commands

  -------------------------------------------------------------------------
  Command             Input             Output            Responsibility
  ------------------- ----------------- ----------------- -----------------
  `special_dirs`      none              `SpecialDirs`     Return available
                                                          XDG places

  `list_folder`       path, sort        `FolderListing`   Scan direct
                                                          children and
                                                          begin watching

  `load_metadata`     paths             `ImageMeta[]`     Return
                                                          cached/header
                                                          metadata

  `get_details`       path              `ImageDetails`    Load detailed
                                                          EXIF for viewer

  `set_visible`       paths             none              Prioritize
                                                          thumbnail
                                                          requests

  `apply_edits`       path, ops, mode   `SaveResult`      Safe edit save

  `quick_transform`   paths, op         `SaveResult[]`    Rotate/flip
                                                          selected files

  `trash`             paths             `TrashToken`      Move items to
                                                          Trash

  `restore`           token             restored paths    Restore trashed
                                                          items

  `reveal`            path              none              Reveal in file
                                                          manager

  `open_default`      path              none              Open with default
                                                          app
  -------------------------------------------------------------------------

Every command must validate inputs and return a typed error.

## 10.2 Events

-   `folder-changed`: added, removed, modified entries.
-   `metadata-progress`: completed and total.
-   `thumb-progress`: pending work count.
-   `operation-progress`: optional generic progress for long
    saves/batches.
-   `operation-completed`: optional typed completion event if the
    command lifecycle requires it.

Debounce filesystem events. Initial target: 250ms.

## 10.3 Error model

Define a stable serializable error model. Example categories:

-   `InvalidPath`
-   `NotFound`
-   `PermissionDenied`
-   `UnsupportedFormat`
-   `CorruptImage`
-   `DecodeFailed`
-   `EncodeFailed`
-   `MetadataFailed`
-   `TrashFailed`
-   `RestoreFailed`
-   `SaveFailed`
-   `Cancelled`
-   `Internal`

User-facing messages should be concise and useful. Internal logs may
contain more context, but avoid leaking full paths unnecessarily.

------------------------------------------------------------------------

# 11. Custom image URI protocols

Image bytes must not travel through IPC.

Register asynchronous custom protocols:

## 11.1 Thumbnail protocol

``` text
thumb://localhost/{bucket}/{key}?v={mtime}
```

-   `bucket` is 256 or 512.
-   Choose bucket using tile size × device pixel ratio.
-   `key` is a URL-safe encoding of a file identifier/path.
-   `v` is a cache-busting version based on modification time or content
    version.
-   Response is a thumbnail image.
-   Use immutable cache headers only when URL versioning guarantees
    stale data cannot be reused.

## 11.2 Media protocol

``` text
media://localhost/{key}?v={mtime}
```

-   Stream original bytes for formats the webview handles reliably.
-   TIFF and images over 8,000px on the long edge use an
    orientation-correct decoded rendition.
-   A future P1 path may load full resolution when zoom exceeds 100%.
-   Do not decode a 100MP image synchronously on the protocol handler's
    main execution path.
-   Video is not played through `media://`: WebKitGTK cannot play video
    from a custom URL scheme. See §11.4.

## 11.3 Security requirements

-   Decode the key safely.
-   Canonicalize the path.
-   Reject path traversal.
-   Confirm the resolved path is a regular file.
-   Confirm supported extension and file signature where practical.
-   Do not expose arbitrary file reads through protocol parameters.
-   Do not return filesystem paths in protocol error bodies.
-   Return correct MIME types.
-   Bound memory usage.
-   Handle cancellation and client disconnects.

## 11.4 Local video server

WebKitGTK's media player only loads `http(s)` and `blob` URLs, so video
reaches the webview over a private HTTP server in `src-tauri`
(`docs/proposals/video.md` §4.3):

-   Bound to `127.0.0.1` only, on a port the OS chooses (port 0). Never a
    fixed port, so it cannot collide with ports already in use, such as
    dev servers.
-   Started when a video is first opened or previewed, stopped after 5
    minutes without requests and on exit. Each start has a new port and
    a new random 256-bit token, which is the first path segment of every
    URL. Wrong token or `Host`: empty `404`.
-   `GET`/`HEAD` only; only canonical regular video files, validated in
    `gallery-core` like `media://`; no listings; no paths in errors.
-   Streams `200`/`206` bodies in 256 KiB positioned reads; `416` for an
    unsatisfiable range; never holds a whole file in memory.
-   CSP: `media-src 'self' http://127.0.0.1:*`.

------------------------------------------------------------------------

# 12. Thumbnail pipeline

Pipeline order:

1.  Check in-memory LRU cache.
2.  Check freedesktop thumbnail cache.
3.  Validate cached thumbnail modification metadata.
4.  If cache miss, enqueue a job.
5.  Prioritize visible tiles.
6.  Deduplicate identical in-flight requests.
7.  Drop or deprioritize requests that are no longer visible.
8.  Decode at an appropriate scale.
9.  Apply EXIF orientation.
10. Resize with a high-quality filter.
11. Write thumbnail cache metadata.
12. Return the result to the protocol response.

## 12.1 Cache

-   In-memory encoded image LRU target: approximately 48MB (lowered from
    150MB with approval, 2026-12-04; see `docs/decisions.md`).
-   Reuse freedesktop thumbnail cache where valid.
-   Cache entries are disposable.
-   Deleting the cache must never lose user data.
-   Cache invalidation must respond to file modification.
-   Use modification time and, if necessary, size as cache validation
    inputs.

## 12.2 Queue

-   Bounded worker pool.
-   CPU-heavy work must not run on the UI thread.
-   Queue priority favors visible items.
-   Duplicate requests share a job.
-   Stale work should be cancelled or deprioritized.
-   Avoid unbounded task creation when rapidly scrolling.

## 12.3 Decode

-   JPEG: use scaled decode where supported.
-   Other formats: use the general image library.
-   Apply EXIF orientation before resize.
-   Handle CMYK JPEG, alpha, corrupt files, and very small images.
-   A failed thumbnail must produce a typed failure and a stable
    broken-image placeholder, not a panic.

## 12.4 Video thumbnails

-   Same memory, disk and freedesktop caches as images, then the OS's own
    thumbnail cache where it has one (Windows Shell cache), then decoding.
-   Decoding runs in-process through the OS's video framework
    (`crates/video-frames`): GStreamer on Linux, Media Foundation on
    Windows, AVFoundation on macOS. Never one process per video.
-   A separate video queue (2 workers by default) so video work never
    holds up photo thumbnails; same visible-first ordering and stale-job
    dropping.
-   One keyframe near 10% of the duration (at most 3 s in), scaled in the
    decoder where possible, no audio decoded. One retry at a later
    keyframe if the frame is nearly black.
-   A 5 s timeout per video, and failures remembered per file version.
-   Unsupported codecs give the video placeholder, not an error toast.

------------------------------------------------------------------------

# 13. Folder browsing requirements

## 13.1 Initial folder

First launch:

1.  Resolve XDG Pictures directory.
2.  If unavailable, try `~/Pictures`.
3.  If unavailable, use home directory.

Later launches:

1.  Restore last folder if it exists and is accessible.
2.  Otherwise use the initial-folder fallback chain.
3.  Never silently create a missing Pictures directory unless explicitly
    requested.

## 13.2 Open folder

Supported entry points:

-   Ctrl+O native folder dialog.
-   Sidebar place.
-   Sidebar pinned folder.
-   Sidebar recent folder.
-   Breadcrumb.
-   Double-click folder tile.
-   Drag folder onto window.
-   CLI folder argument.
-   CLI image file argument: open parent folder and open that image in
    viewer.

## 13.3 Listing

Folders view:

-   Non-recursive.
-   Subfolders first.
-   Supported images second.
-   Hidden files excluded in P0.
-   Ignore non-regular files.
-   Handle symlinks safely; do not follow symlink loops.
-   Natural filename sort.
-   Keep selection and scroll position stable on updates when possible.

## 13.3b All photos listing

See `docs/proposals/all-photos.md` and `docs/proposals/all-photos-plan.md`.
The listing is recursive under the open folder only, skips hidden entries,
symlinks, `.nomedia` folders, `node_modules` and `__pycache__`, and is bounded
and cancellable.

## 13.4 Live updates

Watch the active folder.

-   Added file appears within 1 second.
-   Removed file disappears.
-   Modified file thumbnail invalidates.
-   Preserve scroll position.
-   Preserve selection for files that still exist.
-   Debounce noisy event bursts.
-   Do not start a watcher per tile or per image.
-   In All photos view, watch the tree recursively up to 10,000 folders;
    beyond that, live updates are off and the UI says so.

------------------------------------------------------------------------

# 14. Grid requirements

## 14.1 Virtualization

Use `@tanstack/react-virtual`.

-   Render only visible rows plus overscan.
-   Target fewer than 300 mounted image elements.
-   Grid should support 5,000+ items.
-   Fixed tile geometry prevents layout shift.
-   Overscan target: 2 rows.
-   Recalculate columns on resize and thumbnail-size change.
-   Avoid rerendering every tile when selection changes.

## 14.2 Tile sizing

-   Slider range: 96--400px.
-   Keyboard: Ctrl+= and Ctrl+-.
-   Optional Ctrl+scroll.
-   Keep item under cursor/focus anchored when resizing.
-   Square crop by default.
-   Grid gap 4px by default, configurable 0--12px.

## 14.3 Selection

-   Click selects.
-   Ctrl-click toggles.
-   Shift-click selects range.
-   Ctrl+A selects all.
-   Arrow keys move focus.
-   Shift+arrow extends selection.
-   Esc clears selection.
-   Selection count appears in status line.
-   Context menu acts on the correct clicked item/selection.

## 14.4 Context menu

P0:

-   Open.
-   Edit.
-   Rotate left.
-   Rotate right.
-   Copy path.
-   Show in Files.
-   Move to Trash.

P1:

-   Rename.
-   Copy image.
-   Open with default application.

------------------------------------------------------------------------

# 15. Viewer requirements

-   Enter, Space, or double-click opens.
-   Esc or Backspace closes.
-   Fit to window by default.
-   Zoom range: 10%--800%.
-   Scroll wheel and Ctrl+scroll zoom.
-   Trackpad pinch zoom where supported.
-   Plus/minus zoom.
-   Double-click toggles fit and 100%.
-   0 resets fit.
-   Zoom anchors at pointer.
-   Drag pans while zoomed.
-   Left/right and Page Up/Page Down navigate.
-   No wraparound at ends.
-   Preload two neighbors in each direction.
-   Correct EXIF orientation in grid, viewer, and editor.
-   Info panel toggled with I.

Info panel fields:

-   Filename.
-   Dimensions.
-   File size.
-   Date taken.
-   Camera make/model.
-   Lens.
-   Focal length.
-   Aperture.
-   Shutter speed.
-   ISO.
-   Full path with copy action.

Delete:

-   Move to Trash.
-   Advance to next image when possible.
-   Show Undo for 6 seconds.
-   Do not permanently delete.

------------------------------------------------------------------------

# 16. Editing and safe saving

## 16.1 Edit state

Edit state is in-memory until the user saves.

-   Rotate: 0, 90, 180, 270.
-   Flip horizontal.
-   Flip vertical.
-   Optional crop rectangle.
-   Undo/redo history within the current edit session.
-   Reset returns to original source orientation and no user transforms.

## 16.2 Crop geometry

-   Store normalized crop rectangle.
-   Crop rectangle is defined in the rotated/flipped visual coordinate
    space.
-   Clamp crop to image bounds.
-   Reject zero/negative dimensions.
-   Convert normalized coordinates to integer pixel bounds at save time.
-   Define rounding behavior and test it.
-   Do not allow a crop that produces zero pixels.

## 16.3 Save as copy

-   Output next to source.
-   Filename: `name-edited.ext`.
-   If it exists, use `name-edited-2.ext`, then `-3`, etc.
-   Never overwrite an existing copy.
-   Write to a temporary file first.
-   Flush/sync as appropriate.
-   Atomically rename temp file to final destination where supported.
-   Preserve source unchanged.

## 16.4 Save replacing original

Required safety sequence:

1.  Validate source and requested edit.
2.  Create temporary output in the same directory.
3.  Encode output fully.
4.  Flush and close output.
5.  Validate temporary output can be opened.
6.  Move original to freedesktop Trash using a recoverable operation.
7.  Rename temporary output to the original path.
8.  If step 7 fails, attempt to restore original from Trash.
9.  Clean up temporary artifacts.
10. Return a restore token and result.

Do not claim perfect atomicity across Trash and filesystem operations
unless the implementation proves it. Document the failure modes and test
injected failures.

## 16.5 JPEG lossless fast path

If edit consists only of rotation and/or flips:

-   Use libjpeg-turbo lossless transform support if the chosen Rust
    integration exposes the required operation safely.
-   If MCU alignment prevents a perfect transform, fall back to
    re-encode at quality 95.
-   Do not silently crop edge pixels to achieve a lossless transform
    unless explicitly documented and accepted.
-   Four 90-degree rotations should return identical decoded pixels for
    the supported lossless fixture cases.

## 16.6 Output encoding

-   Preserve input format.
-   JPEG quality 92 for normal edit saves.
-   JPEG fallback quality 95 for non-MCU-aligned lossless-transform
    fallback.
-   PNG lossless.
-   WebP preserves lossless source as lossless; otherwise quality 90.
-   TIFF lossless.

## 16.7 Metadata

Preserve where possible:

-   EXIF.
-   ICC profile.
-   XMP.

After baking orientation into pixels:

-   Set EXIF Orientation to 1.
-   Do not leave stale orientation that rotates the image a second time.
-   Preserve date taken and camera metadata.
-   P1: update pixel-dimension tags and remove stale embedded thumbnail.

Metadata preservation must be tested with actual fixtures. If a library
cannot safely preserve a segment, document the limitation rather than
pretending it is preserved.

## 16.8 Quick rotate

Quick rotate from grid/viewer/context menu:

-   R rotates clockwise.
-   Shift+R rotates counter-clockwise.
-   Supports multiple selected images.
-   Shows progress for batch operations.
-   Shows Undo.
-   Must use the same safe transformation and backup strategy as normal
    edits.
-   Do not mutate originals without a recoverable backup.
-   If batch operation partially fails, report per-file outcomes and
    allow recovery of successful operations.

------------------------------------------------------------------------

# 17. Trash and undo

-   Use freedesktop Trash semantics.
-   Do not permanently delete in v1.
-   Trash supports one or many files.
-   Undo restores original locations where possible.
-   Handle name collisions during restore.
-   A restore token must be opaque and validated by Rust.
-   Do not trust a token supplied by an arbitrary frontend caller
    without checking it against known operation state.
-   Undo toast target: 6 seconds.
-   If the original parent folder no longer exists, explain the restore
    destination/failure clearly.
-   Test move-to-trash and restore round trips.

------------------------------------------------------------------------

# 18. Persistence and settings

Persist:

-   Last folder.
-   Pinned folders.
-   Recent folders (last 5).
-   Thumbnail size.
-   Grid layout.
-   Sort key and direction.
-   Theme mode: system/light/dark.
-   Hidden entries remain excluded (the show-hidden preference was removed 2026-12-09).
-   Default save action.
-   JPEG quality.
-   Window size and position where reliable.

Do not persist:

-   Temporary edit state after app closes.
-   Full thumbnail image bytes in settings.
-   Arbitrary file contents.

Choose one settings persistence implementation and document it. Do not
split settings across several plugins and hand-written JSON files
without a clear reason.

------------------------------------------------------------------------

# 19. Keyboard shortcuts

  -----------------------------------------------------------------------
  Key               Grid              Viewer            Edit
  ----------------- ----------------- ----------------- -----------------
  Enter / Space     Open focused      ---               Save
                    image                               

  Esc               Clear selection   Back to grid      Cancel edit

  Left / Right      Move focus        Previous / next   Nudge crop

  Up / Down         Move focus        ---               Nudge crop

  Shift + arrows    Extend selection  ---               Nudge by 10px

  E                 Edit focused      Edit              ---

  R                 Rotate right      Rotate right      Rotate right

  Shift + R         Rotate left       Rotate left       Rotate left

  H                 ---               ---               Flip horizontal

  V                 ---               ---               Flip vertical

  I                 ---               Toggle info       ---

  Delete            Trash selection   Trash image       ---

  Ctrl+Z            Undo last file    Undo last file    Undo edit step
                    action            action            

  Ctrl+Shift+Z      Redo              Redo              Redo edit step

  Ctrl+=            Larger thumbnails Zoom in           ---

  Ctrl+-            Smaller           Zoom out          ---
                    thumbnails                          

  0                 ---               Fit image         ---

  Ctrl+O            Open folder       Same              Same

  Ctrl+B            Toggle sidebar    Same              Same

  Ctrl+,            Settings          Same              Same

  Alt+Left          Back              ---               ---

  Alt+Right         Forward           ---               ---

  Alt+Up            Parent folder     ---               ---
  -----------------------------------------------------------------------

Shortcut conflicts with text inputs and native window manager shortcuts
must be considered. Do not intercept shortcuts while typing in a text
field unless explicitly required.

------------------------------------------------------------------------

# 20. Performance budgets

Performance is a product requirement, not a later optimization.

  Metric                                                            Target
  ----------------------------------------------- ------------------------
  Cached folder launch to first tiles                              \<700ms
  5,000 images: placeholders visible                               \<300ms
  Metadata for 5,000 images, cold                                     \<3s
  Metadata for 5,000 images, cached                                \<200ms
  Cold thumbnail throughput, 12MP JPEG, 8 cores                   \>=150/s
  Cached thumbnail visible after scroll                             \<50ms
  Fast-scroll 10s trace                                       60fps target
  Frame time during fast-scroll                     no frame \>32ms target
  Viewer next image with preload                                   \<100ms
  Crop/save 24MP JPEG                                        \<1.5s target
  Memory after browsing 5,000 images                    \<400MB RSS target

These are measured targets, not claims. Record machine details and test
conditions in `docs/perf.md`.

## 20.1 Performance gate

M1 is a hard gate.

If the WebKitGTK virtual grid cannot approach the performance targets:

1.  Stop.
2.  Record the measurements.
3.  Identify the bottleneck.
4.  Propose the smallest technical correction.
5.  Do not proceed to viewer/editor work until the human approves the
    plan.

Do not hide poor performance by reducing the stress folder size or
changing the benchmark without documenting it.

------------------------------------------------------------------------

# 21. Milestone plan and agent task boundaries

Each milestone should be broken into small tasks. An agent should
normally receive one task at a time.

## M0 --- Scaffold and visual shell

### Goal

Create a clean, working Tauri + React + TypeScript + Bun application
with shadcn/ui and a polished static shell.

### Tasks

**M0.1 --- Environment and scaffold** - Verify Ubuntu prerequisites. -
Verify Rust and Bun. - Run `bun create tauri-app`. - Select React +
TypeScript + Bun. - Confirm `bun tauri dev` works. - Commit scaffold.

**M0.2 --- shadcn and styling** - Initialize shadcn/ui. - Configure
Tailwind v4. - Configure `@/` alias in TypeScript and Vite. - Create
semantic theme tokens. - Implement light/dark themes. - Add only
required shadcn components. - Confirm build and app launch.

**M0.3 --- App shell** - Implement header bar. - Implement sidebar. -
Implement main content region. - Implement status bar. - Use realistic
static placeholder content only for this milestone. - Ensure all buttons
have labels and sensible disabled states. - No fake filesystem behavior.

**M0.4 --- Engineering baseline** - ESLint. - Prettier. - Vitest. -
Typecheck script. - Rust formatting/lint/test commands. - `AGENTS.md`. -
CI workflow.

### M0 acceptance

-   `bun install` succeeds.
-   `bun tauri dev` opens the desktop app.
-   `bun run build` succeeds.
-   `bun run typecheck` succeeds.
-   `bun run lint` succeeds.
-   `bun run test` succeeds.
-   Rust `cargo fmt --check`,
    `cargo clippy --all-targets -- -D warnings`, and `cargo test`
    succeed.
-   Light/dark mode works.
-   Shell looks intentional at common window sizes.
-   No filesystem operations exist yet.

### M0 stop condition

Stop and report. Do not start M1 until the human approves.

## M1 --- Core scanning, thumbnails, and virtualized grid

### Goal

Build the core folder browser and prove the most important performance
assumption.

### Tasks

**M1.1 --- Rust workspace** - Create Cargo workspace. - Create
`gallery-core`. - Define errors and domain models. - Add unit test
structure. - Confirm crate builds without Tauri dependency.

**M1.2 --- Folder scanning** - Resolve special XDG directories. - Scan
direct children. - Filter supported image extensions. - Natural sort. -
Return typed folder listing. - Add temp-directory tests.

**M1.3 --- Metadata** - Read image dimensions from headers where
possible. - Read EXIF orientation. - Read date taken. - Cache metadata
in SQLite. - Ensure name sort does not wait on EXIF. - Add fixtures for
orientations 1--8.

**M1.4 --- Thumbnail pipeline** - Add decoder. - Add resize. - Add
bounded worker queue. - Add in-memory LRU. - Add freedesktop cache
integration. - Prioritize visible items. - Deduplicate work. - Add
corrupt-file handling.

**M1.5 --- Tauri integration** - Add typed folder commands. - Add
asynchronous `thumb://` protocol. - Add progress events. - Validate
paths. - Keep image bytes out of IPC.

**M1.6 --- Frontend grid** - Connect folder listing. - Implement virtual
rows. - Implement tile placeholders. - Load thumbnail URLs. - Implement
tile sizing. - Implement sorting. - Implement selection and focus. -
Implement folder navigation.

**M1.7 --- Folder watcher** - Watch active folder. - Debounce events. -
Update listing. - Invalidate modified thumbnails. - Preserve scroll and
selection where possible.

**M1.8 --- Stress testing** - Create script to generate 5,000 images. -
Test cold cache and warm cache. - Record scrolling and memory
measurements. - Test Wayland and X11.

### M1 acceptance

-   5,000 image folder opens.
-   Placeholders appear under 300ms target.
-   Virtualization keeps mounted images under approximately 300.
-   Cold scrolling does not freeze.
-   Cached scrolling approaches 60fps target.
-   Folder changes appear within 1 second.
-   Natural sort is correct.
-   EXIF orientations 1--8 display correctly.
-   Corrupt image does not crash app.
-   `docs/perf.md` contains actual measurements.

### M1 stop condition

Stop and report performance measurements. Do not begin M2 without
approval.

## M2 --- Viewer

-   Implement `media://` protocol.
-   Open/close viewer.
-   Preserve grid state.
-   Implement fit/zoom/pan.
-   Implement previous/next.
-   Preload neighbors.
-   Implement EXIF info panel.
-   Implement trash and undo.
-   Test 100MP image.
-   Test missing/deleted file while open.

Stop after acceptance tests.

## M3 --- Editing

-   Define edit operation algebra.
-   Implement crop geometry.
-   Implement preview transforms.
-   Implement undo/redo.
-   Implement Save as copy.
-   Implement safe replace save.
-   Implement metadata preservation.
-   Implement JPEG lossless path if feasible.
-   Implement quick rotate.
-   Add injected failure tests.
-   Verify process termination during save leaves original recoverable.

Stop after acceptance tests.

## M4 --- Polish

-   Complete context menus.
-   Complete keyboard shortcuts.
-   Add settings.
-   Add empty/error states.
-   Add window-state persistence.
-   Add reduced motion.
-   Add P1 items in this order:
    1.  Justified layout.
    2.  Filename filter.
    3.  Filmstrip.
    4.  Fullscreen.
    5.  Rename.
    6.  Animated GIF playback.
-   Complete QA on Wayland and X11.

## M5 --- Release

-   App icon.
-   `.desktop` file.
-   MIME associations.
-   `.deb`.
-   AppImage.
-   README.
-   Screenshots.
-   LICENSE.
-   Fresh Ubuntu 24.04 installation test.
-   "Open with" file integration.
-   Release checklist.

------------------------------------------------------------------------

# 22. Testing strategy

## 22.1 Rust tests

Most correctness belongs in `gallery-core`.

Required tests:

-   Natural sort (`IMG_2` before `IMG_10`).
-   Date-taken fallback.
-   Missing EXIF.
-   EXIF orientations 1--8.
-   Corrupt image typed error.
-   CMYK JPEG.
-   PNG alpha.
-   Small and huge image dimensions.
-   Crop coordinate mapping.
-   Rotation algebra.
-   Flip algebra.
-   Four rotations identity.
-   Lossless JPEG transform pixel equivalence where supported.
-   Non-MCU-aligned fallback.
-   Metadata carry-over.
-   Orientation rewritten to 1.
-   Freedesktop thumbnail cache naming and validity.
-   Trash/restore round trip.
-   Save failure injection.
-   Original remains intact after failed save.
-   No leftover temporary files after recoverable failure.

Tests must use temporary directories.

## 22.2 Frontend tests

Use Vitest and React Testing Library for:

-   Selection reducer.
-   Range selection.
-   Keyboard shortcut mapping.
-   Grid column calculation.
-   Virtual row behavior where testable.
-   Crop geometry.
-   URL builder.
-   Sort option presentation.
-   Empty/loading/error states.
-   Dialog interactions.

Do not test implementation details that are not user-visible.

## 22.3 Manual QA

-   GNOME Wayland.
-   GNOME X11.
-   100%, 125%, 200% display scaling.
-   Light and dark mode.
-   Theme change while app is open.
-   10,000-image folder.
-   Empty folder.
-   No-read-permission folder.
-   External rename/delete while viewing.
-   100MP image.
-   16px image.
-   PNG alpha.
-   CMYK JPEG.
-   Animated GIF.
-   Corrupt file.
-   Paths with spaces.
-   Unicode and emoji filenames.
-   Save, Save as copy, Undo, restore.
-   Keyboard-only navigation.
-   Screen reader smoke test.
-   Reduced-motion setting.

------------------------------------------------------------------------

# 23. CI and quality gates

CI should run on Ubuntu.

Required checks:

``` bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test

bun install --frozen-lockfile
bun run typecheck
bun run lint
bun run test
bun run build
```

If the repository's Bun version uses a different lockfile/frozen flag,
verify it and document the exact supported command. Never regenerate the
lockfile silently in CI.

For Tauri packaging, install the Linux system dependencies in the CI
runner and run a release build as a separate job.

Do not make CI depend on a user's local image folder or desktop session.

------------------------------------------------------------------------

# 24. Security and user-data safety

This application operates on user files. Safety is a core product
feature.

-   Frontend does not receive arbitrary filesystem access.
-   Backend validates every path.
-   Paths are canonicalized.
-   Symlink behavior is explicit.
-   Recursive scans happen only in All photos view, only under the open
    folder, for the empty-folder visibility filter approved on 2026-12-09 under that same
    open folder, or for photo search, only under folders the user enabled for
    search. They never follow symlinks, and are bounded and cancellable.
-   Photo search downloads its model only after the user opts in; indexing
    and queries run offline and never upload photos or queries.
-   No network calls in core browsing. Network calls happen only for
    connected cloud accounts, only over HTTPS to that provider's API, and
    never for local folders.
-   No telemetry by default.
-   No background upload.
-   No silent permanent deletion.
-   All edits preview before save.
-   Save replacement keeps a recoverable original.
-   Save as copy never overwrites an existing file.
-   Temporary files are created in the same filesystem/directory where
    atomic rename is required.
-   Errors are surfaced clearly.
-   Tests use temporary directories.
-   Never run destructive tests on real user folders.

Before release, review Tauri capabilities and CSP manually.

------------------------------------------------------------------------

# 25. Documentation requirements

## `AGENTS.md`

Must contain:

-   Product summary.
-   Architecture boundaries.
-   Bun-only JavaScript package manager rule.
-   Required commands.
-   TypeScript rules.
-   Rust rules.
-   File safety rules.
-   Testing rules.
-   Milestone workflow.
-   "Do not proceed past M1 without approval" gate while M1 is active.

## `docs/decisions.md`

Record:

-   Date.
-   Decision.
-   Context.
-   Alternatives considered.
-   Consequences.

Examples:

-   Settings storage choice.
-   Metadata cache schema.
-   Image decoder choice.
-   Tauri protocol key format.
-   Save/Trash recovery approach.
-   Window decoration approach.

## `docs/perf.md`

Record:

-   Machine CPU.
-   RAM.
-   GPU.
-   Ubuntu version.
-   GNOME version.
-   Wayland or X11.
-   WebKitGTK version.
-   Build mode.
-   Folder fixture details.
-   Cache state.
-   Measurements.
-   Known bottlenecks.

## `docs/qa.md`

Maintain a checkbox list for manual QA. Do not check an item until it
has actually been tested.

------------------------------------------------------------------------

# 26. Initial visual prototype specification

The first visible version should look like a real application even
before filesystem integration is complete.

Use a static prototype only in M0. It must not pretend to have working
file operations.

## 26.1 Initial window

Recommended default size: approximately 1280×820.

Layout:

-   52px header.
-   240px sidebar.
-   Main gallery fills remaining space.
-   Optional 28px status line.

## 26.2 Header

-   Sidebar toggle icon.
-   Back and forward buttons (disabled in static prototype).
-   Breadcrumb: `Pictures / Inspiration`.
-   Search/filter affordance (disabled until P1).
-   Sort dropdown.
-   Thumbnail size slider.
-   Window controls.

## 26.3 Sidebar

-   Places: Pictures, Screenshots, Home, Desktop, Downloads.
-   Pinned: Design References, Renders.
-   Recent: Downloads, Inspiration, Screenshots.
-   Clear section labels.
-   Selected row has subtle background/accent.
-   No excessive separators.

## 26.4 Grid prototype

Use a curated set of local development fixture images or generated
placeholders. Do not hotlink remote images in the shipping app.

-   Mixed image content.
-   Square tile crop.
-   4px gaps.
-   Filename on hover.
-   Selection ring.
-   Folder tiles first.
-   Responsive columns.
-   Proper empty state.

If fixture images are not available, create simple local SVG
placeholders for development only, clearly labeled as fixtures. Do not
ship placeholder art as real gallery content.

## 26.5 Theme

Light: - Warm/neutral near-white canvas. - Quiet gray sidebar. - Dark
readable text. - One blue accent.

Dark: - Near-black/charcoal canvas. - Slightly lighter sidebar. - Soft
white text. - Same accent.

Avoid pure black/white extremes unless needed for image backgrounds.

## 26.6 Prototype acceptance

-   Looks polished at 1280×820 and 1024×700.
-   Sidebar can collapse.
-   Light/dark switch works.
-   Grid responds to window resize.
-   No horizontal overflow.
-   Buttons have tooltips/labels.
-   Keyboard focus is visible.
-   No fake backend behavior.
-   No console errors.

------------------------------------------------------------------------

# 27. Agent task prompt template

Use this prompt when assigning a task to a small coding agent:

``` text
You are implementing Kova, a folder-first Linux image gallery.

Before changing anything:
1. Read AGENTS.md completely.
2. Read the relevant sections of docs/implementation-spec.md.
3. Inspect the current repository and git status.
4. Identify the exact task and its acceptance criteria.

Rules:
- Implement ONLY the assigned task.
- Do not start another milestone.
- Use Bun for all JavaScript package operations and scripts.
- Use Cargo for Rust.
- Do not use Tauri v1 APIs.
- Keep filesystem/image logic in gallery-core.
- Keep image bytes out of IPC.
- Do not expose filesystem access to the frontend.
- Never risk user files.
- Do not invent APIs; inspect installed-version documentation.
- Do not add dependencies without a clear reason.
- Do not leave fake controls or unimplemented placeholders unless the task explicitly asks for a static prototype.

Before finishing:
1. Run relevant tests.
2. Run formatting, lint, typecheck, and build checks applicable to the task.
3. Inspect the diff.
4. Report files changed.
5. Report commands run and their actual results.
6. Report limitations and unresolved questions.
7. Stop.

Assigned task:
[PASTE ONE TASK HERE]

Acceptance criteria:
[PASTE THE CRITERIA HERE]
```

## 27.1 Agent completion report template

``` text
Task:
Status: COMPLETE / BLOCKED / PARTIAL

Implemented:
- ...

Files changed:
- ...

Commands run:
- command — PASS/FAIL
- command — PASS/FAIL

Tests:
- ...

Known limitations:
- ...

Decisions made:
- ...

Next task:
- ...

Did you cross the assigned milestone boundary?
- NO (expected)
```

------------------------------------------------------------------------

# 28. Open decisions

These decisions must be made before the relevant milestone, not guessed
by an agent.

1.  License: MIT or GPL-3.0.
2.  Final product name: Kova pending trademark/repository/domain
    checks.
3.  Default edit action: replace with recoverable original in Trash, or
    Save as copy.
4.  Settings storage: Rust-managed config, Tauri Store, or SQLite.
5.  Custom versus native title bar: native reliability takes precedence
    if custom decorations create GNOME issues.
6.  Exact JPEG lossless-transform Rust integration.
7.  Whether folder image counts are computed eagerly, lazily, or left
    unknown.
8.  Whether symlinked folders are navigable.
9.  How to handle filename collisions when restoring from Trash.
10. Whether thumbnail cache uses only freedesktop cache or a private
    cache plus freedesktop interoperability.

Agents must not make irreversible product decisions without recording
them in `docs/decisions.md`.

------------------------------------------------------------------------

# 29. Roadmap after v1

Order: reach first, then smarter browsing.

Platforms: - macOS. - Windows. - Flathub.

Formats: - HEIC/HEIF. - AVIF. - RAW previews. - SVG thumbnails. - Video:
a custom player bar.

Browsing: - Favorites. - GPS map
view. - Slideshow. - Side-by-side compare.

Smart features: - Offline semantic search (approved 2026-12-07; see
`docs/proposals/local-retrieval/`). -
Duplicate/similar image finder using perceptual hashes.

Editing: - Straighten. - Exposure/contrast/saturation. - Batch rename. -
Resize/export.

These are future ideas only. Do not implement them in v1.

------------------------------------------------------------------------

# 30. Final instruction to the implementation agent

Build Kova as a reliable desktop application, not as a web mockup
wrapped in a native window.

The quality bar is:

-   The first screen feels considered and beautiful.
-   Folder browsing is immediate.
-   Scrolling stays smooth.
-   Keyboard interaction is complete.
-   Images display correctly regardless of EXIF orientation.
-   Editing is predictable and recoverable.
-   The user's filesystem remains the source of truth.
-   The app never risks user files for convenience.
-   The Rust core remains independent of Tauri.
-   Every milestone is tested before the next begins.

Start with M0. Complete its acceptance criteria. Stop and report. Do not
rush ahead.
