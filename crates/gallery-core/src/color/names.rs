//! Color names for search: a ballpark rather than an exact color (decided 2026-12-13).
//!
//! `#blue` means "bluish": navy, denim, sky and steel all count. A name is therefore a region of
//! OKLCh (a lightness range, a chroma range and, for hues, an arc of hue), not a point. A palette
//! color inside the region matches fully; one outside matches less the further it is from the
//! region's nearest edge, up to [`REGION_MAX_DISTANCE`]. Regions overlap at their edges, so a
//! teal-ish blue counts for both `#teal` and `#blue`.
//!
//! The ranges come from reference shades measured in OKLCh (sRGB, D65): the hues of red (26°),
//! orange (55°), yellow (93°), green (146°), teal (187°), blue (260°), purple (299°) and pink
//! (353°), with the shades a photo shows them in (navy, sky, steel and denim for blue; forest,
//! foliage and mint for green; rose and salmon around pink and red), and the browns, beiges and
//! grays as muted or neutral colors split by lightness. Each name also has a typical shade, the
//! `swatch`, which the search field shows as the pill's dot.
//!
//! The names must stay in step with the field's list, `src/features/search/color-names.ts`; a
//! test reads that file.

use super::oklab::Oklab;

/// A palette color further than this (OKLab) from a name's region cannot stand for it. Tighter
/// than a hex code's [`super::ranking::MAX_MATCH_DISTANCE`]: the region itself is the ballpark,
/// so a neutral gray must not count as a muted blue.
pub const REGION_MAX_DISTANCE: f32 = 0.05;
/// Width of the Gaussian that turns the distance outside a region into a score: narrow enough
/// that a neutral gray scores under the search's floor for a hued name, wide enough that a gray
/// with a little of the hue (slate for blue) is found.
pub const REGION_SIGMA: f32 = 0.02;

/// A named color: a region of OKLCh.
#[derive(Debug, PartialEq)]
pub struct NamedColor {
    pub name: &'static str,
    /// A typical shade, for showing the name.
    pub swatch: [u8; 3],
    /// Hue arc in degrees, from the first to the second going up (it may wrap past 360);
    /// `None` for neutrals, whose hue does not matter.
    hue: Option<(f32, f32)>,
    lightness: (f32, f32),
    chroma: (f32, f32),
}

/// Upper bound for chroma where any chroma will do (sRGB stays under about 0.33).
const ANY: f32 = 1.0;

const fn hued(
    name: &'static str,
    swatch: [u8; 3],
    hue: (f32, f32),
    lightness: (f32, f32),
    chroma: (f32, f32),
) -> NamedColor {
    NamedColor {
        name,
        swatch,
        hue: Some(hue),
        lightness,
        chroma,
    }
}

const fn neutral(
    name: &'static str,
    swatch: [u8; 3],
    lightness: (f32, f32),
    chroma: f32,
) -> NamedColor {
    NamedColor {
        name,
        swatch,
        hue: None,
        lightness,
        chroma: (0.0, chroma),
    }
}

/// Every name search knows, in the order the field lists them.
pub const NAMED_COLORS: [NamedColor; 13] = [
    // Crimson and maroon to tomato; pink takes the light ones.
    hued(
        "red",
        [0xd0, 0x30, 0x30],
        (0.0, 40.0),
        (0.3, 0.72),
        (0.09, ANY),
    ),
    // Rust to amber.
    hued(
        "orange",
        [0xe8, 0x81, 0x2c],
        (40.0, 78.0),
        (0.55, 0.9),
        (0.1, ANY),
    ),
    // Mustard to lemon; olive is too dark.
    hued(
        "yellow",
        [0xe9, 0xc4, 0x3c],
        (78.0, 115.0),
        (0.65, 0.97),
        (0.08, ANY),
    ),
    // Lime, foliage, forest and mint.
    hued(
        "green",
        [0x4a, 0xa3, 0x56],
        (115.0, 170.0),
        (0.3, 0.9),
        (0.04, ANY),
    ),
    // Teal, turquoise and cyan.
    hued(
        "teal",
        [0x2f, 0xa5, 0x9b],
        (170.0, 215.0),
        (0.35, 0.85),
        (0.04, ANY),
    ),
    // Sky, steel, denim and navy.
    hued(
        "blue",
        [0x3a, 0x74, 0xd4],
        (215.0, 280.0),
        (0.25, 0.88),
        (0.04, ANY),
    ),
    // Violet, purple and lavender.
    hued(
        "purple",
        [0x7c, 0x4a, 0xc2],
        (280.0, 330.0),
        (0.3, 0.85),
        (0.05, ANY),
    ),
    // Magenta, pink and rose: light and vivid around red's cool side.
    hued(
        "pink",
        [0xe0, 0x7a, 0xa8],
        (330.0, 380.0),
        (0.55, 0.95),
        (0.05, ANY),
    ),
    // Chocolate to tan: dark, muted oranges and reds.
    hued(
        "brown",
        [0x7a, 0x52, 0x32],
        (20.0, 80.0),
        (0.2, 0.68),
        (0.025, 0.13),
    ),
    // Sand, cream and skin: light, quite muted.
    hued(
        "beige",
        [0xd8, 0xc3, 0xa5],
        (45.0, 100.0),
        (0.7, 0.95),
        (0.02, 0.08),
    ),
    neutral("gray", [0x80, 0x80, 0x80], (0.3, 0.88), 0.025),
    neutral("black", [0x15, 0x15, 0x15], (0.0, 0.3), 0.04),
    neutral("white", [0xf5, 0xf5, 0xf5], (0.88, 1.0), 0.03),
];

