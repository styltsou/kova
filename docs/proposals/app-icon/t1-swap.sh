#!/usr/bin/env bash
# App icon picker, T1: does the GNOME Dock pick up rewritten per-user icon files?
#
# Swaps the icon that `bun run install:local` put in ~/.local/share/icons/hicolor for one of the
# variants in assets/icon/variants/, the way the app would (route A in the proposal), and puts the
# installed files back afterwards. Touches only kova.png / kova.svg under that folder.
#
#   bash docs/proposals/app-icon/t1-swap.sh backup              # once, before anything else
#   bash docs/proposals/app-icon/t1-swap.sh swap dark [--cache] # write a variant
#   bash docs/proposals/app-icon/t1-swap.sh restore             # put the installed icon back
#
# --cache also runs gtk-update-icon-cache; without it the script only touches the theme folder.
set -euo pipefail

cd "$(dirname "$0")/../../.."
ICONS="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor"
BACKUP="${XDG_STATE_HOME:-$HOME/.local/state}/kova-t1-icon-backup"
SIZES=(16 24 32 48 64 128 256 512)

# Scales a master to every size with the Tauri CLI already in the project (what T2 will use).
scale_all() { # master outdir
  bun run tauri icon "$1" --png "$(IFS=,; echo "${SIZES[*]}")" -o "$2" >/dev/null
}

refresh() {
  touch "$ICONS"
  if [ "${1:-}" = "--cache" ] && command -v gtk-update-icon-cache >/dev/null; then
    gtk-update-icon-cache -f -t "$ICONS"
  fi
}

case "${1:-}" in
  backup)
    [ -e "$BACKUP" ] && { echo "A backup already exists at $BACKUP; not overwriting it." >&2; exit 1; }
    for size in "${SIZES[@]}"; do
      install -Dm644 "$ICONS/${size}x${size}/apps/kova.png" "$BACKUP/${size}x${size}/apps/kova.png"
    done
    install -Dm644 "$ICONS/scalable/apps/kova.svg" "$BACKUP/scalable/apps/kova.svg"
    echo "Backed up the installed icon to $BACKUP."
    ;;
  swap)
    variant="${2:?which variant: light, dark, accent-light or accent-dark}"
    master="assets/icon/variants/$variant.png"
    [ -f "$master" ] || { echo "No variant $master." >&2; exit 1; }
    [ -d "$BACKUP" ] || { echo "Run backup first." >&2; exit 1; }
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    scale_all "$master" "$tmp"
    for size in "${SIZES[@]}"; do
      # Write beside the file, then rename: the same atomic replace the app would use.
      install -m644 "$tmp/${size}x${size}.png" "$ICONS/${size}x${size}/apps/.kova.png.new"
      mv -f "$ICONS/${size}x${size}/apps/.kova.png.new" "$ICONS/${size}x${size}/apps/kova.png"
    done
    {
      printf '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" role="img" aria-label="Kova"><image width="1024" height="1024" href="data:image/png;base64,'
      base64 -w0 "$tmp/512x512.png"
      printf '"/></svg>\n'
    } >"$ICONS/scalable/apps/.kova.svg.new"
    mv -f "$ICONS/scalable/apps/.kova.svg.new" "$ICONS/scalable/apps/kova.svg"
    refresh "${3:-}"
    echo "Wrote the $variant icon ($(date +%T))."
    ;;
  restore)
    [ -d "$BACKUP" ] || { echo "No backup at $BACKUP." >&2; exit 1; }
    for size in "${SIZES[@]}"; do
      install -m644 "$BACKUP/${size}x${size}/apps/kova.png" "$ICONS/${size}x${size}/apps/kova.png"
    done
    install -m644 "$BACKUP/scalable/apps/kova.svg" "$ICONS/scalable/apps/kova.svg"
    refresh --cache
    rm -rf "$BACKUP"
    echo "Restored the installed icon."
    ;;
  *)
    sed -n '2,13p' "$0"
    exit 1
    ;;
esac
