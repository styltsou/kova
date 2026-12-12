//! Palette behavior on generated images. mnemee's extractor had no tests to port.

use std::collections::HashSet;
use std::io::Cursor;

use image::{DynamicImage, Rgb, RgbImage, Rgba, RgbaImage};

use super::*;

const BLUE: [u8; 3] = [30, 80, 200];
const ORANGE: [u8; 3] = [230, 130, 40];
const GRAY: [u8; 3] = [128, 128, 128];
const RED: [u8; 3] = [220, 20, 30];

/// A 683 × 512 image (a 4:3 photo's 512 bucket) filled by `paint(x, y)`.
fn image(paint: impl Fn(u32, u32) -> [u8; 3]) -> DynamicImage {
    DynamicImage::ImageRgb8(RgbImage::from_fn(683, 512, |x, y| Rgb(paint(x, y))))
}

/// Deterministic sensor-like noise of about ±`amount` per channel.
fn noisy(color: [u8; 3], x: u32, y: u32, amount: i32) -> [u8; 3] {
    let mut index = 0;
    color.map(|channel| {
        index += 1;
        let hash = (x.wrapping_mul(73_856_093) ^ y.wrapping_mul(19_349_663) ^ (index * 83_492_791))
            % 1_000;
        let offset = (hash as i32 * (2 * amount + 1)) / 1_000 - amount;
        (i32::from(channel) + offset).clamp(0, 255) as u8
    })
}

fn find(palette: &[PaletteColor], target: [u8; 3]) -> &PaletteColor {
    let target = Oklab::from_srgb(target);
    palette
        .iter()
        .min_by(|x, y| {
            x.oklab
                .distance(target)
                .total_cmp(&y.oklab.distance(target))
        })
        .expect("palette is not empty")
}

#[test]
fn two_flat_colors_are_found_with_their_coverage() {
    let palette = extract_palette(&image(|x, _| if x < 478 { BLUE } else { ORANGE }));
    assert_eq!(palette.len(), 2, "{palette:?}");
    let blue = find(&palette, BLUE);
    let orange = find(&palette, ORANGE);
    // Snapped to real pixels, so the exact values come back.
    assert_eq!((blue.rgb, orange.rgb), (BLUE, ORANGE));
    assert!((blue.coverage - 0.7).abs() < 0.01, "{}", blue.coverage);
    assert!((orange.coverage - 0.3).abs() < 0.01, "{}", orange.coverage);
}

#[test]
fn a_small_vivid_detail_survives_as_an_accent() {
    // A 30 × 30 red patch: 0.26 % of a gray, slightly noisy photo.
    let palette = extract_palette(&image(|x, y| {
        if (300..330).contains(&x) && (200..230).contains(&y) {
            RED
        } else {
            noisy(GRAY, x, y, 6)
        }
    }));
    let red = find(&palette, RED);
    assert!(
        red.oklab.distance(Oklab::from_srgb(RED)) < 0.03,
        "{palette:?}"
    );
    assert!(red.accent);
    assert!(red.coverage < 0.01);
}

#[test]
fn snapped_colors_are_pixels_of_the_photo() {
    let photo = image(|x, y| noisy([(x * 255 / 683) as u8, (y / 2) as u8, 140], x, y, 20));
    let pixels: HashSet<[u8; 3]> = photo.to_rgb8().pixels().map(|pixel| pixel.0).collect();
    for snap in [Snap::Nearest, Snap::Vivid] {
        let options = PaletteOptions {
            snap,
            ..PaletteOptions::default()
        };
        for color in extract_palette_with(&photo, &options) {
            assert!(pixels.contains(&color.rgb), "{snap:?} {}", color.hex());
            assert_eq!(color.oklab, Oklab::from_srgb(color.rgb));
        }
    }
}

#[test]
fn the_same_photo_always_gives_the_same_palette() {
    let photo = image(|x, y| noisy([(x / 3) as u8, (y / 2) as u8, 90], x, y, 25));
    assert_eq!(extract_palette(&photo), extract_palette(&photo));
}

