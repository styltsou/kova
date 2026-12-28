#!/usr/bin/env bash
# Build Kova in release mode and install it for the current user (no sudo):
#   binary   -> ~/.local/bin/kova
#   launcher -> ~/.local/share/applications/kova.desktop
#   icons    -> ~/.local/share/icons/hicolor/<size>/apps/kova.png (+ scalable svg)
#
# Re-run after changing the app to update the installed version.
#   bun run install:local                  # build + install
#   bun run install:local -- --video       # the same, with video support
#   bun run install:local -- --skip-build  # reinstall the last build
#   bun run uninstall:local                # remove everything this script installed
set -euo pipefail

cd "$(dirname "$0")/.."
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

PREFIX="${PREFIX:-$HOME/.local}"

config=()
skip_build=
for argument in "$@"; do
  case "$argument" in
    --video) config=(--config src-tauri/tauri.video.conf.json) ;;
    --skip-build) skip_build=1 ;;
    *) echo "Unknown option: $argument" >&2; exit 2 ;;
  esac
done

if [ -z "$skip_build" ]; then
  # --no-bundle: only the binary is needed; the frontend is embedded in it.
  # with-env.sh loads .env, so build-time settings such as the Dropbox app key are baked in.
  bash scripts/with-env.sh bun run tauri build --no-bundle "${config[@]}"
fi

# The Cargo workspace puts build output in the repository-root target directory.
BIN=target/release/kova
[ -x "$BIN" ] || { echo "No release binary at $BIN. Run without --skip-build." >&2; exit 1; }

install -Dm755 "$BIN" "$PREFIX/bin/kova"

for size in 16 24 32 48 64 128 256 512; do
  install -Dm644 "assets/icon/${size}.png" "$PREFIX/share/icons/hicolor/${size}x${size}/apps/kova.png"
done
install -Dm644 assets/icon/kova.svg "$PREFIX/share/icons/hicolor/scalable/apps/kova.svg"

# %F passes the chosen files; MimeType lists Kova under "Open with" for these image types and
# for folders. It does not make Kova the default for anything (that stays the user's choice):
# the file manager keeps opening folders unless the user picks Kova for them.
mkdir -p "$PREFIX/share/applications"
cat > "$PREFIX/share/applications/kova.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Kova
GenericName=Image Gallery
Comment=A fast, folder-first image gallery
Exec=$PREFIX/bin/kova %F
Icon=kova
Terminal=false
Categories=Graphics;Viewer;Photography;
Keywords=photos;images;gallery;viewer;pictures;
StartupWMClass=kova
MimeType=image/jpeg;image/png;image/webp;image/gif;image/bmp;image/tiff;inode/directory;
DESKTOP

command -v desktop-file-validate >/dev/null && desktop-file-validate "$PREFIX/share/applications/kova.desktop" || true
command -v update-desktop-database >/dev/null && update-desktop-database "$PREFIX/share/applications" || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t "$PREFIX/share/icons/hicolor" 2>/dev/null || true

echo "Installed Kova to $PREFIX (launcher: Kova, command: kova)."
