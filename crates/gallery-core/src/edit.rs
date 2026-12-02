//! The edit operation algebra, crop geometry, and rendering.
//!
//! An edit is a [`Transform`] (rotation and flips) plus an optional [`CropRect`]. Both are
//! defined in the *visual* coordinate space: the image as the user sees it after EXIF orientation
//! has been applied. Nothing here touches the filesystem; saving lives in [`crate::save`].
//!
//! # The algebra
//!
//! The eight combinations of 90° rotations and flips form the dihedral group D4. A [`Transform`]
//! is one of its elements, stored as a signed 2×2 permutation matrix acting on centred pixel
//! coordinates (x right, y down). Applying a user operation *after* the current transform is
//! matrix multiplication, so composition is associative, every element has an inverse, and four
//! quarter-turns are the identity by construction rather than by convention.
//!
//! Every element is also exactly "mirror horizontally (or not), then rotate clockwise by `k`
//! quarter turns", which is the form used for rendering and sent over the IPC boundary
//! ([`Transform::decompose`] / [`Transform::from_parts`]).

use image::DynamicImage;

use crate::error::{CoreError, CoreResult};

/// A rotation/flip element of D4 as a matrix `[[a, b], [c, d]]` over `{-1, 0, 1}`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Transform {
    a: i8,
    b: i8,
    c: i8,
    d: i8,
}

impl Default for Transform {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Transform {
    pub const IDENTITY: Self = Self {
        a: 1,
        b: 0,
        c: 0,
        d: 1,
    };
    /// One clockwise quarter turn: a point on the right edge moves to the bottom.
    pub const ROTATE_CW: Self = Self {
        a: 0,
        b: -1,
        c: 1,
        d: 0,
    };
    pub const ROTATE_CCW: Self = Self {
        a: 0,
        b: 1,
        c: -1,
        d: 0,
    };
    pub const FLIP_HORIZONTAL: Self = Self {
        a: -1,
        b: 0,
        c: 0,
        d: 1,
    };
    pub const FLIP_VERTICAL: Self = Self {
        a: 1,
        b: 0,
        c: 0,
        d: -1,
    };

    /// `self` applied first, then `next` (matrix product `next × self`).
    pub fn then(self, next: Self) -> Self {
        Self {
            a: next.a * self.a + next.b * self.c,
            b: next.a * self.b + next.b * self.d,
            c: next.c * self.a + next.d * self.c,
            d: next.c * self.b + next.d * self.d,
        }
    }

    /// The transform that undoes this one.
    pub fn inverse(self) -> Self {
        // Signed permutation matrices are orthogonal: the inverse is the transpose.
        Self {
            a: self.a,
            b: self.c,
            c: self.b,
            d: self.d,
        }
    }

    pub fn rotated_cw(self) -> Self {
        self.then(Self::ROTATE_CW)
    }

    pub fn rotated_ccw(self) -> Self {
        self.then(Self::ROTATE_CCW)
    }

    pub fn flipped_horizontally(self) -> Self {
        self.then(Self::FLIP_HORIZONTAL)
    }

    pub fn flipped_vertically(self) -> Self {
        self.then(Self::FLIP_VERTICAL)
    }

    pub fn is_identity(self) -> bool {
        self == Self::IDENTITY
    }

    /// Whether the transform swaps width and height (an odd number of quarter turns).
    pub fn swaps_axes(self) -> bool {
        self.a == 0
    }

    /// `(quarter_turns, mirrored)`: mirror horizontally first when `mirrored`, then rotate
    /// clockwise by `quarter_turns` (0–3). Unique for every element.
    pub fn decompose(self) -> (u8, bool) {
        for mirrored in [false, true] {
            for turns in 0..4u8 {
                if Self::from_parts(turns, mirrored) == self {
                    return (turns, mirrored);
                }
            }
        }
        unreachable!("every signed permutation matrix with determinant ±1 is in D4")
    }

    pub fn from_parts(quarter_turns: u8, mirrored: bool) -> Self {
        let mut transform = if mirrored {
            Self::FLIP_HORIZONTAL
        } else {
            Self::IDENTITY
        };
        for _ in 0..(quarter_turns % 4) {
            transform = transform.then(Self::ROTATE_CW);
        }
        transform
    }

