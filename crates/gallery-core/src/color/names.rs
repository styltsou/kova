//! Color names for search: a ballpark rather than an exact color (decided 2026-12-13).
//!
//! `#blue` means "bluish": navy, denim, sky and steel all count. A name is therefore a band of
//! OKLCh (a lightness range, a chroma range and, for hues, an arc of hue), not a point. A palette
//! color inside every range belongs to the name fully; past a range its weight fades softly to
//! nothing over that range's margin ([`Matching`], decided 2026-12-20: broad and soft, no hard
//! edges). The margins reach into the neighbouring names, so a teal counts nearly fully for both
//! `#green` and `#blue`.
//!
//! Only basic colors have names (T6 gate, 2026-12-20): the seven hues and black and white. Teal
//! was dropped as too specific (green and blue now meet at 190° and share it); brown and beige
//! took skin tones, which no band can tell from wood or sand; gray is in nearly every photo, so as
//! a filter it kept most of them. A hex code still searches any of those.
//!
//! The ranges come from reference shades measured in OKLCh (sRGB, D65): the hues of red (26°),
//! orange (55°), yellow (93°), green (146°), blue (260°), purple (299°) and pink (353°), with the
//! shades a photo shows them in (navy, sky, steel and denim for blue; forest, foliage and mint for
//! green; rose and salmon around pink and red), and black and white by lightness. Each name also
//! has a typical shade, the `swatch`, which the search field shows as the pill's dot.
//!
//! The names must stay in step with the field's list, `src/features/search/color-names.ts`; a
//! test reads that file.

use super::oklab::Oklab;
use super::ranking::{Matching, fade};

/// What kind of color a name is, which sets how much of a photo it must cover
/// ([`Matching::min_share_for`]): shadows and highlights are in nearly every photo a little.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NameKind {
    /// Red, orange, yellow, green, blue, purple, pink.
    Hued,
    /// Black and white: no hue at all.
    Neutral,
}

/// A named color: a band of OKLCh.
#[derive(Debug, PartialEq)]
pub struct NamedColor {
    pub name: &'static str,
    pub kind: NameKind,
    /// A typical shade, for showing the name.
    pub swatch: [u8; 3],
    /// Hue arc in degrees, from the first to the second going up (it may wrap past 360);
    /// `None` for neutrals, whose hue does not matter.
    hue: Option<(f32, f32)>,
    lightness: (f32, f32),
    chroma: (f32, f32),
}

/// Chroma below which a color is neutral: no hued name takes it, however soft its margin.
const NEUTRAL_CHROMA: f32 = 0.008;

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
        kind: NameKind::Hued,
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
        kind: NameKind::Neutral,
        swatch,
        hue: None,
        lightness,
        chroma: (0.0, chroma),
    }
}

/// Every name search knows, in the order the field lists them.
pub const NAMED_COLORS: [NamedColor; 9] = [
    // Crimson and maroon to tomato; pink takes the light ones.
    hued(
        "red",
        [0xd0, 0x30, 0x30],
        (0.0, 40.0),
        (0.3, 0.72),
        (0.09, ANY),
    ),
    // Rust to amber. Vivid: tanned skin (chroma up to about 0.115) is not orange (T6 gate).
    hued(
        "orange",
        [0xe8, 0x81, 0x2c],
        (40.0, 78.0),
        (0.55, 0.9),
        (0.13, ANY),
    ),
    // Mustard to lemon; olive is too dark.
    hued(
        "yellow",
        [0xe9, 0xc4, 0x3c],
        (78.0, 115.0),
        (0.65, 0.97),
        (0.08, ANY),
    ),
    // Lime, foliage, forest, mint and the green side of teal.
    hued(
        "green",
        [0x4a, 0xa3, 0x56],
        (115.0, 190.0),
        (0.3, 0.9),
        (0.04, ANY),
    ),
    // Cyan, sky, steel, denim and navy, and the blue side of teal.
    hued(
        "blue",
        [0x3a, 0x74, 0xd4],
        (190.0, 280.0),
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
    neutral("black", [0x15, 0x15, 0x15], (0.0, 0.3), 0.04),
    neutral("white", [0xf5, 0xf5, 0xf5], (0.88, 1.0), 0.03),
];

/// The named color for `name` (case ignored), or `None`.
pub fn named_color(name: &str) -> Option<&'static NamedColor> {
    let name = name.trim().to_ascii_lowercase();
    NAMED_COLORS.iter().find(|color| color.name == name)
}

