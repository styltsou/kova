//! Color palettes: what the info panel shows and what color search matches against.
//!
//! A palette is file metadata, like the date a photo was taken: computed for any photo Kova
//! shows, without AI Search. See `docs/proposals/color/color.md`.

mod cluster;
pub mod names;
pub mod oklab;
pub mod palette;
pub mod ranking;
pub mod search;
#[cfg(test)]
mod search_tests;
pub mod store;
#[cfg(test)]
mod store_tests;
#[cfg(test)]
mod tests;

pub use names::{NAMED_COLORS, NameKind, NamedColor, named_color};
pub use oklab::{Oklab, hex, parse_hex};
pub use palette::{
    DISPLAY_COLORS, MAX_COLORS, PALETTE_BUCKET, PALETTE_VERSION, PaletteColor, PaletteOptions,
    Snap, display_colors, extract_palette, extract_palette_with,
};
pub use ranking::QueryColor;
pub use search::{ColorCoverage, ColorHit, ColorResults, ColorSearch};
pub use store::{compute_palette, ensure_palette, media_palette};