/// Other spellings of a name.
const ALIASES: [(&str, &str); 1] = [("grey", "gray")];

/// The named color for `name` (case ignored, aliases followed), or `None`.
pub fn named_color(name: &str) -> Option<&'static NamedColor> {
    let name = name.trim().to_ascii_lowercase();
    let name = ALIASES
        .iter()
        .find(|(alias, _)| *alias == name)
        .map_or(name.as_str(), |(_, to)| to);
    NAMED_COLORS.iter().find(|color| color.name == name)
}

impl NamedColor {
    /// OKLab distance from `color` to the region: 0 inside, otherwise to the point of the region
    /// reached by clamping the color's lightness, chroma and hue into the region's ranges.
    pub fn distance(&self, color: Oklab) -> f32 {
        let chroma = color.chroma();
        let lightness = color.l.clamp(self.lightness.0, self.lightness.1);
        let clamped_chroma = chroma.clamp(self.chroma.0, self.chroma.1);
        let hue = color.b.atan2(color.a).to_degrees().rem_euclid(360.0);
        let clamped_hue = match self.hue {
            None => hue,
            Some((from, to)) => clamp_hue(hue, from, to),
        };
        // Inside: exactly 0, rather than what rebuilding the color from its hue rounds to.
        if lightness == color.l && clamped_chroma == chroma && clamped_hue == hue {
            return 0.0;
        }
        let (sin, cos) = clamped_hue.to_radians().sin_cos();
        let nearest = Oklab {
            l: lightness,
            a: clamped_chroma * cos,
            b: clamped_chroma * sin,
        };
        nearest.distance(color)
    }
}

