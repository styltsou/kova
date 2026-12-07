//! SigLIP 2 base patch16-224 (`onnx-community/siglip2-base-patch16-224-ONNX`), as verified in T1.
//!
//! Image: squash-resize to 224 × 224 (bilinear convolution, the processor's resample=2), scale to
//! −1..1, CHW. Text: lowercase, Gemma tokenizer with EOS, padded or truncated to exactly 64 tokens
//! (SigLIP was trained on fixed-length padded text). Both towers' `pooler_output` are
//! L2-normalized here. T1 matched the reference to cosine 1.000000 (text) and ≥ 0.995 (images).

use std::path::Path;

use fast_image_resize::images::Image;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use gallery_core::CoreResult;
use gallery_core::retrieval::{Embedder, ModelSpec};
use image::RgbImage;
use ort::environment::Environment;
use ort::session::Session;
use ort::session::builder::GraphOptimizationLevel;
use ort::value::Tensor;
use tokenizers::{PaddingParams, PaddingStrategy, Tokenizer, TruncationParams};

use crate::failed;

const SIDE: u32 = 224;
const TEXT_LEN: usize = 64;
/// Decode photos to at least this on both sides: twice the model's input, so the final
/// antialiased resize still averages real pixels.
const DECODE_SIDE: u32 = 448;

pub struct Siglip {
    spec: &'static ModelSpec,
    vision: Session,
    text: Session,
    tokenizer: Tokenizer,
    resizer: Resizer,
}

fn session(env: &Environment, path: &Path, threads: usize) -> CoreResult<Session> {
    Session::builder(env)
        .map_err(failed)?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(failed)?
        .with_intra_threads(threads)
        .map_err(failed)?
        .with_inter_threads(1)
        .map_err(failed)?
        // Spinning keeps idle pool threads busy-waiting for the next run: wasted CPU for a
        // background job that yields to browsing between photos.
        .with_intra_op_spinning(false)
        .map_err(failed)?
        .commit_from_file(path)
        .map_err(failed)
}

fn normalized(mut v: Vec<f32>) -> Vec<f32> {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        v.iter_mut().for_each(|x| *x /= norm);
    }
    v
}

impl Siglip {
    pub fn load(
        env: &Environment,
        spec: &'static ModelSpec,
        dir: &Path,
        threads: usize,
    ) -> CoreResult<Self> {
        let vision = session(env, &dir.join("onnx/vision_model_quantized.onnx"), threads)?;
        let text = session(env, &dir.join("onnx/text_model_quantized.onnx"), threads)?;
        let mut tokenizer = Tokenizer::from_file(dir.join("tokenizer.json")).map_err(failed)?;
        let pad_id = tokenizer
            .token_to_id("<pad>")
            .ok_or_else(|| failed("tokenizer has no <pad> token"))?;
        tokenizer.with_padding(Some(PaddingParams {
            strategy: PaddingStrategy::Fixed(TEXT_LEN),
            pad_id,
            pad_token: "<pad>".into(),
            ..Default::default()
        }));
        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: TEXT_LEN,
                ..Default::default()
            }))
            .map_err(failed)?;
        Ok(Self {
            spec,
            vision,
            text,
            tokenizer,
            resizer: Resizer::new(),
        })
    }

    /// Token ids for a query, exactly as T1 verified them.
    pub fn query_ids(&self, query: &str) -> CoreResult<Vec<i64>> {
        let encoding = self
            .tokenizer
            .encode(query.to_lowercase(), true)
            .map_err(failed)?;
        Ok(encoding.get_ids().iter().map(|&id| i64::from(id)).collect())
    }

    /// 224 × 224 CHW pixels scaled to −1..1.
    pub fn preprocess(&mut self, image: &RgbImage) -> CoreResult<Vec<f32>> {
        let src = Image::from_vec_u8(
            image.width(),
            image.height(),
            image.as_raw().clone(),
            PixelType::U8x3,
        )
        .map_err(failed)?;
        let mut dst = Image::new(SIDE, SIDE, PixelType::U8x3);
        let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Bilinear));
        self.resizer
            .resize(&src, &mut dst, &options)
            .map_err(failed)?;
        let hwc = dst.into_vec();
        let plane = (SIDE * SIDE) as usize;
        let mut chw = vec![0f32; 3 * plane];
        for (i, px) in hwc.as_chunks::<3>().0.iter().enumerate() {
            for (c, value) in px.iter().enumerate() {
                chw[c * plane + i] = f32::from(*value) / 127.5 - 1.0;
            }
        }
        Ok(chw)
    }
}

impl Embedder for Siglip {
    fn spec(&self) -> &'static ModelSpec {
        self.spec
    }

    fn decode_side(&self) -> u32 {
        DECODE_SIDE
    }

    fn embed_image(&mut self, image: &RgbImage) -> CoreResult<Vec<f32>> {
        let chw = self.preprocess(image)?;
        let pixels =
            Tensor::from_array(([1usize, 3, SIDE as usize, SIDE as usize], chw)).map_err(failed)?;
        let outputs = self
            .vision
            .run(ort::inputs!["pixel_values" => pixels])
            .map_err(failed)?;
        let (_, data) = outputs["pooler_output"]
            .try_extract_tensor::<f32>()
            .map_err(failed)?;
        Ok(normalized(data.to_vec()))
    }

    fn embed_query(&mut self, text: &str) -> CoreResult<Vec<f32>> {
        let ids = self.query_ids(text)?;
        let input = Tensor::from_array(([1usize, ids.len()], ids)).map_err(failed)?;
        let outputs = self
            .text
            .run(ort::inputs!["input_ids" => input])
            .map_err(failed)?;
        let (_, data) = outputs["pooler_output"]
            .try_extract_tensor::<f32>()
            .map_err(failed)?;
        Ok(normalized(data.to_vec()))
    }
}
