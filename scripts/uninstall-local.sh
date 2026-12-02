#!/usr/bin/env bash
# Remove what scripts/install-local.sh installed. Your photos and Folio's caches
# (~/.cache/folio) are left alone.
set -euo pipefail

PREFIX="${PREFIX:-$HOME/.local}"

rm -f "$PREFIX/bin/folio" "$PREFIX/share/applications/folio.desktop" \
  "$PREFIX/share/icons/hicolor/scalable/apps/folio.svg"
for size in 16 24 32 48 64 128 256 512; do
  rm -f "$PREFIX/share/icons/hicolor/${size}x${size}/apps/folio.png"
done

command -v update-desktop-database >/dev/null && update-desktop-database "$PREFIX/share/applications" || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t "$PREFIX/share/icons/hicolor" 2>/dev/null || true

echo "Removed Folio from $PREFIX."
