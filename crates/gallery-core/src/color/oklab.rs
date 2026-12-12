//! sRGB ↔ OKLab.
//!
//! Palettes are clustered and compared in OKLab because Euclidean distance there approximates
//! perceived color difference far better than distance between sRGB values. The matrices are
//! Björn Ottosson's published OKLab constants; each forward matrix is paired with its inverse.

/// A color in OKLab. `l` is lightness (0 black to 1 white); `a` and `b` are the green–red and
/// blue–yellow axes, roughly within ±0.4 for colors sRGB can show.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Oklab {
    pub l: f32,
    pub a: f32,
    pub b: f32,
}

const LINEAR_SRGB_TO_LMS: [[f32; 3]; 3] = [
    [0.412_221_46, 0.536_332_55, 0.051_445_995],
    [0.211_903_5, 0.680_699_5, 0.107_396_96],
    [0.088_302_46, 0.281_718_85, 0.629_978_7],
];
const LMS_TO_OKLAB: [[f32; 3]; 3] = [
    [0.210_454_26, 0.793_617_8, -0.004_072_047],
    [1.977_998_5, -2.428_592_2, 0.450_593_7],
    [0.025_904_037, 0.782_771_77, -0.808_675_77],
];
const OKLAB_TO_CUBE_ROOT_LMS: [[f32; 3]; 3] = [
    [1.0, 0.396_337_78, 0.215_803_76],
    [1.0, -0.105_561_346, -0.063_854_17],
    [1.0, -0.089_484_18, -1.291_485_5],
];
const LMS_TO_LINEAR_SRGB: [[f32; 3]; 3] = [
    [4.076_741_7, -3.307_711_6, 0.230_969_94],
    [-1.268_438, 2.609_757_4, -0.341_319_38],
    [-0.004_196_086_3, -0.703_418_6, 1.707_614_7],
];

fn multiply(matrix: &[[f32; 3]; 3], [x, y, z]: [f32; 3]) -> [f32; 3] {
    matrix.map(|row| row[0] * x + row[1] * y + row[2] * z)
}

/// sRGB transfer curve decoded once per byte value: converting a pixel is three table reads.
fn srgb_byte_to_linear(value: u8) -> f32 {
    static TABLE: std::sync::OnceLock<[f32; 256]> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        std::array::from_fn(|index| {
            let normalized = index as f64 / 255.0;
            let linear = if normalized <= 0.040_45 {
                normalized / 12.92
            } else {
                ((normalized + 0.055) / 1.055).powf(2.4)
            };
            linear as f32
        })
    })[usize::from(value)]
}

fn linear_to_srgb_byte(value: f32) -> u8 {
    let value = f64::from(value);
    let encoded = if value <= 0.003_130_8 {
        12.92 * value
    } else {
        1.055 * value.powf(1.0 / 2.4) - 0.055
    };
    (encoded * 255.0).round().clamp(0.0, 255.0) as u8
}

impl Oklab {
    /// The OKLab value of an 8-bit sRGB color.
    pub fn from_srgb([r, g, b]: [u8; 3]) -> Self {
        let lms = multiply(
            &LINEAR_SRGB_TO_LMS,
            [
                srgb_byte_to_linear(r),
                srgb_byte_to_linear(g),
                srgb_byte_to_linear(b),
            ],
        );
        let [l, a, b] = multiply(&LMS_TO_OKLAB, lms.map(f32::cbrt));
        Self { l, a, b }
    }

    /// The nearest 8-bit sRGB color. Colors outside sRGB are clamped per channel.
    pub fn to_srgb(self) -> [u8; 3] {
        let lms = multiply(&OKLAB_TO_CUBE_ROOT_LMS, [self.l, self.a, self.b]).map(|v| v * v * v);
        multiply(&LMS_TO_LINEAR_SRGB, lms).map(linear_to_srgb_byte)
    }

