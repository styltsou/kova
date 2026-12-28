//! EmbeddingGemma 2's own video input. Each frame goes through the vision encoder once; its soft
//! tokens are then given to the text model as `video_features`, for groups of four consecutive
//! frames and for the whole video. The prompt is the reference processor's without timestamps:
//! `<|image>` + `<|video|>` × N + `<image|>` per frame, joined with nothing between frames.
//!
//! The shipped runtime has no video path, so its two sessions are opened here again.

use std::path::Path;
use std::time::Instant;

use anyhow::{Context, Result, anyhow, ensure};
use gallery_core::retrieval::models::EMBEDDINGGEMMA2;
use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use search_model::Gemma;
use tokenizers::Tokenizer;

use crate::{Item, THREADS, model_dir, ms, read_videos};

const HIDDEN: usize = 512;
const PATCH_DIM: usize = 768;
const SOFT_TOKENS: usize = 140;
pub const GROUP: usize = 4;
const MOST: usize = 32;

fn open(env: &Environment, path: &Path) -> Result<Session> {
    let failed = |e: String| anyhow!("{e}");
    Session::builder(env)
        .map_err(|e| failed(e.to_string()))?
        .with_intra_threads(THREADS)
        .map_err(|e| failed(e.to_string()))?
        .with_intra_op_spinning(false)
        .map_err(|e| failed(e.to_string()))?
        .commit_from_file(path)
        .map_err(|e| failed(e.to_string()))
}

/// `frames` holds each frame's soft tokens.
fn embed(
    text: &mut Session,
    tokenizer: &Tokenizer,
    frames: &[Vec<f32>],
    video: bool,
) -> Result<Vec<f32>> {
    let token = if video { "<|video|>" } else { "<|image|>" };
    let prompt: String = frames
        .iter()
        .map(|f| format!("<|image>{}<image|>", token.repeat(f.len() / HIDDEN)))
        .collect();
    let ids: Vec<i64> = tokenizer
        .encode(prompt, true)
        .map_err(|e| anyhow!("{e}"))?
        .get_ids()
        .iter()
        .map(|&id| i64::from(id))
        .collect();
    let rows: usize = frames.iter().map(|f| f.len() / HIDDEN).sum();
    let wanted = tokenizer.token_to_id(token).context("video token")?;
    ensure!(
        ids.iter().filter(|&&id| id == i64::from(wanted)).count() == rows,
        "placeholder count"
    );
    let len = ids.len();
    let features = Tensor::from_array(([rows, HIDDEN], frames.concat()))?;
    let empty = || Tensor::from_array(([0usize, HIDDEN], Vec::<f32>::new()));
    let (image, video) = if video {
        (empty()?, features)
    } else {
        (features, empty()?)
    };
    let outputs = text.run(ort::inputs![
        "input_ids" => Tensor::from_array(([1usize, len], ids))?,
        "attention_mask" => Tensor::from_array(([1usize, len], vec![1i64; len]))?,
        "image_features" => image,
        "video_features" => video,
        "audio_features" => empty()?,
    ])?;
    let (_, data) = outputs["sentence_embedding"].try_extract_tensor::<f32>()?;
    let norm = data.iter().map(|x| x * x).sum::<f32>().sqrt();
    Ok(data.iter().map(|x| x / norm).collect())
}

/// Vectors named `image:<frame>`, `group:<first frame>` and `whole:<video>`. The single-frame ones
/// use the image input and must equal the shipped runtime's: a check, and the frame results.
pub fn run(dir: &Path, part: usize, parts: usize) -> Result<Vec<Item>> {
    let bundle = model_dir("gemma")?;
    let env = ort::init().with_name("v1").build()?;
    let mut shipped =
        Gemma::load(&env, &EMBEDDINGGEMMA2, &bundle, SOFT_TOKENS, 1).map_err(|e| anyhow!("{e}"))?;
    let mut vision = open(&env, &bundle.join("onnx/vision_encoder_quantized.onnx"))?;
    let mut text = open(&env, &bundle.join("onnx/model_quantized.onnx"))?;
    let tokenizer =
        Tokenizer::from_file(bundle.join("tokenizer.json")).map_err(|e| anyhow!("{e}"))?;
    let output = vision.outputs()[0].name().to_owned();
    let mut items = Vec::new();
    let videos = read_videos(dir)?;
    for (n, video) in videos.iter().enumerate().skip(part).step_by(parts) {
        let step = video.frames.len().div_ceil(MOST);
        let chosen: Vec<_> = video.frames.iter().step_by(step).collect();
        let mut soft = Vec::new();
        for frame in &chosen {
            let image = image::open(dir.join(&frame.file))?.to_rgb8();
            let t = Instant::now();
            let input = shipped.preprocess(&image).map_err(|e| anyhow!("{e}"))?;
            let features: Vec<f32> = {
                let outputs = vision.run(ort::inputs![
                    "pixel_values" => Tensor::from_array((
                        [1usize, input.max_patches, PATCH_DIM], input.patches))?,
                    "pixel_position_ids" => Tensor::from_array((
                        [1usize, input.max_patches, 2], input.positions))?,
                ])?;
                outputs[output.as_str()]
                    .try_extract_tensor::<f32>()?
                    .1
                    .to_vec()
            };
            soft.push(features);
            let vector = embed(&mut text, &tokenizer, &soft[soft.len() - 1..], false)?;
            items.push(Item {
                name: format!("image:{}", frame.file),
                ms: ms(t),
                vector,
            });
        }
        for (i, group) in soft.chunks(GROUP).enumerate() {
            let t = Instant::now();
            let vector = embed(&mut text, &tokenizer, group, true)?;
            items.push(Item {
                name: format!("group:{}", chosen[i * GROUP].file),
                ms: ms(t),
                vector,
            });
        }
        let t = Instant::now();
        let vector = embed(&mut text, &tokenizer, &soft, true)?;
        items.push(Item {
            name: format!("whole:{n:03}"),
            ms: ms(t),
            vector,
        });
        println!("{n:03} {} frames", chosen.len());
    }
    Ok(items)
}
