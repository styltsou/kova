//! Ranking one photo's palette against the colors a user searched for.
//!
//! Everything here is pure: no files, no cache. See `docs/proposals/color/color.md` section 5 and
//! `docs/proposals/color/t6-design.md` (decided 2026-12-20).
//!
//! What counts is **how much of the photo is the searched color**: the coverage of every palette
//! color that belongs to it, each weighted by how well it belongs ([`QueryColor::membership`]),
//! added up. A sky that the palette splits into three blues counts together; a speck counts as a
//! speck. A photo is shown only when every searched color covers at least the minimum share
//! ([`Matching::min_share`]), and it is as good as its weakest color. A hex code stands for a small
//! area around it; a name (`#blue`, see [`super::names`]) for a broad, soft band.

use super::names::{NameKind, NamedColor, named_color};
use super::oklab::{Oklab, hex, parse_hex};
use super::palette::PaletteColor;

/// Most colors a search can hold.
pub const MAX_QUERY_COLORS: usize = 5;
/// Searched colors this close are one color; the first is kept.
pub const DUPLICATE_DISTANCE: f32 = 0.008;

/// How wide searched colors reach and how much of a photo they must cover.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Matching {
    /// A hex code: palette colors this close (OKLab) belong to it fully.
    pub hex_core: f32,
    /// A hex code: from the core its weight fades, reaching nothing at this distance.
    pub hex_edge: f32,
    /// A name: degrees past its hue arc over which its weight fades to nothing.
    pub hue_margin: f32,
    /// A name: lightness past its range over which its weight fades to nothing.
    pub lightness_margin: f32,
    /// A name: chroma past its range over which its weight fades to nothing.
    pub chroma_margin: f32,
    /// Least share of a photo a hex code or a hued name (`#blue`) must cover.
    pub min_share: f32,
    /// The same for `#black` and `#white`: shadows and highlights are in nearly every photo.
    pub min_share_neutral: f32,
}

impl Matching {
    /// Settled at the T6 gate (2026-12-20) from the calibration report on the human's photos
    /// (`t6-results.md`). The same minimums apply among word results.
    pub const DEFAULT: Self = Self {
        hex_core: 0.04,
        hex_edge: 0.10,
        hue_margin: 25.0,
        lightness_margin: 0.08,
        chroma_margin: 0.03,
        min_share: 0.05,
        min_share_neutral: 0.20,
    };

    /// How much of a photo `color` must cover for the photo to be found.
    pub fn min_share_for(&self, color: &QueryColor) -> f32 {
        match color.named.map(|named| named.kind) {
            None | Some(NameKind::Hued) => self.min_share,
            Some(NameKind::Neutral) => self.min_share_neutral,
        }
    }
}

/// 1 for nothing `outside`, easing to 0 at `margin` and beyond (smoothstep).
pub fn fade(outside: f32, margin: f32) -> f32 {
    if outside <= 0.0 {
        return 1.0;
    }
    if margin <= 0.0 || outside >= margin {
        return 0.0;
    }
    let t = outside / margin;
    1.0 - t * t * (3.0 - 2.0 * t)
}

/// A color the user searched for: an exact color, or a name standing for a band of colors.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct QueryColor {
    /// The exact color, or the name's typical shade.
    pub rgb: [u8; 3],
    pub oklab: Oklab,
    /// The name, for a named color.
    pub named: Option<&'static NamedColor>,
}

impl QueryColor {
    pub fn new(rgb: [u8; 3]) -> Self {
        Self {
            rgb,
            oklab: Oklab::from_srgb(rgb),
            named: None,
        }
    }

    pub fn named(named: &'static NamedColor) -> Self {
        Self {
            named: Some(named),
            ..Self::new(named.swatch)
        }
    }

    /// A color as the search field sends it: `#rrggbb`, `#rgb` (the `#` optional), or a name.
    pub fn parse(text: &str) -> Option<Self> {
        parse_hex(text)
            .map(Self::new)
            .or_else(|| named_color(text.trim().trim_start_matches('#')).map(Self::named))
    }

    /// `#rrggbb`, or the name.
    pub fn label(&self) -> String {
        self.named
            .map_or_else(|| hex(self.rgb), |named| named.name.to_owned())
    }

    /// How much `color` belongs to what was searched, 0 to 1.
    pub fn membership(&self, color: Oklab, matching: &Matching) -> f32 {
        match self.named {
            Some(named) => named.membership(color, matching),
            None => fade(
                self.oklab.distance(color) - matching.hex_core,
                matching.hex_edge - matching.hex_core,
            ),
        }
    }

    /// Share of the photo whose palette is `palette` that is this color, 0 to 1.
    pub fn share(&self, palette: &[PaletteColor], matching: &Matching) -> f32 {
        palette
            .iter()
            .map(|color| color.coverage * self.membership(color.oklab, matching))
            .sum::<f32>()
            .min(1.0)
    }

