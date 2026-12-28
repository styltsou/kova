# Kova — Agent Guide

Kova is a fast, folder-first image gallery for Linux. The filesystem is the library; Kova
does not import photos into a database. Read `Kova_Implementation_Blueprint_v2.md` before
making product or architecture changes. The blueprint is the source of truth.

## Platform direction

Linux is the first development and release target; the human uses Ubuntu and can test there.
Windows and macOS releases are planned. Record platform-specific implementations and porting gaps
explicitly so Linux-first work can be carried forward. The native GTK pinch handler is Linux-only, and so is `src-tauri/src/webkit_env.rs` (WebKitGTK
environment settings, set before Tauri starts);
Windows and macOS need equivalent webview zoom prevention and gesture routing before release.
See `docs/progress.md` for the platform follow-up checklist.

## Current milestone

**M1, M2 and M3 are complete. Do not begin M4 (polish) without explicit human approval.** The
human is collecting UI/UX issues from a hands-on review and will request a polish pass.

The **All photos** feature (`docs/proposals/all-photos-plan.md`) was approved on 2026-12-02 and is
being built task by task. M4 polish still needs explicit approval.

**Video support** (`docs/proposals/video.md`, plan in `docs/proposals/video-plan.md`) was approved
on 2026-12-03 for Linux, Windows and macOS. Build it task by task, and stop at the playback gate
after wave 2 until the human has checked playback on Linux. Since 2026-12-28 it is behind the Cargo
feature `video`, **off by default** (README, "Video support"): folders with many videos can still lag
or freeze. Keep both builds passing; do not turn it on by default without approval.

**Local photo search** (`docs/proposals/local-retrieval/`) was approved on 2026-12-07. Build it task
by task, starting with T1 (inference feasibility). T1 is a gate: no catalog, indexing or UI work
until its results have been reviewed by the human. T1 was reviewed on
2026-12-07: interchangeable models, SigLIP 2 base first (`t1-results.md`, PRD §2.2). T2 (index
feasibility) was approved on 2026-12-07. T3 (catalog, searchable folders, reconciliation in
`gallery-core/src/retrieval/`) was approved on 2026-12-07. T4 (model installer, runtime and
background worker; new crate `crates/search-model`) was approved on 2026-12-07. T5 (search API and
action integration) was approved on 2026-12-07. T6 (search, setup and settings UI; placement, entry,
Escape order and setup dialog decided on 2026-12-07) is done (`t6-results.md`) and waits at its
gate: the human reviews it in the native Linux window before T7. Model switching and EmbeddingGemma
2 (`model-switching-plan.md`) were approved on 2026-12-10 and S1–S3 are built; S4 is a gate: the
human switches models in the native Linux window.

**Cloud storage** (`docs/proposals/cloud/cloud-storage.md`) was approved on 2026-12-09, starting
with Dropbox and read-only browsing. It is built in the `cloud` worktree on a local branch. Build it
task by task. T1 (Dropbox sign-in, new crate `crates/cloud`) is a gate: no browsing work until the
human has connected a real account in the native Linux window.

**Color palettes and color search** (`docs/proposals/color/color.md`) were approved on 2026-12-12.
Palettes are file metadata for every photo, not tied to AI Search. Build it task by task. T1 (palette
extraction in `gallery-core/src/color/`, benchmark and evaluation report) is a gate: no caching,
info panel or search work until the human has reviewed the palettes and timings. T1 was reviewed on
2026-12-12: nearest-pixel snapping, the other defaults kept (`t1-results.md`). T2 (palette cache,
thumbnail worker and indexer writing it, move carry-over, one-photo command) was approved on
2026-12-12 and is done (`t2-results.md`). The work is split in two parts (decided 2026-12-12):
part 1, palettes (T1–T3), is finished and reviewed in the native Linux window before part 2, color
search (T4–T5), starts. T3 (info panel swatches as circles; video palettes, removed again
on 2026-12-23) was approved on 2026-12-12 and is built (`t3-results.md`); it waits for the human's check in the native Linux
window before part 2. Part 2 was started on 2026-12-12: T4 (color search in Rust, commands
`color_search` and `cancel_color_search`) is built (`t4-results.md`). T5 (hex codes typed in the search
field become pills; words and colors combine; Ctrl+F opens the field without AI Search) was
approved on 2026-12-12 and is built (`t5-results.md`); it waits for the human's check in the native
Linux window. T6 (color search, round 2: matching by the share of the photo a color covers,
a small area for hex codes, broad names, words order and colors filter; then keyboard rules for
the search field, pills and results; `t6-design.md`) was approved on 2026-12-20. T6a (matching) is
built (`t6-results.md`); its gate passed on 2026-12-20 (numbers settled; color names cut to the nine
basic colors). T6b (keyboard rules) is built and waits for the human's check of T6 in the native Linux
window.

