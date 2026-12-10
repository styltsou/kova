//! EmbeddingGemma 2 (`onnx-community/embeddinggemma-2-ONNX`, 8-bit), as verified in T1.
//!
//! There is no standalone image tower. An image goes through the vision encoder (16 × 16 patches
//! → one 512-wide soft token per 3 × 3 patches), then through the text model as
//! `<bos><|image><|image|>×N<image|>` with the soft tokens placed at the `<|image|>` positions. A
//! query goes through the same text model, prefixed `task: search result | query: `. The export
//! pools, projects to 768 and L2-normalizes itself (`sentence_embedding`); the result is normalized
//! again here only to absorb rounding. T1 matched the reference exactly on token ids and graphs
//! (cosine 1.000000), and to 0.999–1.000 against PIL-resized input on whole images.
//!
//! Image preprocessing is the Gemma 4 image processor: keep the aspect ratio, resize so both sides
//! are multiples of 48 px within `soft_tokens × 9` patches (Catmull-Rom convolution: PIL's
//! antialiased bicubic, the processor's resample=3), scale to 0..1 with no mean or std, cut into
//! patches in (row, column, channel) order, and pad with zero patches at position −1.

use std::path::Path;

use fast_image_resize::images::Image;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use gallery_core::CoreResult;
use gallery_core::retrieval::{Embedder, ModelSpec};
use image::RgbImage;
use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use tokenizers::Tokenizer;

use crate::{failed, normalized, session};

pub const PATCH: usize = 16;
/// Patches per soft token along each side.
pub const POOL: usize = 3;
pub const PATCH_DIM: usize = PATCH * PATCH * 3;
/// Width of one soft token.
pub const HIDDEN: usize = 512;
pub const QUERY_PREFIX: &str = "task: search result | query: ";
const BEGIN_IMAGE: &str = "<|image>";
const IMAGE: &str = "<|image|>";
const END_IMAGE: &str = "<image|>";

const VISION_GRAPH: &str = "onnx/vision_encoder_quantized.onnx";
const TEXT_GRAPH: &str = "onnx/model_quantized.onnx";
const VISION_INPUTS: [&str; 2] = ["pixel_values", "pixel_position_ids"];
const TEXT_INPUTS: [&str; 5] = [
    "input_ids",
    "attention_mask",
    "image_features",
    "video_features",
    "audio_features",
];
const TEXT_OUTPUT: &str = "sentence_embedding";

/// One image as the vision encoder takes it.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageInput {
    /// `max_patches × PATCH_DIM` values in 0..1, zero-padded.
    pub patches: Vec<f32>,
    /// `max_patches × 2` as (column, row); −1 for padding.
    pub positions: Vec<i64>,
    pub max_patches: usize,
    /// Soft tokens the encoder will produce for the real patches.
    pub soft_tokens: usize,
    /// The resized image, width × height.
    pub size: (u32, u32),
}

/// The resized (height, width) for an image, as the processor's
/// `get_aspect_ratio_preserving_size` computes it: both sides multiples of `PATCH × POOL`, at
/// most `max_patches` patches.
pub fn target_size(height: u32, width: u32, max_patches: usize) -> CoreResult<(u32, u32)> {
    if height == 0 || width == 0 {
        return Err(failed("empty image"));
    }
    let (h, w) = (f64::from(height), f64::from(width));
    let target_px = (max_patches * PATCH * PATCH) as f64;
    let factor = (target_px / (h * w)).sqrt();
    let side = (POOL * PATCH) as f64;
    let mut th = ((factor * h) / side).floor() * side;
    let mut tw = ((factor * w) / side).floor() * side;
    let max_side = ((max_patches / (POOL * POOL)) as f64).floor() * side;
    if th == 0.0 && tw == 0.0 {
        return Err(failed("image is too small"));
    }
    if th == 0.0 {
        th = side;
        tw = ((w / h).floor() * side).min(max_side);
    } else if tw == 0.0 {
        tw = side;
        th = ((h / w).floor() * side).min(max_side);
    }
    Ok((th as u32, tw as u32))
}