    /// The same search color: the same name, or exact colors closer than [`DUPLICATE_DISTANCE`].
    fn duplicates(&self, other: &Self) -> bool {
        match (self.named, other.named) {
            (Some(a), Some(b)) => a.name == b.name,
            (None, None) => self.oklab.distance(other.oklab) <= DUPLICATE_DISTANCE,
            _ => false,
        }
    }
}

impl From<[u8; 3]> for QueryColor {
    fn from(rgb: [u8; 3]) -> Self {
        Self::new(rgb)
    }
}

/// The searched colors without duplicates (the first of a group stays), in the order given.
pub fn normalize_query<C: Copy + Into<QueryColor>>(colors: &[C]) -> Vec<QueryColor> {
    let mut kept: Vec<QueryColor> = Vec::new();
    for &color in colors {
        let color = color.into();
        if !kept.iter().any(|existing| existing.duplicates(&color)) {
            kept.push(color);
        }
    }
    kept
}

/// How well `palette` answers the search: the smallest share any searched color covers, or
/// `None` when one covers less than its minimum (or nothing was searched).
pub fn relevance_with(
    query: &[QueryColor],
    palette: &[PaletteColor],
    matching: &Matching,
) -> Option<f32> {
    let mut weakest: Option<f32> = None;
    for color in query {
        let share = color.share(palette, matching);
        if share < matching.min_share_for(color) || share <= 0.0 {
            return None;
        }
        weakest = Some(weakest.map_or(share, |least| least.min(share)));
    }
    weakest
}

