//! V1 test for video search: decode frames with Kova's own decoder, embed them with Kova's own
//! model runtimes, and write the vectors out. `analyze.py` compares the settings.
//!
//!   frames <videos-dir> <out-dir>              base grid of frames per video, plus timings
//!   embed <siglip|gemma> <frames-dir> <out.json> [part/parts]
//!   images <siglip|gemma> <images-dir> <out.json>
//!   queries <siglip|gemma> <queries.tsv> <out.json>
//!   groups <frames-dir> <out.json> [part/parts]   EmbeddingGemma 2's own video input: segments
//!                                                 and whole videos, one vector each
//!
//! The base grid is one frame a second, at most 128, spread evenly; other settings are subsets
//! of it, so each frame is embedded once. Results name files by file name only.

mod groups;

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use anyhow::{Context, Result, anyhow, bail};
use gallery_core::model::MediaKind;
use gallery_core::retrieval::{Embedder, EmbedderLoader, models};
use image::{DynamicImage, RgbImage, RgbaImage};
use serde::{Deserialize, Serialize};
use video_frames::{FrameRequest, is_nearly_black, platform_backend};

pub const THREADS: usize = 4;
const SPACING_MS: u64 = 1_000;
const CAP: u64 = 128;
/// 16:9 at EmbeddingGemma 2's decode side (1,056 px); SigLIP 2 needs less.
const MAX_EDGE: u32 = 1_878;

#[derive(Serialize, Deserialize, Clone)]
pub struct FrameInfo {
    pub file: String,
    pub at_ms: u64,
    pub black: bool,
    /// Mean absolute difference (0–255) of a 16 × 16 grey copy from the previous frame's.
    pub change: f32,
    pub decode_ms: f64,
}

#[derive(Serialize, Deserialize)]
pub struct VideoInfo {
    pub name: String,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub codec: String,
    pub frames: Vec<FrameInfo>,
}

#[derive(Serialize)]
struct Vectors {
    model: String,
    peak_rss_mb: f64,
    items: Vec<Item>,
}

#[derive(Serialize)]
pub struct Item {
    pub name: String,
    pub ms: f64,
    pub vector: Vec<f32>,
}

pub fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1e3
}

fn peak_rss_mb() -> f64 {
    std::fs::read_to_string("/proc/self/status")
        .unwrap_or_default()
        .lines()
        .find_map(|l| l.strip_prefix("VmHWM:"))
        .and_then(|l| l.split_whitespace().next()?.parse::<f64>().ok())
        .map_or(0.0, |kb| kb / 1024.0)
}

pub fn model_dir(model: &str) -> Result<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME").context("HOME")?);
    Ok(home.join(".cache").join(match model {
        "siglip" => "kova-t1-siglip2",
        "gemma" => "kova-t1",
        other => bail!("unknown model {other}"),
    }))
}

fn load(model: &str) -> Result<Box<dyn Embedder>> {
    let spec = match model {
        "siglip" => &models::SIGLIP2_BASE,
        _ => &models::EMBEDDINGGEMMA2,
    };
    search_model::Loader
        .load(spec, &model_dir(model)?, THREADS)
        .map_err(|e| anyhow!("{e}"))
}

fn sorted(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut paths: Vec<PathBuf> = std::fs::read_dir(dir)?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .collect();
    paths.sort();
    Ok(paths)
}

