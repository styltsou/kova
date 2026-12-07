//! Port of the Gemma 4 image processor used by EmbeddingGemma 2
//! (transformers.js `image_processing_gemma4.js`, pinned in the T1 results).
//!
//! Resize to a multiple of `patch * pool` pixels on each side while keeping the aspect ratio and
//! staying within `max_soft_tokens * pool²` patches, scale to 0..1 (no mean/std), cut into 16×16
//! patches in (dy, dx, channel) order, and pad to `max_patches` with zeros and position −1.

use anyhow::{Result, bail};
use fast_image_resize::images::Image;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::RgbImage;

pub const PATCH: usize = 16;
pub const POOL: usize = 3;
pub const CHANNELS: usize = 3;
pub const PATCH_DIM: usize = PATCH * PATCH * CHANNELS;

pub struct ImageInput {
    /// `max_patches × PATCH_DIM`, zero-padded.
    pub patches: Vec<f32>,
    /// `max_patches × 2` as (column, row), −1 for padding.
    pub positions: Vec<i64>,
    pub max_patches: usize,
    pub soft_tokens: usize,
    #[allow(dead_code)]
    pub size: (u32, u32),
}

/// Target (height, width), as `get_aspect_ratio_preserving_size` computes it.
pub fn target_size(height: u32, width: u32, max_patches: usize) -> Result<(u32, u32)> {
    let (h, w) = (height as f64, width as f64);
    let target_px = (max_patches * PATCH * PATCH) as f64;
    let factor = (target_px / (h * w)).sqrt();
    let side = (POOL * PATCH) as f64;
    let mut th = ((factor * h) / side).floor() * side;
    let mut tw = ((factor * w) / side).floor() * side;
    if th == 0.0 && tw == 0.0 {
        bail!("image too small to resize: {width}×{height}");
    }
    let max_side = ((max_patches / (POOL * POOL)) as f64).floor() * side;
    if th == 0.0 {
        th = side;
        tw = ((w / h).floor() * side).min(max_side);
    } else if tw == 0.0 {
        tw = side;
        th = ((h / w).floor() * side).min(max_side);
    }
    Ok((th as u32, tw as u32))
}

pub fn preprocess(image: &RgbImage, max_soft_tokens: usize) -> Result<ImageInput> {
    let max_patches = max_soft_tokens * POOL * POOL;
    let (th, tw) = target_size(image.height(), image.width(), max_patches)?;
    let resized: Vec<u8> = if (th, tw) == (image.height(), image.width()) {
        image.as_raw().clone()
    } else {
        let src = Image::from_vec_u8(
            image.width(),
            image.height(),
            image.as_raw().clone(),
            PixelType::U8x3,
        )?;
        let mut dst = Image::new(tw, th, PixelType::U8x3);
        // Catmull-Rom convolution is PIL's antialiased BICUBIC (the processor's resample=3).
        let options =
            ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::CatmullRom));
        Resizer::new().resize(&src, &mut dst, &options)?;
        dst.into_vec()
    };
    Ok(patchify(
        &resized,
        th as usize,
        tw as usize,
        max_patches,
        (tw, th),
    ))
}

/// Patches from 8-bit HWC pixels, already at a valid size.
pub fn patchify(
    hwc: &[u8],
    height: usize,
    width: usize,
    max_patches: usize,
    size: (u32, u32),
) -> ImageInput {
    let ph_count = height / PATCH;
    let pw_count = width / PATCH;
    let mut patches = vec![0f32; max_patches * PATCH_DIM];
    let mut out = 0;
    for ph in 0..ph_count {
        for pw in 0..pw_count {
            for dy in 0..PATCH {
                let row = (ph * PATCH + dy) * width * CHANNELS + pw * PATCH * CHANNELS;
                for value in &hwc[row..row + PATCH * CHANNELS] {
                    patches[out] = *value as f32 * (1.0 / 255.0);
                    out += 1;
                }
            }
        }
    }
    let mut positions = vec![-1i64; max_patches * 2];
    let mut idx = 0;
    for row in 0..ph_count {
        for col in 0..pw_count {
            positions[idx] = col as i64;
            positions[idx + 1] = row as i64;
            idx += 2;
        }
    }
    ImageInput {
        patches,
        positions,
        max_patches,
        soft_tokens: ph_count * pw_count / (POOL * POOL),
        size,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_sizes_are_multiples_of_48_within_budget() {
        for (h, w) in [
            (3000, 4000),
            (1080, 1920),
            (4000, 1000),
            (50, 5000),
            (768, 768),
        ] {
            let (th, tw) = target_size(h, w, 280 * 9).unwrap();
            assert_eq!(th % 48, 0);
            assert_eq!(tw % 48, 0);
            assert!((th / 16) * (tw / 16) <= 280 * 9, "{h}×{w} → {th}×{tw}");
        }
    }

    #[test]
    fn square_image_uses_its_budget() {
        // 2520 patches → sqrt(645120) ≈ 803 px → 768 px (16 × 48).
        assert_eq!(target_size(1000, 1000, 2520).unwrap(), (768, 768));
    }
}
