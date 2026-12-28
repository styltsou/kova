# Kova

A fast, folder-first image gallery for Linux. Kova opens ordinary image folders directly; the
filesystem remains the library. No import workflow or photo-library database is required.

Linux is the first development and release target, with hands-on testing on Ubuntu. Windows and
macOS releases are planned; their native integrations still need implementation and validation.

This repository is at the end of **M3** (browsing, viewer, and editing): the desktop app opens real folders, scans them,
reads image metadata, generates and caches thumbnails, renders them in a virtualized grid,
and keeps the view live with a folder watcher. A viewer opens originals (fit, zoom, pan, previous/next, info panel with EXIF details), photos can be
moved to the Trash with undo, and an editor crops, rotates and flips with safe saving (as a copy or
over the original, which goes to the Trash). RAW is not supported. Video support exists but is left out of
the default build (see "Video support").

## Stack

- Tauri 2 (Rust)
- React 19 + TypeScript (strict)
- Vite + Bun
- Tailwind CSS v4 + shadcn/ui
- Zustand, TanStack Query, TanStack Virtual, Motion
- Vitest + React Testing Library

## Prerequisites

- Ubuntu 24.04+ with the Tauri Linux dependencies installed
  (`libwebkit2gtk-4.1-dev`, `build-essential`, `librsvg2-dev`, etc.)
- Rust stable
- Bun
- A GNOME/Wayland or X11 desktop session for the native window

## Commands

```bash
bun install
bun run dev            # browser-only Vite development
bun run tauri:dev      # native Tauri window
bun run build          # typecheck + production frontend build
bun run typecheck
bun run lint
bun run test
bun run tauri:build
```

Use only `bun`, `bunx`, and `bun run` for JavaScript/TypeScript tooling.

## Builds

| Goal | Command | Cargo profile |
| --- | --- | --- |
| Try the app while working on it | `bun run tauri:dev` | dev: unoptimized, no debug info |
| The same with videos | `bun run tauri:dev:video` | dev |
| Run every required check once | `bun run check` | dev |
| Install for daily use | `bun run install:local` | release: optimized, no LTO |
| Free disk space | `bun run clean` | removes all build output |

`.cargo/config.toml` limits Cargo to 4 parallel jobs so builds do not exhaust memory. Run
`bun run clean` when `target/` grows large; the next build then starts from scratch.

## Video support

Videos are off by default (decided 2026-12-28) while folders with many videos can still make Kova
lag or freeze. A build without them treats video files like any other file it does not show, has no
video settings, and neither links to nor asks for GStreamer itself (WebKitGTK still brings its own).

The switch is one Cargo feature, `video`. `src-tauri/tauri.video.conf.json` turns it on and adds the
packages it needs, so use the scripts rather than the feature on its own:

```bash
bun run tauri:dev:video
bun run tauri:build:video
bun run install:local -- --video
cargo test --workspace --features video   # the video tests; the checks run with and without
```

A build with videos needs the GStreamer development packages (`libgstreamer1.0-dev`,
`libgstreamer-plugins-base1.0-dev`). To make videos the default again, move the contents of
`tauri.video.conf.json` into `tauri.conf.json`.

## Install locally

```bash
bun run install:local                  # release build + install for the current user
bun run install:local -- --video       # the same, with video support
bun run install:local -- --skip-build  # reinstall the last build
bun run uninstall:local                # remove it again
```

Installs `~/.local/bin/kova`, a `kova.desktop` launcher, and the icon set (source of truth:
`assets/icon/kova.svg`) under `~/.local/share`. No sudo. Set `PREFIX` to change the location.
Kova's caches in `~/.cache/kova` are left alone on uninstall. Existing caches from before the
rename are also left alone; Kova rebuilds its cache in the new location.
Kova uses a new application identifier and settings key; preferences from the previous identity
are not migrated. Installing Kova does not remove an existing Folio launcher or executable.

## Structure

```text
crates/gallery-core/       # Tauri-independent scanning, metadata, thumbnails, watcher
src/                       # React frontend
├── app/                   # shell, header, sidebar, status bar
├── components/
│   ├── shared/            # small cross-feature components
│   └── ui/                # shadcn/ui generated primitives
├── features/grid/         # virtualized gallery, folder/image tiles, layout math
├── hooks/                 # backend queries, progress events, measurement, shortcuts
├── lib/                   # bindings, URL helpers, sorting, theme, formatting
├── stores/                # persisted UI and interaction state
├── styles/theme.css       # single shadcn/Tailwind theme source
├── test/                  # Vitest setup
└── types/                 # shared frontend types

src-tauri/                 # thin Tauri shell: commands, events, protocols, state
scripts/                   # stress-folder generator
```

Image bytes never cross Tauri IPC: thumbnails are served by the custom `thumb://` protocol,
and all scanning, metadata, and thumbnail work lives in `gallery-core`.

## Documentation

- `Kova_Implementation_Blueprint_v2.md` — product and architecture source of truth
- `AGENTS.md` — working rules for agents
- `docs/progress.md` — live milestone handoff and validation log
- `docs/decisions.md` — decisions made during implementation
- `docs/perf.md` — measured M1 performance and methodology
