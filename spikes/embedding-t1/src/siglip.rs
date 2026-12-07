//! SigLIP 2 base patch16-224 (`onnx-community/siglip2-base-patch16-224-ONNX`), for comparison.
//!
//! Image: squash-resize to 224 × 224 (bilinear, as the processor's resample=2), scale to −1..1,
//! CHW. Text: lowercase, Gemma tokenizer with EOS, padded/truncated to exactly 64 tokens (SigLIP
//! was trained on fixed-length padded text). Both towers' `pooler_output` are L2-normalized here.

use std::path::Path;
use std::time::Instant;

use anyhow::{Result, anyhow};
use fast_image_resize::images::Image;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::RgbImage;
use ort::environment::Environment;
use ort::session::Session;
use ort::session::builder::GraphOptimizationLevel;
use ort::value::Tensor;
use tokenizers::{PaddingParams, PaddingStrategy, Tokenizer, TruncationParams};

const SIDE: u32 = 224;
const TEXT_LEN: usize = 64;

pub struct Siglip {
    vision: Session,
    text: Session,
    tokenizer: Tokenizer,
    pub load_ms: f64,
}

fn session(env: &Environment, path: &Path, threads: usize) -> Result<Session> {
    Ok(Session::builder(env)?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| anyhow!("{e}"))?
        .with_intra_threads(threads)
        .map_err(|e| anyhow!("{e}"))?
        .commit_from_file(path)?)
}

fn normalized(mut v: Vec<f32>) -> Vec<f32> {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    v.iter_mut().for_each(|x| *x /= norm);
    v
}

impl Siglip {
    pub fn load(env: &Environment, dir: &Path, threads: usize) -> Result<Self> {
        let start = Instant::now();
        let vision = session(env, &dir.join("onnx/vision_model_quantized.onnx"), threads)?;
        let text = session(env, &dir.join("onnx/text_model_quantized.onnx"), threads)?;
        let mut tokenizer =
            Tokenizer::from_file(dir.join("tokenizer.json")).map_err(|e| anyhow!("{e}"))?;
        let pad_id = tokenizer
            .token_to_id("<pad>")
            .ok_or_else(|| anyhow!("no <pad>"))?;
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
            .map_err(|e| anyhow!("{e}"))?;
        Ok(Self {
            vision,
            text,
            tokenizer,
            load_ms: start.elapsed().as_secs_f64() * 1e3,
        })
    }

    pub fn query_ids(&self, query: &str) -> Result<Vec<i64>> {
        let encoding = self
            .tokenizer
            .encode(query.to_lowercase(), true)
            .map_err(|e| anyhow!("{e}"))?;
        Ok(encoding.get_ids().iter().map(|&id| id as i64).collect())
    }

    pub fn embed_query(&mut self, query: &str) -> Result<Vec<f32>> {
        let ids = self.query_ids(query)?;
        let input = Tensor::from_array(([1usize, ids.len()], ids))?;
        let outputs = self.text.run(ort::inputs!["input_ids" => input])?;
        let (_, data) = outputs["pooler_output"].try_extract_tensor::<f32>()?;
        Ok(normalized(data.to_vec()))
    }

    pub fn preprocess(image: &RgbImage) -> Result<Vec<f32>> {
        let src = Image::from_vec_u8(
            image.width(),
            image.height(),
            image.as_raw().clone(),
            PixelType::U8x3,
        )?;
        let mut dst = Image::new(SIDE, SIDE, PixelType::U8x3);
        let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Bilinear));
        Resizer::new().resize(&src, &mut dst, &options)?;
        let hwc = dst.into_vec();
        let plane = (SIDE * SIDE) as usize;
        let mut chw = vec![0f32; 3 * plane];
        for (i, px) in hwc.as_chunks::<3>().0.iter().enumerate() {
            for c in 0..3 {
                chw[c * plane + i] = px[c] as f32 / 127.5 - 1.0;
            }
        }
        Ok(chw)
    }

    pub fn embed_pixels(&mut self, chw: Vec<f32>) -> Result<Vec<f32>> {
        let pixels = Tensor::from_array(([1usize, 3, SIDE as usize, SIDE as usize], chw))?;
        let outputs = self.vision.run(ort::inputs!["pixel_values" => pixels])?;
        let (_, data) = outputs["pooler_output"].try_extract_tensor::<f32>()?;
        Ok(normalized(data.to_vec()))
    }
}
