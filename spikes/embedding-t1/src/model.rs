//! EmbeddingGemma 2 text + vision orchestration over the ONNX export.
//!
//! Image path: vision encoder (patches → soft tokens, 512 wide) → text model with the soft tokens
//! placed at `<|image|>` positions → mean-pooled, projected, normalized `sentence_embedding`.
//! The export does pooling, projection and normalization itself.

use std::path::Path;
use std::time::Instant;

use anyhow::{Context, Result, anyhow};
use ort::environment::Environment;
use ort::session::Session;
use ort::session::builder::GraphOptimizationLevel;
use ort::value::Tensor;
use tokenizers::Tokenizer;

use crate::preprocess::{ImageInput, PATCH_DIM};

pub const HIDDEN: usize = 512;
pub const QUERY_PREFIX: &str = "task: search result | query: ";
const BOI: &str = "<|image>";
const IMAGE: &str = "<|image|>";
const EOI: &str = "<image|>";

pub struct Embedder {
    vision: Session,
    text: Session,
    tokenizer: Tokenizer,
    pub load_ms: f64,
}

#[derive(Default, Debug, Clone, Copy, serde::Serialize)]
pub struct ImageTimings {
    pub vision_ms: f64,
    pub text_ms: f64,
}

fn session(env: &Environment, path: &Path, threads: usize) -> Result<Session> {
    Session::builder(env)?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| anyhow!("{e}"))?
        .with_intra_threads(threads)
        .map_err(|e| anyhow!("{e}"))?
        .with_inter_threads(1)
        .map_err(|e| anyhow!("{e}"))?
        .commit_from_file(path)
        .with_context(|| format!("loading {}", path.display()))
}

impl Embedder {
    /// `variant` is the export's file suffix: `q4` or `quantized` (8-bit).
    pub fn load(env: &Environment, dir: &Path, variant: &str, threads: usize) -> Result<Self> {
        let start = Instant::now();
        let vision = session(
            env,
            &dir.join(format!("onnx/vision_encoder_{variant}.onnx")),
            threads,
        )?;
        let text = session(
            env,
            &dir.join(format!("onnx/model_{variant}.onnx")),
            threads,
        )?;
        let tokenizer =
            Tokenizer::from_file(dir.join("tokenizer.json")).map_err(|e| anyhow!("{e}"))?;
        Ok(Self {
            vision,
            text,
            tokenizer,
            load_ms: start.elapsed().as_secs_f64() * 1e3,
        })
    }

    pub fn token_ids(&self, text: &str) -> Result<Vec<i64>> {
        let encoding = self
            .tokenizer
            .encode(text, true)
            .map_err(|e| anyhow!("{e}"))?;
        Ok(encoding.get_ids().iter().map(|&id| id as i64).collect())
    }

    pub fn query_ids(&self, query: &str) -> Result<Vec<i64>> {
        self.token_ids(&format!("{QUERY_PREFIX}{query}"))
    }

    pub fn image_ids(&self, soft_tokens: usize) -> Result<Vec<i64>> {
        self.token_ids(&format!("{BOI}{}{EOI}", IMAGE.repeat(soft_tokens)))
    }

    pub fn embed_query(&mut self, query: &str) -> Result<Vec<f32>> {
        let ids = self.query_ids(query)?;
        self.run_text(ids, Vec::new(), 0)
    }

    /// Soft tokens for one preprocessed image: `soft_tokens × 512`.
    pub fn vision_features(&mut self, input: &ImageInput) -> Result<(Vec<f32>, usize)> {
        let pixels = Tensor::from_array((
            [1usize, input.max_patches, PATCH_DIM],
            input.patches.clone(),
        ))?;
        let positions =
            Tensor::from_array(([1usize, input.max_patches, 2], input.positions.clone()))?;
        let outputs = self.vision.run(ort::inputs![pixels, positions])?;
        let (shape, data) = outputs[0].try_extract_tensor::<f32>()?;
        let rows = data.len() / HIDDEN;
        anyhow::ensure!(
            data.len() % HIDDEN == 0,
            "unexpected vision output shape {shape:?}"
        );
        Ok((data.to_vec(), rows))
    }

    pub fn embed_image(&mut self, input: &ImageInput) -> Result<(Vec<f32>, ImageTimings)> {
        let t0 = Instant::now();
        let (features, rows) = self.vision_features(input)?;
        let vision_ms = t0.elapsed().as_secs_f64() * 1e3;
        anyhow::ensure!(
            rows == input.soft_tokens,
            "vision encoder gave {rows} soft tokens, processor expected {}",
            input.soft_tokens
        );
        let ids = self.image_ids(rows)?;
        let t1 = Instant::now();
        let vector = self.run_text(ids, features, rows)?;
        let text_ms = t1.elapsed().as_secs_f64() * 1e3;
        Ok((vector, ImageTimings { vision_ms, text_ms }))
    }

    fn run_text(
        &mut self,
        ids: Vec<i64>,
        image_features: Vec<f32>,
        rows: usize,
    ) -> Result<Vec<f32>> {
        let len = ids.len();
        let input_ids = Tensor::from_array(([1usize, len], ids))?;
        let mask = Tensor::from_array(([1usize, len], vec![1i64; len]))?;
        let image = Tensor::from_array(([rows, HIDDEN], image_features))?;
        let video = Tensor::from_array(([0usize, HIDDEN], Vec::<f32>::new()))?;
        let audio = Tensor::from_array(([0usize, HIDDEN], Vec::<f32>::new()))?;
        let outputs = self.text.run(ort::inputs! {
            "input_ids" => input_ids,
            "attention_mask" => mask,
            "image_features" => image,
            "video_features" => video,
            "audio_features" => audio,
        })?;
        let (_, data) = outputs["sentence_embedding"].try_extract_tensor::<f32>()?;
        Ok(data.to_vec())
    }
}

pub fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let dot: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let na: f32 = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let nb: f32 = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    dot / (na * nb)
}

/// Matryoshka truncation: keep the leading `dim` values and re-normalize.
pub fn truncate(v: &[f32], dim: usize) -> Vec<f32> {
    let head = &v[..dim.min(v.len())];
    let norm = head.iter().map(|x| x * x).sum::<f32>().sqrt();
    head.iter().map(|x| x / norm).collect()
}