/// The largest short side [`target_size`] can produce for `soft_tokens`: a square image's.
pub fn largest_short_side(soft_tokens: usize) -> u32 {
    let max_patches = soft_tokens * POOL * POOL;
    let side = ((max_patches * PATCH * PATCH) as f64).sqrt();
    let step = (POOL * PATCH) as f64;
    ((side / step).floor() * step) as u32
}

/// Patches from 8-bit RGB pixels (row-major, 3 bytes each) already at a valid size.
pub fn patchify(rgb: &[u8], height: usize, width: usize, max_patches: usize) -> ImageInput {
    let rows = height / PATCH;
    let cols = width / PATCH;
    let mut patches = vec![0f32; max_patches * PATCH_DIM];
    let mut out = 0;
    for row in 0..rows {
        for col in 0..cols {
            for dy in 0..PATCH {
                let start = ((row * PATCH + dy) * width + col * PATCH) * 3;
                for value in &rgb[start..start + PATCH * 3] {
                    patches[out] = f32::from(*value) * (1.0 / 255.0);
                    out += 1;
                }
            }
        }
    }
    let mut positions = vec![-1i64; max_patches * 2];
    let mut at = 0;
    for row in 0..rows {
        for col in 0..cols {
            positions[at] = col as i64;
            positions[at + 1] = row as i64;
            at += 2;
        }
    }
    ImageInput {
        patches,
        positions,
        max_patches,
        soft_tokens: rows * cols / (POOL * POOL),
        size: (width as u32, height as u32),
    }
}

pub struct Gemma {
    spec: &'static ModelSpec,
    soft_tokens: usize,
    vision: Session,
    vision_output: String,
    text: Session,
    tokenizer: Tokenizer,
    resizer: Resizer,
}

/// Fails unless `session` has exactly the inputs this runtime feeds.
fn check_inputs(session: &Session, expected: &[&str], graph: &str) -> CoreResult<()> {
    let mut found: Vec<&str> = session.inputs().iter().map(|i| i.name()).collect();
    let mut wanted = expected.to_vec();
    found.sort_unstable();
    wanted.sort_unstable();
    if found != wanted {
        return Err(failed(format!(
            "{graph} has inputs {found:?}, expected {wanted:?}"
        )));
    }
    Ok(())
}

impl Gemma {
    pub fn load(
        env: &Environment,
        spec: &'static ModelSpec,
        dir: &Path,
        soft_tokens: usize,
        threads: usize,
    ) -> CoreResult<Self> {
        if soft_tokens == 0 {
            return Err(failed("no image tokens"));
        }
        let vision = session(env, &dir.join(VISION_GRAPH), threads)?;
        check_inputs(&vision, &VISION_INPUTS, VISION_GRAPH)?;
        let vision_output = match vision.outputs() {
            [only] => only.name().to_owned(),
            other => {
                return Err(failed(format!(
                    "{VISION_GRAPH} has {} outputs, expected 1",
                    other.len()
                )));
            }
        };
        let text = session(env, &dir.join(TEXT_GRAPH), threads)?;
        check_inputs(&text, &TEXT_INPUTS, TEXT_GRAPH)?;
        if !text.outputs().iter().any(|o| o.name() == TEXT_OUTPUT) {
            return Err(failed(format!("{TEXT_GRAPH} has no {TEXT_OUTPUT}")));
        }
        let tokenizer = Tokenizer::from_file(dir.join("tokenizer.json")).map_err(failed)?;
        let gemma = Self {
            spec,
            soft_tokens,
            vision,
            vision_output,
            text,
            tokenizer,
            resizer: Resizer::new(),
        };
        // The image markers must be single tokens, or soft tokens would land in the wrong places.
        let ids = gemma.image_ids(2)?;
        let image = gemma.token(IMAGE)?;
        let first = ids.iter().position(|&id| id == image);
        if ids.iter().filter(|&&id| id == image).count() != 2
            || first.is_none_or(|at| ids.get(at + 1) != Some(&image))
        {
            return Err(failed("the tokenizer splits the image markers"));
        }
        Ok(gemma)
    }

    fn token(&self, text: &str) -> CoreResult<i64> {
        self.tokenizer
            .token_to_id(text)
            .map(i64::from)
            .ok_or_else(|| failed(format!("tokenizer has no {text}")))
    }

    fn ids(&self, text: &str) -> CoreResult<Vec<i64>> {
        let encoding = self.tokenizer.encode(text, true).map_err(failed)?;
        Ok(encoding.get_ids().iter().map(|&id| i64::from(id)).collect())
    }