/// `hue` if it lies on the arc from `from` up to `to` (degrees, `to` may exceed 360), otherwise
/// the nearer end.
fn clamp_hue(hue: f32, from: f32, to: f32) -> f32 {
    let offset = (hue - from).rem_euclid(360.0);
    let span = to - from;
    if offset <= span {
        return hue;
    }
    // Outside: distance past the end going up, and before the start going down.
    let past_end = offset - span;
    let before_start = 360.0 - offset;
    if past_end <= before_start {
        to.rem_euclid(360.0)
    } else {
        from
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lab(hex: [u8; 3]) -> Oklab {
        Oklab::from_srgb(hex)
    }

    /// Names whose region holds `rgb` (distance 0).
    fn names_of(rgb: [u8; 3]) -> Vec<&'static str> {
        NAMED_COLORS
            .iter()
            .filter(|named| named.distance(lab(rgb)) == 0.0)
            .map(|named| named.name)
            .collect()
    }

    #[test]
    fn every_swatch_lies_in_its_own_region() {
        for named in &NAMED_COLORS {
            assert_eq!(named.distance(lab(named.swatch)), 0.0, "{}", named.name);
        }
    }

    #[test]
    fn the_shades_a_photo_shows_count_for_their_name() {
        let cases: [([u8; 3], &str); 22] = [
            ([0x87, 0xce, 0xeb], "blue"),   // sky
            ([0x8f, 0xb8, 0xde], "blue"),   // a sky in a photo
            ([0x1f, 0x2f, 0x5a], "blue"),   // navy
            ([0x4a, 0x6a, 0x8f], "blue"),   // denim
            ([0x5a, 0x7a, 0x9a], "blue"),   // steel
            ([0x2e, 0x4d, 0x2e], "green"),  // forest
            ([0x5a, 0x7a, 0x3a], "green"),  // foliage
            ([0x9a, 0xd8, 0xb0], "green"),  // mint
            ([0x40, 0xc8, 0xc0], "teal"),   // turquoise
            ([0x6b, 0x1f, 0x2a], "red"),    // maroon
            ([0xe5, 0x53, 0x3c], "red"),    // tomato
            ([0xf0, 0xa0, 0x30], "orange"), // amber
            ([0xc9, 0xa2, 0x27], "yellow"), // mustard
            ([0xb7, 0xa7, 0xd9], "purple"), // lavender
            ([0xe8, 0xa0, 0xb0], "pink"),   // rose
            ([0x5a, 0x3a, 0x22], "brown"),  // chocolate
            ([0xb0, 0x8a, 0x60], "brown"),  // tan
            ([0xf2, 0xe8, 0xd0], "beige"),  // cream
            ([0xc0, 0xc0, 0xc0], "gray"),   // silver
            ([0x33, 0x33, 0x33], "gray"),   // charcoal, also black
            ([0x22, 0x22, 0x22], "black"),
            ([0xe8, 0xe6, 0xe0], "white"), // off-white
        ];
        for (rgb, name) in cases {
            assert!(
                names_of(rgb).contains(&name),
                "{rgb:?} should be {name}: {:?}",
                names_of(rgb)
            );
        }
    }

    #[test]
    fn a_neutral_gray_is_not_a_muted_blue_but_a_bluish_gray_nearly_is() {
        let blue = named_color("blue").unwrap();
        // Neutral gray: past the region's reach.
        assert!(blue.distance(lab([0x80, 0x80, 0x80])) > 0.039);
        // Slate, a gray with a little blue: close enough to count somewhat.
        let slate = blue.distance(lab([0x6a, 0x70, 0x78]));
        assert!(slate > 0.0 && slate < REGION_MAX_DISTANCE, "{slate}");
        // A vivid red is nowhere near blue.
        assert!(blue.distance(lab([0xd0, 0x30, 0x30])) > REGION_MAX_DISTANCE);
    }

    #[test]
    fn edges_overlap_so_a_border_color_counts_for_both_names() {
        // Hue about 213°: the last of teal and nearly blue.
        let border = lab([0x3a, 0xa8, 0xd0]);
        let teal = named_color("teal").unwrap().distance(border);
        let blue = named_color("blue").unwrap().distance(border);
        assert!(
            teal < REGION_MAX_DISTANCE && blue < REGION_MAX_DISTANCE,
            "{teal} {blue}"
        );
    }

    #[test]
    fn names_ignore_case_and_follow_aliases() {
        assert_eq!(named_color("Blue").map(|c| c.name), Some("blue"));
        assert_eq!(named_color(" GREY ").map(|c| c.name), Some("gray"));
        assert_eq!(named_color("papayawhip"), None);
        assert_eq!(named_color(""), None);
    }

    #[test]
    fn hue_clamping_wraps_around_red() {
        // Pink's arc runs from 330° past 360° to 20°.
        assert_eq!(clamp_hue(350.0, 330.0, 380.0), 350.0);
        assert_eq!(clamp_hue(10.0, 330.0, 380.0), 10.0);
        assert_eq!(clamp_hue(30.0, 330.0, 380.0), 20.0);
        assert_eq!(clamp_hue(300.0, 330.0, 380.0), 330.0);
        assert_eq!(clamp_hue(100.0, 115.0, 170.0), 115.0);
        assert_eq!(clamp_hue(200.0, 115.0, 170.0), 170.0);
    }

    #[test]
    fn the_search_fields_list_has_the_same_names() {
        let list = include_str!("../../../../src/features/search/color-names.ts");
        for named in &NAMED_COLORS {
            assert!(
                list.contains(&format!("{}: \"#", named.name)),
                "{} is missing from color-names.ts",
                named.name
            );
        }
        for (alias, to) in ALIASES {
            assert!(
                list.contains(&format!("{alias}: \"{to}\"")),
                "alias {alias}"
            );
        }
    }
}