    /// Visual size after the transform, for a source of `width × height`.
    pub fn output_size(self, width: u32, height: u32) -> (u32, u32) {
        if self.swaps_axes() {
            (height, width)
        } else {
            (width, height)
        }
    }

    /// Apply to pixels. Uses the same primitives the algebra is defined by.
    pub fn apply(self, image: DynamicImage) -> DynamicImage {
        let (turns, mirrored) = self.decompose();
        let image = if mirrored { image.fliph() } else { image };
        match turns {
            1 => image.rotate90(),
            2 => image.rotate180(),
            3 => image.rotate270(),
            _ => image,
        }
    }
}

/// A crop rectangle as fractions of the visual image: `x`, `y` is the top-left corner and `w`,
/// `h` the size, all in `[0, 1]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CropRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Integer pixel bounds of a crop: `[x, x + width) × [y, y + height)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PixelRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl CropRect {
    /// Validate and clamp to the unit square. Rejects non-finite values and rectangles with no
    /// area; a rectangle partly outside the image is clamped, not rejected.
    pub fn new(x: f64, y: f64, w: f64, h: f64) -> CoreResult<Self> {
        if ![x, y, w, h].iter().all(|value| value.is_finite()) {
            return Err(CoreError::InvalidEdit(
                "crop contains a non-finite value".into(),
            ));
        }
        if w <= 0.0 || h <= 0.0 {
            return Err(CoreError::InvalidEdit("crop has no area".into()));
        }

        let x0 = x.clamp(0.0, 1.0);
        let y0 = y.clamp(0.0, 1.0);
        let x1 = (x + w).clamp(0.0, 1.0);
        let y1 = (y + h).clamp(0.0, 1.0);
        if x1 <= x0 || y1 <= y0 {
            return Err(CoreError::InvalidEdit("crop is outside the image".into()));
        }

        Ok(Self {
            x: x0,
            y: y0,
            w: x1 - x0,
            h: y1 - y0,
        })
    }

    /// Whether this crop selects the whole image (so saving can skip cropping).
    pub fn is_full(&self, width: u32, height: u32) -> bool {
        self.to_pixels(width, height).is_ok_and(|rect| {
            rect.x == 0 && rect.y == 0 && rect.width == width && rect.height == height
        })
    }

    /// Convert to integer pixel bounds for an image of `width × height`.
    ///
    /// **Rounding rule:** each *edge* is rounded to the nearest pixel boundary (halves away from
    /// zero) and the size is the difference of the rounded edges. Rounding edges rather than the
    /// size keeps adjacent crops tiling exactly. Edges are clamped to the image. A crop that
    /// would contain zero pixels is an error; it is never silently widened.
    pub fn to_pixels(&self, width: u32, height: u32) -> CoreResult<PixelRect> {
        if width == 0 || height == 0 {
            return Err(CoreError::InvalidEdit("image has no pixels".into()));
        }
        let edge = |fraction: f64, extent: u32| -> u32 {
            (fraction * f64::from(extent))
                .round()
                .clamp(0.0, f64::from(extent)) as u32
        };

        let x0 = edge(self.x, width);
        let y0 = edge(self.y, height);
        let x1 = edge(self.x + self.w, width);
        let y1 = edge(self.y + self.h, height);

        if x1 <= x0 || y1 <= y0 {
            return Err(CoreError::InvalidEdit("crop contains no pixels".into()));
        }

        Ok(PixelRect {
            x: x0,
            y: y0,
            width: x1 - x0,
            height: y1 - y0,
        })
    }
}

/// Everything the user changed, in visual space. Edit state is in memory until saved.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct EditState {
    pub transform: Transform,
    pub crop: Option<CropRect>,
}

impl EditState {
    pub fn rotation_only(clockwise: bool) -> Self {
        Self {
            transform: if clockwise {
                Transform::ROTATE_CW
            } else {
                Transform::ROTATE_CCW
            },
            crop: None,
        }
    }

    /// True when nothing would change.
    pub fn is_noop(&self, width: u32, height: u32) -> bool {
        self.transform.is_identity() && self.crop.is_none_or(|crop| crop.is_full(width, height))
    }

    /// Rotation and flips only: a candidate for a lossless JPEG transform.
    pub fn is_transform_only(&self, width: u32, height: u32) -> bool {
        !self.transform.is_identity() && self.crop.is_none_or(|crop| crop.is_full(width, height))
    }