fn name(path: &Path) -> String {
    path.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

/// `part/parts`: this process takes every `parts`-th item, starting at `part`.
fn share(arg: Option<&String>) -> Result<(usize, usize)> {
    let Some(arg) = arg else { return Ok((0, 1)) };
    let (part, parts) = arg.split_once('/').context("part/parts")?;
    Ok((part.parse()?, parts.parse()?))
}

pub fn read_videos(dir: &Path) -> Result<Vec<VideoInfo>> {
    Ok(serde_json::from_slice(&std::fs::read(
        dir.join("frames.json"),
    )?)?)
}

fn grey(image: &RgbImage) -> Vec<u8> {
    DynamicImage::ImageRgb8(image.clone())
        .thumbnail_exact(16, 16)
        .to_luma8()
        .into_raw()
}

fn frames(videos: &Path, out: &Path) -> Result<()> {
    std::fs::create_dir_all(out)?;
    let backend = platform_backend().context("no video backend")?;
    let cancel = AtomicBool::new(false);
    let mut all = Vec::new();
    for path in sorted(videos)? {
        let Some(kind) = path
            .extension()
            .and_then(|e| e.to_str())
            .and_then(MediaKind::from_extension)
            .filter(|k| k.is_video())
        else {
            continue;
        };
        let info = match gallery_core::video::read_video_info(&path, kind) {
            Ok(info) => info,
            Err(e) => {
                println!("SKIP {}: {e}", name(&path));
                continue;
            }
        };
        let duration = info.duration_ms.unwrap_or(0);
        let count = (duration.div_ceil(SPACING_MS)).clamp(1, CAP);
        let index = all.len();
        let mut list = Vec::new();
        let mut last: Option<Vec<u8>> = None;
        for i in 0..count {
            // The middle of each equal slice of the video.
            let at_ms = duration * (2 * i + 1) / (2 * count);
            let t = Instant::now();
            let request = FrameRequest {
                at_ms,
                max_edge: MAX_EDGE,
            };
            let frame = match backend.decode(&path, &request, &cancel) {
                Ok(frame) => frame,
                Err(e) => {
                    println!("  frame at {at_ms} ms of {}: {e}", name(&path));
                    continue;
                }
            };
            let decode_ms = ms(t);
            let black = is_nearly_black(&frame);
            let image = RgbaImage::from_raw(frame.width, frame.height, frame.rgba)
                .context("malformed frame")?;
            let image = DynamicImage::ImageRgba8(image).to_rgb8();
            let small = grey(&image);
            let change = last.as_ref().map_or(255.0, |last| {
                let sum: u32 = last
                    .iter()
                    .zip(&small)
                    .map(|(a, b)| u32::from(a.abs_diff(*b)))
                    .sum();
                sum as f32 / small.len() as f32
            });
            last = Some(small);
            let file = format!("{index:03}-{i:03}.jpg");
            let mut writer = std::io::BufWriter::new(std::fs::File::create(out.join(&file))?);
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 95)
                .encode_image(&image)?;
            list.push(FrameInfo {
                file,
                at_ms,
                black,
                change,
                decode_ms,
            });
        }
        println!("{index:03} {} frames, {} s", list.len(), duration / 1000);
        all.push(VideoInfo {
            name: name(&path),
            duration_ms: duration,
            width: info.width,
            height: info.height,
            bytes: std::fs::metadata(&path)?.len(),
            codec: format!("{:?}", info.codec),
            frames: list,
        });
        std::fs::write(out.join("frames.json"), serde_json::to_vec(&all)?)?;
    }
    Ok(())
}

fn embed_files(model: &str, files: &[PathBuf], out: &str) -> Result<()> {
    let mut embedder = load(model)?;
    let mut items = Vec::new();
    for (i, path) in files.iter().enumerate() {
        let image = image::open(path)?.to_rgb8();
        let t = Instant::now();
        let vector = embedder.embed_image(&image).map_err(|e| anyhow!("{e}"))?;
        items.push(Item {
            name: name(path),
            ms: ms(t),
            vector,
        });
        if i % 50 == 49 {
            println!("{}/{}", i + 1, files.len());
        }
    }
    write(model, items, out)
}

fn write(model: &str, items: Vec<Item>, out: &str) -> Result<()> {
    let vectors = Vectors {
        model: model.into(),
        peak_rss_mb: peak_rss_mb(),
        items,
    };
    std::fs::write(out, serde_json::to_vec(&vectors)?)?;
    println!("wrote {} vectors", vectors.items.len());
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| args.get(i).context("missing argument; see src/main.rs");
    match arg(0)?.as_str() {
        "frames" => frames(Path::new(arg(1)?), Path::new(arg(2)?)),
        "embed" => {
            let dir = Path::new(arg(2)?);
            let (part, parts) = share(args.get(4))?;
            let files: Vec<PathBuf> = read_videos(dir)?
                .iter()
                .flat_map(|v| {
                    // EmbeddingGemma 2 is slow: every other frame for videos past 32 frames.
                    let step = if arg(1).is_ok_and(|m| m == "gemma") {
                        v.frames.len().div_ceil(32)
                    } else {
                        1
                    };
                    v.frames.iter().step_by(step)
                })
                .map(|f| dir.join(&f.file))
                .skip(part)
                .step_by(parts)
                .collect();
            embed_files(arg(1)?, &files, arg(3)?)
        }
        "images" => embed_files(arg(1)?, &sorted(Path::new(arg(2)?))?, arg(3)?),
        "queries" => {
            let mut embedder = load(arg(1)?)?;
            let mut items = Vec::new();
            for line in std::fs::read_to_string(arg(2)?)?.lines() {
                let query = line.split('\t').next().unwrap_or_default().trim();
                if query.is_empty() || query.starts_with('#') {
                    continue;
                }
                let t = Instant::now();
                let vector = embedder.embed_query(query).map_err(|e| anyhow!("{e}"))?;
                items.push(Item {
                    name: query.into(),
                    ms: ms(t),
                    vector,
                });
            }
            write(arg(1)?, items, arg(3)?)
        }
        "groups" => {
            let (part, parts) = share(args.get(3))?;
            let items = groups::run(Path::new(arg(1)?), part, parts)?;
            write("gemma-video", items, arg(2)?)
        }
        other => bail!("unknown command {other}"),
    }
}
