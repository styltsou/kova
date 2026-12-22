#!/usr/bin/env bash
# Export every icon size Kova uses from the 1024 px masters in assets/icon/variants/.
#
#   bun run icons:export
#
# Default icon (from variants/light.png):
#   assets/icon/1024.png and assets/icon/{16..512}.png   Linux hicolor PNGs (install-local.sh)
#   assets/icon/kova.svg                                 hicolor scalable icon (wraps 1024.png)
#   public/kova.svg                                      About dialog (wraps 256.png)
#   src-tauri/icons/                                     Tauri bundle set (desktop files only)
# Every variant (light, dark, accent-light, accent-dark), for the in-app icon picker:
#   assets/icon/variants/<variant>/{16..512}.png and kova.svg (wraps 512.png)
#
# Scaling uses the Tauri CLI's `tauri icon`, already a dev dependency. Re-run after changing a
# master; the output is committed.
set -euo pipefail

cd "$(dirname "$0")/.."

VARIANTS=(light dark accent-light accent-dark)
SIZES=(16 24 32 48 64 128 256 512)
# The files of `tauri icon`'s output that src-tauri/icons/ holds (it also makes android/ and ios/).
BUNDLE_FILES=(
  32x32.png 64x64.png 128x128.png 128x128@2x.png icon.png icon.icns icon.ico StoreLogo.png
  Square30x30Logo.png Square44x44Logo.png Square71x71Logo.png Square89x89Logo.png
  Square107x107Logo.png Square142x142Logo.png Square150x150Logo.png Square284x284Logo.png
  Square310x310Logo.png
)

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

tauri_icon() { # input outdir [--png sizes]
  bun run tauri icon "$@" >/dev/null 2>&1 || { echo "tauri icon failed for $1" >&2; exit 1; }
}

# An SVG that wraps a PNG, as the hicolor scalable slot and the About dialog expect. No newline at
# the end, matching the files it replaces.
svg_wrap() { # png out
  {
    printf '%s' '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" role="img" aria-label="Kova"><image width="1024" height="1024" href="data:image/png;base64,'
    base64 -w0 "$1"
    printf '%s' '"/></svg>'
  } >"$2"
}

# PNG sizes of one master into a folder, named <size>.png.
export_sizes() { # master outdir
  local work="$TMP/sizes-$(basename "$2")"
  mkdir -p "$work" "$2"
  tauri_icon "$1" -o "$work" --png "$(IFS=,; echo "${SIZES[*]}")"
  for size in "${SIZES[@]}"; do
    cp "$work/${size}x${size}.png" "$2/$size.png"
  done
}

for variant in "${VARIANTS[@]}"; do
  master="assets/icon/variants/$variant.png"
  [ -f "$master" ] || { echo "Missing master $master." >&2; exit 1; }
done

# Variants.
for variant in "${VARIANTS[@]}"; do
  out="assets/icon/variants/$variant"
  export_sizes "assets/icon/variants/$variant.png" "$out"
  svg_wrap "$out/512.png" "$out/kova.svg"
  echo "Exported $variant."
done

# Default icon.
cp assets/icon/variants/light.png assets/icon/1024.png
for size in "${SIZES[@]}"; do
  cp "assets/icon/variants/light/$size.png" "assets/icon/$size.png"
done
svg_wrap assets/icon/1024.png assets/icon/kova.svg
svg_wrap assets/icon/256.png public/kova.svg

tauri_icon assets/icon/1024.png -o "$TMP/bundle"
for file in "${BUNDLE_FILES[@]}"; do
  cp "$TMP/bundle/$file" "src-tauri/icons/$file"
done
echo "Exported the default icon (assets/icon, public/kova.svg, src-tauri/icons)."
