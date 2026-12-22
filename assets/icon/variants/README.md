# Icon variants

1024 px masters of the Kova icon, kept for a planned in-app icon picker.

| File               | Letters          | Tile  |
| ------------------ | ---------------- | ----- |
| `light.png`        | glossy black     | white `#ffffff` |
| `dark.png`         | glossy white     | black `#000000` |
| `accent-light.png` | violet `#7437f5` | white `#ffffff` |
| `accent-dark.png`  | violet `#7437f5` | black `#000000` |

The tiles are flat pure white or pure black (decided 2026-12-22). The renders came with a vertical
grey gradient (white to `#eeeef1`, `#2d2d32` to `#17171b`); it was measured per row and divided out
(light) or subtracted (dark), and the white letters were pulled toward white. The black and white
variants are neutral grey; letter shading and the soft shadows on white are kept.

`light.png` is the default app icon. `bun run icons:export` (`scripts/export-icons.sh`) makes every
size from these masters: each variant's 16–512 px PNGs and a `kova.svg` wrapper in
`<variant>/`, and the default icon (`../1024.png`, `../<size>.png`, `../kova.svg`,
`public/kova.svg`, `src-tauri/icons/`) from `light.png`. Run it after changing a master. The
variants are not wired into the app yet; see `docs/proposals/app-icon-picker.md`.