/// [`relevance_with`] with the settled numbers, alone or among word results alike.
pub fn relevance(query: &[QueryColor], palette: &[PaletteColor]) -> Option<f32> {
    relevance_with(query, palette, &Matching::DEFAULT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oklab(l: f32, a: f32, b: f32) -> Oklab {
        Oklab { l, a, b }
    }

    fn color(oklab: Oklab, coverage: f32) -> PaletteColor {
        PaletteColor {
            rgb: oklab.to_srgb(),
            oklab,
            coverage,
            salience: 0.5,
            accent: false,
        }
    }

    fn shade(rgb: [u8; 3], coverage: f32) -> PaletteColor {
        color(Oklab::from_srgb(rgb), coverage)
    }

    fn query(oklab: Oklab) -> QueryColor {
        QueryColor {
            rgb: oklab.to_srgb(),
            oklab,
            named: None,
        }
    }

    /// `base` moved `distance` along the a axis.
    fn away(base: Oklab, distance: f32) -> Oklab {
        oklab(base.l, base.a - distance, base.b)
    }

    const RED: Oklab = Oklab {
        l: 0.628,
        a: 0.225,
        b: 0.126,
    };
    const GREEN: Oklab = Oklab {
        l: 0.728,
        a: -0.171,
        b: 0.091,
    };
    const GRAY: Oklab = Oklab {
        l: 0.6,
        a: 0.0,
        b: 0.0,
    };

    fn approx(a: f32, b: f32) -> bool {
        (a - b).abs() < 1e-4
    }

    #[test]
    fn near_duplicate_searched_colors_collapse_to_the_first() {
        let first = RED.to_srgb();
        let near = oklab(0.631, 0.225, 0.126).to_srgb();
        let other = GREEN.to_srgb();
        let kept = normalize_query(&[first, near, other]);
        assert_eq!(
            kept.iter().map(|c| c.rgb).collect::<Vec<_>>(),
            [first, other]
        );
        // Distinct colors that are merely similar stay.
        assert_eq!(normalize_query(&[[200, 20, 20], [200, 60, 20]]).len(), 2);
    }

    #[test]
    fn a_hex_code_holds_close_shades_fully_and_fades_out_by_its_edge() {
        let m = Matching::DEFAULT;
        let red = query(RED);
        assert_eq!(red.membership(RED, &m), 1.0);
        assert_eq!(red.membership(away(RED, m.hex_core * 0.9), &m), 1.0);
        let middle = red.membership(away(RED, (m.hex_core + m.hex_edge) / 2.0), &m);
        assert!(approx(middle, 0.5), "{middle}");
        assert_eq!(red.membership(away(RED, m.hex_edge), &m), 0.0);
        assert_eq!(red.membership(GREEN, &m), 0.0);
    }

    #[test]
    fn a_speck_of_the_color_is_not_enough() {
        let red = query(RED);
        let speck = [color(GRAY, 0.97), color(RED, 0.03)];
        assert_eq!(relevance(&[red], &speck), None);
        let plenty = [color(GRAY, 0.7), color(RED, 0.3)];
        assert!(approx(relevance(&[red], &plenty).unwrap(), 0.3));
    }

    #[test]
    fn shades_of_the_color_add_up() {
        // A sky the palette split into three blues, 4% each: none is enough alone, together
        // they are.
        let blue = QueryColor::parse("blue").unwrap();
        let sky = [
            shade([0x87, 0xce, 0xeb], 0.04),
            shade([0x8f, 0xb8, 0xde], 0.04),
            shade([0x5a, 0x7a, 0x9a], 0.04),
            shade([0x80, 0x80, 0x80], 0.88),
        ];
        assert!(approx(relevance(&[blue], &sky).unwrap(), 0.12));
        assert_eq!(relevance(&[blue], &sky[..1]), None);
    }

    #[test]
    fn more_of_the_color_ranks_higher() {
        let red = query(RED);
        let little = relevance(&[red], &[color(RED, 0.1), color(GRAY, 0.9)]).unwrap();
        let lots = relevance(&[red], &[color(RED, 0.6), color(GRAY, 0.4)]).unwrap();
        assert!(lots > little);
        // A shade partway to the area's edge counts for less than the color itself.
        let m = Matching::DEFAULT;
        let off = away(RED, (m.hex_core + m.hex_edge) / 2.0);
        let near = relevance(&[red], &[color(off, 0.6), color(GRAY, 0.4)]).unwrap();
        assert!(near < lots);
    }

    #[test]
    fn every_searched_color_must_be_there_and_the_weakest_counts() {
        let both = [color(RED, 0.6), color(GREEN, 0.2), color(GRAY, 0.2)];
        assert!(approx(
            relevance(&[query(RED), query(GREEN)], &both).unwrap(),
            0.2
        ));
        let red_only = [color(RED, 0.6), color(GRAY, 0.4)];
        assert_eq!(relevance(&[query(RED), query(GREEN)], &red_only), None);
    }

    #[test]
    fn black_and_white_must_cover_more_of_the_photo() {
        let m = Matching::DEFAULT;
        let named = |name: &str| QueryColor::parse(name).unwrap();
        assert_eq!(m.min_share_for(&query(RED)), m.min_share);
        assert_eq!(m.min_share_for(&named("blue")), m.min_share);
        assert_eq!(m.min_share_for(&named("black")), m.min_share_neutral);
        assert_eq!(m.min_share_for(&named("white")), m.min_share_neutral);
        // 12% black is a shadow, not a black photo; 12% blue is enough of blue.
        let some = |rgb: [u8; 3]| [shade(rgb, 0.12), shade([0xd0, 0x30, 0x30], 0.88)];
        assert_eq!(
            relevance(&[named("black")], &some([0x15, 0x15, 0x15])),
            None
        );
        assert!(relevance(&[named("blue")], &some([0x87, 0xce, 0xeb])).is_some());
    }

    #[test]
    fn a_name_takes_any_shade_in_its_band_and_neutral_gray_not_at_all() {
        let blue = QueryColor::parse("blue").unwrap();
        let with_red = |rgb: [u8; 3]| [shade(rgb, 0.4), shade([0xd0, 0x30, 0x30], 0.6)];
        // Navy and sky are both fully blue.
        let navy = relevance(&[blue], &with_red([0x1f, 0x2f, 0x5a])).unwrap();
        let sky = relevance(&[blue], &with_red([0x87, 0xce, 0xeb])).unwrap();
        assert!(approx(navy, 0.4) && approx(sky, 0.4), "{navy} {sky}");
        // A hex code for the swatch would miss navy entirely.
        assert_eq!(
            relevance(&[QueryColor::new(blue.rgb)], &with_red([0x1f, 0x2f, 0x5a])),
            None
        );
        // Neutral gray is no blue; a bluish gray (slate) counts in part.
        assert_eq!(relevance(&[blue], &with_red([0x80, 0x80, 0x80])), None);
        let slate = QueryColor::parse("blue")
            .unwrap()
            .share(&with_red([0x6a, 0x70, 0x78]), &Matching::DEFAULT);
        assert!(slate > 0.0 && slate < navy, "{slate} {navy}");
    }

    #[test]
    fn names_and_hex_codes_parse_and_label_as_the_field_sends_them() {
        assert_eq!(
            QueryColor::parse("#C0392B").map(|c| c.label()),
            Some("#c0392b".into())
        );
        assert_eq!(
            QueryColor::parse("blue").map(|c| c.label()),
            Some("blue".into())
        );
        assert_eq!(
            QueryColor::parse("White").map(|c| c.label()),
            Some("white".into())
        );
        assert_eq!(QueryColor::parse("papayawhip"), None);
        // The same name twice is one color; a name and its own swatch's hex are two.
        let blue = QueryColor::parse("blue").unwrap();
        let swatch = QueryColor::new(blue.rgb);
        assert_eq!(normalize_query(&[blue, blue]).len(), 1);
        assert_eq!(normalize_query(&[blue, swatch]).len(), 2);
    }

    #[test]
    fn an_empty_search_or_palette_matches_nothing() {
        assert_eq!(relevance(&[], &[color(RED, 1.0)]), None);
        assert_eq!(relevance(&[query(RED)], &[]), None);
    }

    #[test]
    fn fading_is_smooth_and_bounded() {
        assert_eq!(fade(-1.0, 0.1), 1.0);
        assert_eq!(fade(0.0, 0.1), 1.0);
        assert!(approx(fade(0.05, 0.1), 0.5));
        assert_eq!(fade(0.1, 0.1), 0.0);
        assert_eq!(fade(0.01, 0.0), 0.0);
    }
}