    /// Token ids for a search query, exactly as T1 verified them.
    pub fn query_ids(&self, query: &str) -> CoreResult<Vec<i64>> {
        self.ids(&format!("{QUERY_PREFIX}{query}"))
    }

    /// Token ids for an image of `soft_tokens` soft tokens.
    pub fn image_ids(&self, soft_tokens: usize) -> CoreResult<Vec<i64>> {
        self.ids(&format!(
            "{BEGIN_IMAGE}{}{END_IMAGE}",
            IMAGE.repeat(soft_tokens)
        ))
    }

    /// Resize and cut `image` into the vision encoder's patches.
    pub fn preprocess(&mut self, image: &RgbImage) -> CoreResult<ImageInput> {
        let max_patches = self.soft_tokens * POOL * POOL;
        let (th, tw) = target_size(image.height(), image.width(), max_patches)?;
        if (th, tw) == (image.height(), image.width()) {
            return Ok(patchify(
                image.as_raw(),
                th as usize,
                tw as usize,
                max_patches,
            ));
        }
        let src = Image::from_vec_u8(
            image.width(),
            image.height(),
            image.as_raw().clone(),
            PixelType::U8x3,
        )
        .map_err(failed)?;
        let mut dst = Image::new(tw, th, PixelType::U8x3);
        let options =
            ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::CatmullRom));
        self.resizer
            .resize(&src, &mut dst, &options)
            .map_err(failed)?;
        Ok(patchify(
            dst.buffer(),
            th as usize,
            tw as usize,
            max_patches,
        ))
    }

    /// The vector for an already preprocessed image.
    pub fn embed_input(&mut self, input: &ImageInput) -> CoreResult<Vec<f32>> {
        let pixels = Tensor::from_array((
            [1usize, input.max_patches, PATCH_DIM],
            input.patches.clone(),
        ))
        .map_err(failed)?;
        let positions =
            Tensor::from_array(([1usize, input.max_patches, 2], input.positions.clone()))
                .map_err(failed)?;
        let features = {
            let outputs = self
                .vision
                .run(ort::inputs![
                    "pixel_values" => pixels,
                    "pixel_position_ids" => positions,
                ])
                .map_err(failed)?;
            let (_, data) = outputs[self.vision_output.as_str()]
                .try_extract_tensor::<f32>()
                .map_err(failed)?;
            data.to_vec()
        };
        if features.len() != input.soft_tokens * HIDDEN {
            return Err(failed(format!(
                "the vision encoder gave {} values for {} soft tokens",
                features.len(),
                input.soft_tokens
            )));
        }
        let ids = self.image_ids(input.soft_tokens)?;
        self.run_text(ids, features, input.soft_tokens)
    }

    fn run_text(&mut self, ids: Vec<i64>, image: Vec<f32>, rows: usize) -> CoreResult<Vec<f32>> {
        let len = ids.len();
        let input_ids = Tensor::from_array(([1usize, len], ids)).map_err(failed)?;
        let mask = Tensor::from_array(([1usize, len], vec![1i64; len])).map_err(failed)?;
        let image = Tensor::from_array(([rows, HIDDEN], image)).map_err(failed)?;
        let video = Tensor::from_array(([0usize, HIDDEN], Vec::<f32>::new())).map_err(failed)?;
        let audio = Tensor::from_array(([0usize, HIDDEN], Vec::<f32>::new())).map_err(failed)?;
        let outputs = self
            .text
            .run(ort::inputs![
                "input_ids" => input_ids,
                "attention_mask" => mask,
                "image_features" => image,
                "video_features" => video,
                "audio_features" => audio,
            ])
            .map_err(failed)?;
        let (_, data) = outputs[TEXT_OUTPUT]
            .try_extract_tensor::<f32>()
            .map_err(failed)?;
        Ok(normalized(data.to_vec()))
    }
}

