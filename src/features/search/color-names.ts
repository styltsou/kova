/**
 * The color names search knows (decided 2026-12-13), typed as `#blue`. Each is a range of colors
 * in Rust (`crates/gallery-core/src/color/names.rs`, which checks this list against its own); the
 * value here is the name's typical shade, the dot on its pill.
 */
export const COLOR_NAMES: Readonly<Record<string, string>> = {
  red: "#d03030",
  orange: "#e8812c",
  yellow: "#e9c43c",
  green: "#4aa356",
  teal: "#2fa59b",
  blue: "#3a74d4",
  purple: "#7c4ac2",
  pink: "#e07aa8",
  brown: "#7a5232",
  beige: "#d8c3a5",
  gray: "#808080",
  black: "#151515",
  white: "#f5f5f5",
};

/** Other spellings of a name. */
export const COLOR_NAME_ALIASES: Readonly<Record<string, string>> = {
  grey: "gray",
};

/** The name for `word` (case ignored, aliases followed), or null. */
export function colorName(word: string): string | null {
  const lower = word.toLowerCase();
  const name = COLOR_NAME_ALIASES[lower] ?? lower;
  return Object.prototype.hasOwnProperty.call(COLOR_NAMES, name) ? name : null;
}

/** The dot to draw for a color as the field keeps it: a hex code, or a name's typical shade. */
export function colorSwatch(color: string): string {
  return color.startsWith("#") ? color : (COLOR_NAMES[color] ?? "#808080");
}