impl NamedColor {
    /// How much `color` belongs to the name, 0 to 1: 1 inside every range, fading over each
    /// range's margin in `matching`.
    pub fn membership(&self, color: Oklab, matching: &Matching) -> f32 {
        let chroma = color.chroma();
        let mut weight = fade(outside(color.l, self.lightness), matching.lightness_margin);
        let (low, high) = self.chroma;
        if chroma < low {
            // A true neutral has no hue to speak of: a hued name's margin stops short of it.
            let margin = matching.chroma_margin.min(low - NEUTRAL_CHROMA);
            weight *= fade(low - chroma, margin);
        } else {
            weight *= fade(chroma - high, matching.chroma_margin);
        }
        if let Some((from, to)) = self.hue {
            let hue = color.b.atan2(color.a).to_degrees().rem_euclid(360.0);
            weight *= fade(hue_outside(hue, from, to), matching.hue_margin);
        }
        weight
    }
}

/// How far `value` lies outside `range`; 0 inside.
fn outside(value: f32, (low, high): (f32, f32)) -> f32 {
    (low - value).max(value - high).max(0.0)
}

/// Degrees from `hue` to the arc from `from` up to `to` (`to` may exceed 360), going whichever
/// way round is shorter; 0 on the arc.
fn hue_outside(hue: f32, from: f32, to: f32) -> f32 {
    let offset = (hue - from).rem_euclid(360.0);
    let span = to - from;
    if offset <= span {
        return 0.0;
    }
    (offset - span).min(360.0 - offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lab(hex: [u8; 3]) -> Oklab {
        Oklab::from_srgb(hex)
    }

    fn membership(name: &str, rgb: [u8; 3]) -> f32 {
        named_color(name)
            .unwrap()
            .membership(lab(rgb), &Matching::DEFAULT)
    }

    /// Names `rgb` belongs to fully.
    fn names_of(rgb: [u8; 3]) -> Vec<&'static str> {
        NAMED_COLORS
            .iter()
            .filter(|named| named.membership(lab(rgb), &Matching::DEFAULT) >= 0.999)
            .map(|named| named.name)
            .collect()
    }

    #[test]
    fn every_swatch_belongs_fully_to_its_own_name() {
        for named in &NAMED_COLORS {
            assert_eq!(
                named.membership(lab(named.swatch), &Matching::DEFAULT),
                1.0,
                "{}",
                named.name
            );
        }
    }

    #[test]
    fn the_shades_a_photo_shows_count_fully_for_their_name() {
        let cases: [([u8; 3], &str); 19] = [
            ([0x87, 0xce, 0xeb], "blue"),   // sky
            ([0x8f, 0xb8, 0xde], "blue"),   // a sky in a photo
            ([0x1f, 0x2f, 0x5a], "blue"),   // navy
            ([0x4a, 0x6a, 0x8f], "blue"),   // denim
            ([0x5a, 0x7a, 0x9a], "blue"),   // steel
            ([0x2e, 0x4d, 0x2e], "green"),  // forest
            ([0x5a, 0x7a, 0x3a], "green"),  // foliage
            ([0x9a, 0xd8, 0xb0], "green"),  // mint
            ([0x40, 0xc8, 0xc0], "green"),  // turquoise, also blue
            ([0x2f, 0xa5, 0x9b], "green"),  // teal
            ([0x3a, 0xa8, 0xd0], "blue"),   // cyan
            ([0x6b, 0x1f, 0x2a], "red"),    // maroon
            ([0xe5, 0x53, 0x3c], "red"),    // tomato
            ([0xf0, 0xa0, 0x30], "orange"), // amber
            ([0xc9, 0xa2, 0x27], "yellow"), // mustard
            ([0xb7, 0xa7, 0xd9], "purple"), // lavender
            ([0xe8, 0xa0, 0xb0], "pink"),   // rose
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
    fn a_neutral_gray_is_no_hue_but_a_bluish_gray_partly_is_blue() {
        assert_eq!(membership("blue", [0x80, 0x80, 0x80]), 0.0);
        let slate = membership("blue", [0x6a, 0x70, 0x78]);
        assert!(slate > 0.05 && slate < 0.9, "{slate}");
        // Nor is it partly any other hue, whatever hue its rounding gives it.
        for name in ["red", "orange", "yellow", "green", "purple", "pink"] {
            assert_eq!(membership(name, [0x80, 0x80, 0x80]), 0.0, "{name}");
        }
        // Mid gray is neither black nor white.
        assert_eq!(membership("black", [0x80, 0x80, 0x80]), 0.0);
        assert_eq!(membership("white", [0x80, 0x80, 0x80]), 0.0);
        assert_eq!(membership("blue", [0xd0, 0x30, 0x30]), 0.0);
    }

    #[test]
    fn skin_tones_are_not_orange() {
        // Light to medium skin, as a photo of people shows it, counts barely if at all (T6 gate,
        // 2026-12-20).
        for skin in [
            [0xe8, 0xb7, 0x96],
            [0xd4, 0xa5, 0x89],
            [0xc9, 0x9a, 0x7e],
            [0xea, 0xc0, 0xa8],
        ] {
            assert!(membership("orange", skin) < 0.15, "{skin:?}");
        }
        // While amber and rust still are.
        assert_eq!(membership("orange", [0xf0, 0xa0, 0x30]), 1.0);
        assert_eq!(membership("orange", [0xd2, 0x69, 0x1e]), 1.0);
    }

    #[test]
    fn green_and_blue_meet_where_teal_was_and_share_it() {
        // Teal and turquoise lie near the 190° border: nearly fully both.
        for teal in [[0x2f, 0xa5, 0x9b], [0x40, 0xc8, 0xc0]] {
            let green = membership("green", teal);
            let blue = membership("blue", teal);
            assert!(green > 0.9 && blue > 0.9, "{teal:?}: {green} {blue}");
        }
        // A sky is blue, not green; a leaf is green, not blue.
        let sky = [0x5f, 0xa8, 0xd8];
        assert_eq!(membership("blue", sky), 1.0);
        assert!(membership("green", sky) < 0.5);
        assert_eq!(membership("blue", [0x5a, 0x7a, 0x3a]), 0.0);
    }

    #[test]
    fn dropped_names_are_not_colors() {
        for name in ["teal", "brown", "beige", "gray", "grey"] {
            assert_eq!(named_color(name), None, "{name}");
        }
    }

    #[test]
    fn weight_fades_over_the_margin_rather_than_stopping_at_an_edge() {
        // Hues walking away from green's arc (115°–190°): full, then less, then nothing.
        let green = named_color("green").unwrap();
        let at = |hue: f32| {
            let (sin, cos) = hue.to_radians().sin_cos();
            green.membership(
                Oklab {
                    l: 0.6,
                    a: 0.12 * cos,
                    b: 0.12 * sin,
                },
                &Matching::DEFAULT,
            )
        };
        let weights: Vec<f32> = [170.0, 192.0, 200.0, 210.0, 220.0]
            .iter()
            .map(|&hue| at(hue))
            .collect();
        assert_eq!(weights[0], 1.0);
        assert!(
            weights.windows(2).all(|pair| pair[1] <= pair[0]),
            "{weights:?}"
        );
        assert!(weights[2] > 0.0 && weights[2] < 1.0, "{weights:?}");
        assert_eq!(weights[4], 0.0, "{weights:?}");
    }

    #[test]
    fn names_ignore_case() {
        assert_eq!(named_color("Blue").map(|c| c.name), Some("blue"));
        assert_eq!(named_color(" WHITE ").map(|c| c.name), Some("white"));
        assert_eq!(named_color("papayawhip"), None);
        assert_eq!(named_color(""), None);
    }

    #[test]
    fn hue_distance_wraps_around_red() {
        // Pink's arc runs from 330° past 360° to 20°.
        assert_eq!(hue_outside(350.0, 330.0, 380.0), 0.0);
        assert_eq!(hue_outside(10.0, 330.0, 380.0), 0.0);
        assert_eq!(hue_outside(30.0, 330.0, 380.0), 10.0);
        assert_eq!(hue_outside(300.0, 330.0, 380.0), 30.0);
        assert_eq!(hue_outside(100.0, 115.0, 170.0), 15.0);
        assert_eq!(hue_outside(200.0, 115.0, 170.0), 30.0);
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
        assert_eq!(
            list.matches(": \"#").count(),
            NAMED_COLORS.len(),
            "color-names.ts has names Rust does not"
        );
    }
}