impl Embedder for Gemma {
    fn spec(&self) -> &'static ModelSpec {
        self.spec
    }

    /// Twice the largest short side the resize can produce, so the antialiased resize still
    /// averages real pixels (the same rule as SigLIP's 448 for 224).
    fn decode_side(&self) -> u32 {
        2 * largest_short_side(self.soft_tokens)
    }

    fn embed_image(&mut self, image: &RgbImage) -> CoreResult<Vec<f32>> {
        let input = self.preprocess(image)?;
        self.embed_input(&input)
    }

    fn embed_query(&mut self, text: &str) -> CoreResult<Vec<f32>> {
        let ids = self.query_ids(text)?;
        self.run_text(ids, Vec::new(), 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUDGET: usize = 140 * POOL * POOL;

    #[test]
    fn target_sizes_are_multiples_of_48_within_the_budget() {
        for (h, w) in [
            (3000, 4000),
            (1080, 1920),
            (4000, 1000),
            (50, 5000),
            (5000, 50),
            (1, 10_000),
            (768, 768),
            (1, 1),
            (17, 23),
        ] {
            let (th, tw) = target_size(h, w, BUDGET).unwrap();
            assert!(th > 0 && tw > 0, "{h}×{w}");
            assert_eq!(th % 48, 0, "{h}×{w} → {th}×{tw}");
            assert_eq!(tw % 48, 0, "{h}×{w} → {th}×{tw}");
            assert!(
                (th / 16) * (tw / 16) <= BUDGET as u32,
                "{h}×{w} → {th}×{tw}"
            );
        }
        assert!(target_size(0, 10, BUDGET).is_err());
    }

    #[test]
    fn aspect_ratio_is_kept_and_the_budget_used() {
        // 1,260 patches → √322,560 ≈ 568 px → 528 px (11 × 48).
        assert_eq!(target_size(1000, 1000, BUDGET).unwrap(), (528, 528));
        // A 16:9 screenshot: 425 × 757 px → 384 × 720.
        assert_eq!(target_size(1080, 1920, BUDGET).unwrap(), (384, 720));
        // The T1 spike's figures at its default 280 tokens.
        assert_eq!(target_size(1000, 1000, 280 * 9).unwrap(), (768, 768));
    }

    #[test]
    fn the_short_side_never_exceeds_a_square_images() {
        let largest = largest_short_side(140);
        assert_eq!(largest, 528);
        for (h, w) in [
            (3000, 4000),
            (1080, 1920),
            (999, 1001),
            (4000, 3000),
            (1, 1),
        ] {
            let (th, tw) = target_size(h, w, BUDGET).unwrap();
            assert!(th.min(tw) <= largest, "{h}×{w}");
        }
    }

    #[test]
    fn patches_are_cut_row_by_row_and_padded() {
        // 48 × 96 px: 3 × 6 patches, 2 soft tokens. Each pixel encodes its own coordinates.
        let (h, w) = (48usize, 96usize);
        let mut rgb = Vec::with_capacity(h * w * 3);
        for y in 0..h {
            for x in 0..w {
                rgb.extend_from_slice(&[y as u8, x as u8, 7]);
            }
        }
        let input = patchify(&rgb, h, w, 27);
        assert_eq!(input.soft_tokens, 2);
        assert_eq!(input.size, (96, 48));
        assert_eq!(input.patches.len(), 27 * PATCH_DIM);
        // Patch 7 is row 1, column 1: its first pixel is (16, 16), then (16, 17)…
        let patch = &input.patches[7 * PATCH_DIM..8 * PATCH_DIM];
        let px =
            |i: usize| -> [u8; 3] { [0, 1, 2].map(|c| (patch[i * 3 + c] * 255.0).round() as u8) };
        assert_eq!(px(0), [16, 16, 7]);
        assert_eq!(px(1), [16, 17, 7]);
        assert_eq!(px(16), [17, 16, 7]);
        assert_eq!(&input.positions[14..16], &[1, 1]);
        // Positions are (column, row), row by row.
        assert_eq!(&input.positions[0..6], &[0, 0, 1, 0, 2, 0]);
        assert_eq!(&input.positions[34..36], &[5, 2]);
        // The 9 padding patches are zero at position −1.
        assert!(input.patches[18 * PATCH_DIM..].iter().all(|&v| v == 0.0));
        assert!(input.positions[36..].iter().all(|&p| p == -1));
        // Values are scaled to 0..1 with no mean or std.
        assert!(input.patches.iter().all(|&v| (0.0..=1.0).contains(&v)));
    }
}
