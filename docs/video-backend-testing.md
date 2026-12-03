# Testing the Windows and macOS video thumbnail backends

`crates/video-frames` decodes one frame from a video for its thumbnail. The Linux backend is
tested. The Windows backend (`src/mf.rs`) and the macOS backend (`src/avf.rs`) were written on
Linux: they type-check for their targets but **have never been linked or run**.

## 1. The backend alone (start here)

Needs a copy of the repository and Rust stable, plus:

- **Windows:** the Visual Studio Build Tools with "Desktop development with C++".
- **macOS:** the Xcode command line tools (`xcode-select --install`).

From the repository folder:

```bash
cargo test -p video-frames -- --nocapture --test-threads=1
```

It decodes the small test-pattern clips in `crates/video-frames/tests/fixtures`. It reads none
of your files.

**On Windows,** then open `crates/video-frames/tests/fixtures` in Explorer with large icons, so
Explorer makes its own thumbnails, and run the command a second time.

Send back:

- the whole output of each run, including compile errors if it stops there;
- the OS version and edition, the processor and the graphics card;
- on Windows, which video extensions are installed (HEVC, VP9, AV1).

## 2. The whole app

Building all of Kova on Windows or macOS has not been tried yet, so expect errors there that have
nothing to do with video. It also needs Bun:

```bash
bun install
bun run tauri:dev
```

If it starts, open a folder of **copies** of videos, not your only originals, and check:

- Thumbnails appear, and portrait phone clips are upright and tall.
- Colours look right, especially for HDR phone clips.
- A long 4K HEVC clip: how long its thumbnail takes.
- MKV and WebM files either get a thumbnail or a placeholder quickly, without hanging.
- A folder on a network share.
- Hover over a clip: it plays muted. Move away: it stops.
- Click a clip: it plays in the viewer, and seeking works.

### Windows only

- HEVC without Microsoft's HEVC Video Extensions shows a placeholder.
- A path with spaces and non-English characters works.
- Portrait clips recorded with the phone held each way round are upright.
- Task Manager shows some video decode activity while many thumbnails are made. The tests pass
  even if only the processor is used.

### macOS only

- A portrait iPhone clip, and an HEVC file tagged `hev1` if you have one.
- The thumbnail of a long clip with a dark first second is not black.