    /// Squared Euclidean distance: enough for comparisons, without a square root.
    pub fn distance_squared(self, other: Self) -> f32 {
        let (dl, da, db) = (self.l - other.l, self.a - other.a, self.b - other.b);
        dl * dl + da * da + db * db
    }

    pub fn distance(self, other: Self) -> f32 {
        self.distance_squared(other).sqrt()
    }

    /// Distance from the gray axis: 0 for neutrals, about 0.3 for the most vivid sRGB colors.
    pub fn chroma(self) -> f32 {
        self.a.hypot(self.b)
    }
}

/// `#rrggbb`, lowercase.
pub fn hex([r, g, b]: [u8; 3]) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

/// A color written as `#rrggbb`, `rrggbb`, `#rgb` or `rgb`, in any case.
pub fn parse_hex(text: &str) -> Option<[u8; 3]> {
    let digits = text.trim().strip_prefix('#').unwrap_or(text.trim());
    if !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let value = |range: std::ops::Range<usize>| u8::from_str_radix(digits.get(range)?, 16).ok();
    match digits.len() {
        6 => Some([value(0..2)?, value(2..4)?, value(4..6)?]),
        3 => {
            let short = |at: usize| value(at..at + 1).map(|d| d * 17);
            Some([short(0)?, short(1)?, short(2)?])
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(actual: f32, expected: f32) -> bool {
        (actual - expected).abs() < 1e-3
    }

    #[test]
    fn hex_colors_are_read_in_either_form() {
        assert_eq!(parse_hex("#c0392b"), Some([0xc0, 0x39, 0x2b]));
        assert_eq!(parse_hex("C0392B"), Some([0xc0, 0x39, 0x2b]));
        assert_eq!(parse_hex(" #f80 "), Some([0xff, 0x88, 0x00]));
        for bad in [
            "", "#", "#12345", "#1234567", "#ggg", "#+12345", "#é12345", "red",
        ] {
            assert_eq!(parse_hex(bad), None, "{bad:?}");
        }
        assert_eq!(parse_hex(&hex([1, 2, 3])), Some([1, 2, 3]));
    }

    #[test]
    fn matches_published_oklab_values() {
        // Reference values from Ottosson's OKLab post (sRGB primaries and white).
        let white = Oklab::from_srgb([255, 255, 255]);
        assert!(
            close(white.l, 1.0) && close(white.a, 0.0) && close(white.b, 0.0),
            "{white:?}"
        );
        let red = Oklab::from_srgb([255, 0, 0]);
        assert!(
            close(red.l, 0.628) && close(red.a, 0.2249) && close(red.b, 0.1258),
            "{red:?}"
        );
        let green = Oklab::from_srgb([0, 255, 0]);
        assert!(close(green.l, 0.8664) && close(green.a, -0.2339) && close(green.b, 0.1795));
        let blue = Oklab::from_srgb([0, 0, 255]);
        assert!(close(blue.l, 0.452) && close(blue.a, -0.0325) && close(blue.b, -0.3115));
        assert_eq!(Oklab::from_srgb([0, 0, 0]), Oklab::default());
    }

    #[test]
    fn every_srgb_color_round_trips_within_one_step() {
        for r in (0..=255).step_by(5) {
            for g in (0..=255).step_by(5) {
                for b in (0..=255).step_by(5) {
                    let back = Oklab::from_srgb([r, g, b]).to_srgb();
                    for (x, y) in [r, g, b].into_iter().zip(back) {
                        assert!(x.abs_diff(y) <= 1, "{:?} -> {back:?}", [r, g, b]);
                    }
                }
            }
        }
    }

    #[test]
    fn grays_have_no_chroma_and_vivid_colors_do() {
        assert!(Oklab::from_srgb([128, 128, 128]).chroma() < 1e-4);
        assert!(Oklab::from_srgb([255, 0, 0]).chroma() > 0.25);
    }

    #[test]
    fn formats_lowercase_hex() {
        assert_eq!(hex([255, 10, 171]), "#ff0aab");
    }
}