#[test]
fn transparent_pixels_are_ignored() {
    let half = RgbaImage::from_fn(600, 512, |x, _| {
        if x < 300 {
            Rgba([RED[0], RED[1], RED[2], 0])
        } else {
            Rgba([BLUE[0], BLUE[1], BLUE[2], 255])
        }
    });
    let palette = extract_palette(&DynamicImage::ImageRgba8(half));
    assert!(palette.iter().all(|color| color.rgb == BLUE), "{palette:?}");

    let clear = RgbaImage::from_pixel(64, 64, Rgba([0, 0, 0, 0]));
    assert!(extract_palette(&DynamicImage::ImageRgba8(clear)).is_empty());
}

#[test]
fn palettes_are_bounded_ordered_and_cover_the_photo() {
    // Twelve vivid bands: more colors than a palette keeps.
    let photo = image(|x, y| {
        let band = x * 12 / 683;
        let hue = band as f32 / 12.0 * std::f32::consts::TAU;
        let color = Oklab {
            l: 0.65,
            a: 0.15 * hue.cos(),
            b: 0.15 * hue.sin(),
        };
        noisy(color.to_srgb(), x, y, 4)
    });
    let palette = extract_palette(&photo);
    assert!(!palette.is_empty() && palette.len() <= MAX_COLORS);
    assert!(
        palette
            .windows(2)
            .all(|pair| pair[0].salience >= pair[1].salience)
    );
    let total: f32 = palette.iter().map(|color| color.coverage).sum();
    assert!(total <= 1.0 + 1e-4 && total > 0.9, "{total}");
    assert_eq!(
        display_colors(&palette).len(),
        DISPLAY_COLORS.min(palette.len())
    );
    for color in &palette {
        assert!((0.0..=1.0).contains(&color.salience));
    }
}

#[test]
fn fewer_samples_give_the_palette_mnemees_counts_give() {
    let photo = image(|x, y| {
        let base = match (x * 3 / 683, y * 2 / 512) {
            (0, 0) => [200, 60, 50],
            (1, 0) => [40, 120, 180],
            (2, 0) => [230, 220, 200],
            (0, _) => [60, 140, 70],
            (1, _) => [30, 30, 35],
            _ => [240, 180, 30],
        };
        noisy(base, x, y, 15)
    });
    let reduced = extract_palette_with(
        &photo,
        &PaletteOptions {
            snap: Snap::Mean,
            ..PaletteOptions::default()
        },
    );
    let full = extract_palette_with(&photo, &PaletteOptions::mnemee());
    assert_eq!(reduced.len(), full.len(), "{reduced:?}\n{full:?}");
    for color in &full {
        let matched = find(&reduced, color.rgb);
        assert!(
            matched.oklab.distance(color.oklab) < 0.01,
            "{}",
            color.hex()
        );
        assert!((matched.coverage - color.coverage).abs() < 0.02);
    }
}

#[test]
fn a_cached_thumbnail_gives_nearly_the_same_palette_as_fresh_pixels() {
    // The thumbnail worker sees pixels before JPEG encoding; a later palette may be computed from
    // the cached JPEG instead. On noisy areas the clusters fall differently (measured up to 0.05
    // apart), which search's matching (σ 0.075) tolerates; T2 avoids it by always computing from
    // the decoded thumbnail.
    let photo = image(|x, y| {
        let base = if y < 200 {
            [120, 170, 230]
        } else {
            [70, 110, 50]
        };
        noisy(base, x, y, 18)
    });
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 82)
        .encode_image(&photo)
        .expect("encode");
    let cached = image::load(Cursor::new(jpeg), image::ImageFormat::Jpeg).expect("decode");

    let fresh = extract_palette(&photo);
    let from_cache = extract_palette(&cached);
    for color in fresh.iter().filter(|color| color.coverage > 0.05) {
        let matched = find(&from_cache, color.rgb);
        assert!(
            matched.oklab.distance(color.oklab) < 0.06,
            "{}",
            color.hex()
        );
    }
}
