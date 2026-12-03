#!/usr/bin/env bash
# Regenerate the synthetic clips used by crates/video-frames tests.
# Needs ffmpeg with libx264, libx265 and libvpx-vp9. Run it on a developer machine, never in CI:
# the clips are committed. Every clip is a 1 s test pattern (not black), well under 100 KB.
#   scripts/make-video-fixtures.sh
set -euo pipefail

cd "$(dirname "$0")/.."
OUT=crates/video-frames/tests/fixtures
mkdir -p "$OUT"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }
# 320x180 (non-square), 15 fps, 1 s, with a silent sine track so audio pads exist and must be ignored.
SRC=(-f lavfi -i "testsrc2=size=320x180:rate=15:duration=1" -f lavfi -i "sine=frequency=440:duration=1")
H264=(-c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p -g 15 -c:a aac -b:a 24k -shortest)

# H.264 MP4, moov first (the common case for downloads and phone exports).
ff "${SRC[@]}" "${H264[@]}" -movflags +faststart "$OUT/h264.mp4"

# H.264 MP4 with moov at the end (what a recorder writes before it finalizes).
ff "${SRC[@]}" "${H264[@]}" "$OUT/h264-moov-last.mp4"

# H.264 MP4 stored 320x180 with a 90 degree display matrix: it displays 180x320 (portrait).
ff "${SRC[@]}" "${H264[@]}" "$TMP/plain.mp4"
ff -display_rotation 90 -i "$TMP/plain.mp4" -c copy -movflags +faststart "$OUT/h264-rotated90.mp4"

# HEVC in MOV, 256x144.
ff -f lavfi -i "testsrc2=size=256x144:rate=15:duration=1" -f lavfi -i "sine=frequency=440:duration=1" \
  -c:v libx265 -preset veryfast -crf 32 -pix_fmt yuv420p -g 15 -tag:v hvc1 -x265-params log-level=error \
  -c:a aac -b:a 24k -shortest "$OUT/hevc.mov"

# VP9 in WebM, 320x180.
ff "${SRC[@]}" -c:v libvpx-vp9 -b:v 0 -crf 40 -deadline realtime -cpu-used 8 -g 15 -pix_fmt yuv420p \
  -c:a libopus -b:a 24k -shortest "$OUT/vp9.webm"

# H.264 in Matroska, 320x180.
ff "${SRC[@]}" "${H264[@]}" "$OUT/h264.mkv"

# Truncated: the first 60% of a moov-last MP4, so the index is gone and nothing can be played.
SIZE=$(stat -c %s "$OUT/h264-moov-last.mp4")
head -c $((SIZE * 6 / 10)) "$OUT/h264-moov-last.mp4" > "$OUT/truncated.mp4"

ls -l "$OUT"