    /// Apply to an image that is already in visual (EXIF-upright) orientation.
    pub fn render(&self, image: DynamicImage) -> CoreResult<DynamicImage> {
        let transformed = self.transform.apply(image);
        let Some(crop) = self.crop else {
            return Ok(transformed);
        };
        let rect = crop.to_pixels(transformed.width(), transformed.height())?;
        if rect.x == 0
            && rect.y == 0
            && rect.width == transformed.width()
            && rect.height == transformed.height()
        {
            return Ok(transformed);
        }
        Ok(transformed.crop_imm(rect.x, rect.y, rect.width, rect.height))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{GenericImageView, Rgb, RgbImage};

    /// 3 × 2 with a distinct colour in every pixel, so any mapping error shows up.
    fn probe() -> DynamicImage {
        let mut image = RgbImage::new(3, 2);
        for y in 0..2u32 {
            for x in 0..3u32 {
                image.put_pixel(
                    x,
                    y,
                    Rgb([(x * 80) as u8, (y * 120) as u8, (x + y * 3) as u8 * 30]),
                );
            }
        }
        DynamicImage::ImageRgb8(image)
    }

    fn pixels(image: &DynamicImage) -> Vec<[u8; 3]> {
        image.to_rgb8().pixels().map(|p| p.0).collect()
    }

    fn all_elements() -> Vec<Transform> {
        let mut seen = vec![Transform::IDENTITY];
        let mut frontier = vec![Transform::IDENTITY];
        while let Some(current) = frontier.pop() {
            for next in [
                current.rotated_cw(),
                current.rotated_ccw(),
                current.flipped_horizontally(),
                current.flipped_vertically(),
            ] {
                if !seen.contains(&next) {
                    seen.push(next);
                    frontier.push(next);
                }
            }
        }
        seen
    }

    #[test]
    fn the_operations_generate_exactly_eight_distinct_transforms() {
        assert_eq!(all_elements().len(), 8);
    }

    #[test]
    fn four_rotations_are_the_identity() {
        let mut transform = Transform::IDENTITY;
        for _ in 0..4 {
            transform = transform.rotated_cw();
        }
        assert!(transform.is_identity());

        let mut transform = Transform::IDENTITY;
        for _ in 0..4 {
            transform = transform.rotated_ccw();
        }
        assert!(transform.is_identity());
    }

    #[test]
    fn rotating_both_ways_cancels() {
        for element in all_elements() {
            assert_eq!(element.rotated_cw().rotated_ccw(), element);
            assert_eq!(element.rotated_ccw().rotated_cw(), element);
        }
    }

    #[test]
    fn flipping_twice_is_the_identity() {
        for element in all_elements() {
            assert_eq!(
                element.flipped_horizontally().flipped_horizontally(),
                element
            );
            assert_eq!(element.flipped_vertically().flipped_vertically(), element);
        }
    }

    #[test]
    fn both_flips_equal_a_half_turn() {
        assert_eq!(
            Transform::IDENTITY
                .flipped_horizontally()
                .flipped_vertically(),
            Transform::IDENTITY.rotated_cw().rotated_cw()
        );
    }

    #[test]
    fn a_flip_reverses_the_direction_of_later_rotations() {
        // Rotating a mirrored image clockwise equals mirroring a counter-clockwise rotation.
        let left = Transform::IDENTITY.flipped_horizontally().rotated_cw();
        let right = Transform::IDENTITY.rotated_ccw().flipped_horizontally();
        assert_eq!(left, right);
        assert_ne!(
            Transform::IDENTITY.flipped_horizontally().rotated_cw(),
            Transform::IDENTITY.rotated_cw().flipped_horizontally()
        );
    }

    #[test]
    fn composition_is_associative_and_every_element_has_an_inverse() {
        let elements = all_elements();
        for &a in &elements {
            assert!(a.then(a.inverse()).is_identity());
            assert!(a.inverse().then(a).is_identity());
            for &b in &elements {
                for &c in &elements {
                    assert_eq!(a.then(b).then(c), a.then(b.then(c)));
                }
            }
        }
    }

    #[test]
    fn decompose_and_from_parts_round_trip_for_every_element() {
        for element in all_elements() {
            let (turns, mirrored) = element.decompose();
            assert!(turns < 4);
            assert_eq!(Transform::from_parts(turns, mirrored), element);
        }
    }

    #[test]
    fn output_size_swaps_only_for_odd_quarter_turns() {
        assert_eq!(Transform::IDENTITY.output_size(30, 20), (30, 20));
        assert_eq!(Transform::ROTATE_CW.output_size(30, 20), (20, 30));
        assert_eq!(
            Transform::ROTATE_CW.rotated_cw().output_size(30, 20),
            (30, 20)
        );
        assert_eq!(Transform::FLIP_VERTICAL.output_size(30, 20), (30, 20));
    }

    /// The algebra and the pixels must agree: applying any sequence of user operations one at a
    /// time to the pixels gives the same image as composing the matrices and rendering once.
    #[test]
    fn matrix_composition_matches_applying_each_operation_to_the_pixels() {
        type Step = (fn(Transform) -> Transform, fn(DynamicImage) -> DynamicImage);
        let steps: [Step; 4] = [
            (Transform::rotated_cw, |image| image.rotate90()),
            (Transform::rotated_ccw, |image| image.rotate270()),
            (Transform::flipped_horizontally, |image| image.fliph()),
            (Transform::flipped_vertically, |image| image.flipv()),
        ];

        // Every sequence of up to four operations: 4 + 16 + 64 + 256 cases.
        let mut sequences: Vec<Vec<usize>> = vec![vec![]];
        for length in 1..=4 {
            let previous: Vec<_> = sequences
                .iter()
                .filter(|s| s.len() == length - 1)
                .cloned()
                .collect();
            for sequence in previous {
                for step in 0..steps.len() {
                    let mut next = sequence.clone();
                    next.push(step);
                    sequences.push(next);
                }
            }
        }

        for sequence in sequences {
            let mut transform = Transform::IDENTITY;
            let mut expected = probe();
            for &index in &sequence {
                transform = (steps[index].0)(transform);
                expected = (steps[index].1)(expected);
            }
            let actual = transform.apply(probe());
            assert_eq!(
                actual.dimensions(),
                expected.dimensions(),
                "sequence {sequence:?}"
            );
            assert_eq!(pixels(&actual), pixels(&expected), "sequence {sequence:?}");
        }
    }

    #[test]
    fn four_quarter_turns_return_identical_pixels() {
        let mut image = probe();
        let mut transform = Transform::IDENTITY;
        for _ in 0..4 {
            transform = transform.rotated_cw();
            image = Transform::ROTATE_CW.apply(image);
        }
        assert_eq!(pixels(&image), pixels(&probe()));
        assert_eq!(pixels(&transform.apply(probe())), pixels(&probe()));
    }

    // ---- crop geometry ----------------------------------------------------------------

    #[test]
    fn crop_rejects_empty_and_non_finite_rectangles() {
        for (x, y, w, h) in [
            (0.0, 0.0, 0.0, 0.5),
            (0.0, 0.0, 0.5, 0.0),
            (0.0, 0.0, -0.5, 0.5),
            (f64::NAN, 0.0, 0.5, 0.5),
            (0.0, f64::INFINITY, 0.5, 0.5),
            (1.5, 0.0, 0.5, 0.5),
            (-1.0, 0.0, 0.5, 0.5),
        ] {
            assert!(CropRect::new(x, y, w, h).is_err(), "{x},{y},{w},{h}");
        }
    }

    #[test]
    fn crop_is_clamped_to_the_image() {
        let crop = CropRect::new(-0.2, 0.5, 0.6, 0.8).expect("crop");
        let close = |left: f64, right: f64| (left - right).abs() < 1e-12;
        assert!(close(crop.x, 0.0) && close(crop.y, 0.5));
        assert!(close(crop.w, 0.4) && close(crop.h, 0.5), "{crop:?}");
    }

    #[test]
    fn crop_pixel_bounds_round_each_edge_to_the_nearest_pixel() {
        // 10 × 10 image, crop from 0.25 to 0.75: edges 2.5 -> 3 and 7.5 -> 8 (half away from 0).
        let crop = CropRect::new(0.25, 0.25, 0.5, 0.5).expect("crop");
        assert_eq!(
            crop.to_pixels(10, 10).expect("pixels"),
            PixelRect {
                x: 3,
                y: 3,
                width: 5,
                height: 5
            }
        );
    }

    #[test]
    fn crop_pixel_bounds_cover_known_cases() {
        type Case = ((f64, f64, f64, f64), (u32, u32), PixelRect);
        let cases: [Case; 5] = [
            (
                (0.0, 0.0, 1.0, 1.0),
                (4000, 3000),
                PixelRect {
                    x: 0,
                    y: 0,
                    width: 4000,
                    height: 3000,
                },
            ),
            (
                (0.5, 0.0, 0.5, 1.0),
                (101, 50),
                PixelRect {
                    x: 51,
                    y: 0,
                    width: 50,
                    height: 50,
                },
            ),
            (
                (0.1, 0.2, 0.3, 0.4),
                (1000, 500),
                PixelRect {
                    x: 100,
                    y: 100,
                    width: 300,
                    height: 200,
                },
            ),
            (
                (0.0, 0.0, 0.34, 0.34),
                (100, 100),
                PixelRect {
                    x: 0,
                    y: 0,
                    width: 34,
                    height: 34,
                },
            ),
            (
                (0.999, 0.999, 0.001, 0.001),
                (1000, 1000),
                PixelRect {
                    x: 999,
                    y: 999,
                    width: 1,
                    height: 1,
                },
            ),
        ];
        for ((x, y, w, h), (width, height), expected) in cases {
            let crop = CropRect::new(x, y, w, h).expect("crop");
            assert_eq!(
                crop.to_pixels(width, height).expect("pixels"),
                expected,
                "{x},{y},{w},{h}"
            );
        }
    }

    #[test]
    fn adjacent_crops_tile_the_image_exactly() {
        // Because edges (not sizes) are rounded, two crops sharing an edge never overlap or leave
        // a gap, whatever the image size.
        for width in [7u32, 100, 101, 4001] {
            let left = CropRect::new(0.0, 0.0, 1.0 / 3.0, 1.0).expect("left");
            let right = CropRect::new(1.0 / 3.0, 0.0, 2.0 / 3.0, 1.0).expect("right");
            let l = left.to_pixels(width, 10).expect("left px");
            let r = right.to_pixels(width, 10).expect("right px");
            assert_eq!(l.x + l.width, r.x, "width {width}");
            assert_eq!(r.x + r.width, width, "width {width}");
        }
    }

    #[test]
    fn a_crop_that_rounds_to_zero_pixels_is_refused_not_widened() {
        let crop = CropRect::new(0.5, 0.5, 0.0004, 0.0004).expect("valid fraction");
        assert!(crop.to_pixels(1000, 1000).is_err());
        // The same fraction is fine on a larger image.
        assert!(crop.to_pixels(20_000, 20_000).is_ok());
    }

    #[test]
    fn a_full_image_crop_counts_as_no_crop() {
        let full = CropRect::new(0.0, 0.0, 1.0, 1.0).expect("full");
        assert!(full.is_full(640, 480));
        let nearly = CropRect::new(0.0, 0.0, 0.9999, 1.0).expect("nearly");
        assert!(
            nearly.is_full(640, 480),
            "rounds to every pixel at this size"
        );
        let partial = CropRect::new(0.0, 0.0, 0.5, 1.0).expect("half");
        assert!(!partial.is_full(640, 480));
    }

    #[test]
    fn rendering_crops_in_the_transformed_space() {
        // Rotate the 3 × 2 probe clockwise (becomes 2 × 3), then crop the top row of that
        // rotated image: the crop is defined after the transform, not on the source.
        let state = EditState {
            transform: Transform::ROTATE_CW,
            crop: Some(CropRect::new(0.0, 0.0, 1.0, 1.0 / 3.0).expect("crop")),
        };
        let rendered = state.render(probe()).expect("render");

        let expected = probe().rotate90().crop_imm(0, 0, 2, 1);
        assert_eq!(rendered.dimensions(), (2, 1));
        assert_eq!(pixels(&rendered), pixels(&expected));
    }

    #[test]
    fn noop_and_transform_only_detection() {
        assert!(EditState::default().is_noop(10, 10));
        assert!(!EditState::rotation_only(true).is_noop(10, 10));
        assert!(EditState::rotation_only(true).is_transform_only(10, 10));
        let cropped = EditState {
            transform: Transform::IDENTITY,
            crop: Some(CropRect::new(0.0, 0.0, 0.5, 0.5).expect("crop")),
        };
        assert!(!cropped.is_noop(10, 10));
        assert!(!cropped.is_transform_only(10, 10));
    }
}