**Video search** (`docs/proposals/video-search/video-search.md`) is proposed. Only its V1, the quality
and cost test in `spikes/video-search/`, was approved, on 2026-12-23. V1 is a gate: no index, search or
UI work until the human has reviewed its results.

M3 delivered: the edit algebra and crop geometry, edit mode (crop, rotate, flip, aspect presets,
undo/redo), Save and Save as copy, quick rotate, safe replace-saving through the Trash, metadata
preservation, and Rust-issued undo tokens. See `docs/decisions.md` for the deliberate deviations
(no lossless JPEG transform, lossless-only WebP, XMP for JPEG only) and `docs/progress.md` for what
is not yet verified in the native window.

## Interaction contract

`docs/interaction.md` records behaviours the human decided while using the app (click and
selection model, the checks on tiles, keyboard map, zoom gestures, viewer controls, title bar
layout). Treat it like the blueprint: do not change those behaviours without explicit approval,
and update the doc and its tests together when approval is given.

## Architecture boundaries

```text
React UI
  -> typed frontend API wrappers
  -> Tauri commands / events / custom URI protocols
  -> gallery-core Rust crate (Tauri-independent)
  -> filesystem + image libraries
```

- The React frontend must never read or write arbitrary filesystem paths.
- Image bytes must never travel through Tauri IPC. Thumbnails use the custom `thumb://`
  protocol; the viewer uses `media://` the same way. Video bytes go through the private local
  video server (`src-tauri/src/video_server.rs`: loopback only, OS-chosen port, started on
  demand, token per start), because WebKitGTK cannot play video from a custom scheme.
- Put scanning, metadata, thumbnail, edit, save, trash, cache, and watch logic in `gallery-core`,
  not in Tauri command handlers or React.
- `src-tauri` owns only Tauri startup, commands, events, protocol adaptation, plugins, state,
  capabilities, and OS integration.
- Do not add fake Rust APIs, placeholder file operations, or nonfunctional controls. No sample
  gallery data is allowed: everything shown is read from the filesystem.

## Tooling rules

- Use **Bun** for all JavaScript/TypeScript package and script operations:
  `bun`, `bunx`, `bun run`. Never use npm, npx, pnpm, or yarn.
- Use Cargo for Rust.
- Use Tauri 2 APIs and configuration only.
- TypeScript stays in strict mode. Do not introduce `any`.
- Keep generated shadcn/ui primitives in `src/components/ui`; prefer wrappers/variants over
  broad edits.
- Keep generated theme tokens in `src/styles/theme.css`. Do not create a parallel token system.

## Required checks

```bash
bun install
bun run typecheck
bun run lint
bun run test
bun run build
cargo fmt --check --manifest-path Cargo.toml
cargo clippy --manifest-path Cargo.toml --all-targets --workspace -- -D warnings
cargo test --manifest-path Cargo.toml --workspace
# Again with videos, which are off by default:
cargo clippy --manifest-path Cargo.toml --all-targets --workspace --features video -- -D warnings
cargo test --manifest-path Cargo.toml --workspace --features video
```

`bun run tauri:dev` and `bun run tauri:build` exercise the native shell. A desktop session or
compatible virtual display is required.

## User-data safety

- Never run destructive tests against a real photo directory. Use generated temporary fixtures.
- Do not permanently delete user files. Use freedesktop Trash semantics. Saving an edit must keep
  the safety sequence in `gallery_core::save`; undo is by Rust-issued token only.
- Validate and canonicalize paths in Rust at every boundary.
- Keep Tauri capabilities restrictive and grant only permissions actually used.
- Surface errors clearly; do not log full user file paths routinely.

## Testing rules

- Most correctness tests belong in Rust when filesystem/image behavior is involved.
- Frontend tests use Vitest and React Testing Library and should assert user-visible behavior.
- Use temporary directories for fixtures. Do not depend on a user's home folder or desktop.
- A test is not "passing" unless it was actually run and exited successfully.

## Milestone workflow

1. Read the blueprint and this file.
2. Inspect the repository and current state.
3. Implement exactly one milestone or task.
4. Run formatting, lint, typecheck, tests, and build checks.
5. Report changed files, commands/results, limitations, and decisions.
6. Stop at the milestone gate.

Do not proceed past M1 without approval. Do not silently change scope, architecture, data
formats, or dependencies.
