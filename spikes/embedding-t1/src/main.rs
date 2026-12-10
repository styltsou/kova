//! T1 feasibility spike: EmbeddingGemma 2 text→image retrieval in Rust with ONNX Runtime.
//!
//! Commands (MODEL_DIR defaults to ~/.cache/kova-t1):
//!   probe <onnx>...                                    print graph inputs and outputs
//!   compare <variant> <ref.json>                       Rust vs transformers.js reference
//!   index <variant> <threads> <images.txt> <out.json>  embed images; timings and memory
//!   eval <variant> <threads> <vectors.json> <queries.tsv>   retrieval quality
//!   diff <a.json> <b.json>                             cosine between two vector sets
//!
//! Results never print full paths; images are named by file name only.

mod model;
mod preprocess;
mod siglip;

use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{Context, Result, bail};
use image::{DynamicImage, ImageDecoder, ImageReader, RgbImage};
use ort::session::Session;
use serde::{Deserialize, Serialize};

use model::{Embedder, cosine, truncate};
use preprocess::{ImageInput, PATCH_DIM, preprocess};
use siglip::Siglip;

/// The model under test: EmbeddingGemma 2 (default) or SigLIP 2 base with `MODEL=siglip2`.
enum Any {
    Gemma(Embedder),
    Siglip(Siglip),
}

struct Embedded {
    vector: Vec<f32>,
    tokens: usize,
    preprocess_ms: f64,
    vision_ms: f64,
    text_ms: f64,
}

impl Any {
    fn load(env: &ort::environment::Environment, variant: &str, threads: usize) -> Result<Self> {
        if std::env::var("MODEL").as_deref() == Ok("siglip2") {
            let dir = model_dir().with_file_name("kova-t1-siglip2");
            Ok(Self::Siglip(Siglip::load(env, &dir, threads)?))
        } else {
            Ok(Self::Gemma(Embedder::load(
                env,
                &model_dir(),
                variant,
                threads,
            )?))
        }
    }

    fn name(&self, variant: &str) -> String {
        match self {
            Self::Gemma(_) => format!("embeddinggemma2-{variant}-b{}", budget()),
            Self::Siglip(_) => "siglip2-base-224-quantized".into(),
        }
    }

    fn load_ms(&self) -> f64 {
        match self {
            Self::Gemma(e) => e.load_ms,
            Self::Siglip(s) => s.load_ms,
        }
    }

    fn embed_query(&mut self, query: &str) -> Result<Vec<f32>> {
        match self {
            Self::Gemma(e) => e.embed_query(query),
            Self::Siglip(s) => s.embed_query(query),
        }
    }

    fn embed_rgb(&mut self, rgb: &RgbImage) -> Result<Embedded> {
        let t = Instant::now();
        match self {
            Self::Gemma(e) => {
                let input = preprocess(rgb, budget())?;
                let preprocess_ms = ms(t);
                let (vector, timings) = e.embed_image(&input)?;
                Ok(Embedded {
                    vector,
                    tokens: input.soft_tokens,
                    preprocess_ms,
                    vision_ms: timings.vision_ms,
                    text_ms: timings.text_ms,
                })
            }
            Self::Siglip(s) => {
                let pixels = Siglip::preprocess(rgb)?;
                let preprocess_ms = ms(t);
                let t = Instant::now();
                let vector = s.embed_pixels(pixels)?;
                Ok(Embedded {
                    vector,
                    tokens: 196,
                    preprocess_ms,
                    vision_ms: ms(t),
                    text_ms: 0.0,
                })
            }
        }
    }
}

/// Vision token budget: 70, 140, 280 (the model default), 560 or 1120. Set with `BUDGET=`.
fn budget() -> usize {
    std::env::var("BUDGET")
        .ok()
        .and_then(|b| b.parse().ok())
        .unwrap_or(280)
}

fn model_dir() -> PathBuf {
    std::env::var_os("MODEL_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").expect("HOME")).join(".cache/kova-t1")
        })
}

fn name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map_or_else(|| "?".into(), |n| n.to_string_lossy().into_owned())
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1e3
}

/// Peak and current resident memory in MB (Linux /proc).
fn rss_mb() -> (f64, f64) {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let field = |key: &str| {
        status
            .lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|kb| kb.parse::<f64>().ok())
            .map_or(0.0, |kb| kb / 1024.0)
    };
    (field("VmHWM:"), field("VmRSS:"))
}

fn load_rgb(path: &str, orient: bool) -> Result<RgbImage> {
    let mut decoder = ImageReader::open(path)?
        .with_guessed_format()?
        .into_decoder()?;
    let orientation = decoder.orientation()?;
    let mut image = if std::env::var_os("FAST_DECODE").is_some() {
        // Kova's thumbnail decode path: JPEG DCT scaling to at least 1024 px on both axes,
        // comfortably above the processor's ~800 px target.
        drop(decoder);
        let extension = Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        let kind = gallery_core::model::MediaKind::from_extension(extension)
            .context("unsupported extension")?;
        gallery_core::fastdecode::decode_at_least(Path::new(path), kind, 1024, 1024, false)?
    } else {
        DynamicImage::from_decoder(decoder)?
    };
    if orient {
        image.apply_orientation(orientation);
    }
    Ok(image.to_rgb8())
}

fn lines(path: &str) -> Result<Vec<String>> {
    Ok(std::fs::read_to_string(path)
        .with_context(|| format!("reading {path}"))?
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(String::from)
        .collect())
}

fn percentile(values: &[f64], p: f64) -> f64 {
    let mut v = values.to_vec();
    v.sort_by(f64::total_cmp);
    if v.is_empty() {
        return 0.0;
    }
    v[((v.len() - 1) as f64 * p).round() as usize]
}

#[derive(Deserialize)]
struct Reference {
    texts: Vec<RefText>,
    images: Vec<RefImage>,
}

#[derive(Deserialize)]
struct RefText {
    text: String,
    input_ids: Vec<i64>,
    vector: Vec<f32>,
}

#[derive(Deserialize)]
struct RefImage {
    path: String,
    soft_tokens: usize,
    input_ids: Option<Vec<i64>>,
    vector: Vec<f32>,
}

#[derive(Serialize, Deserialize)]
struct Indexed {
    name: String,
    width: u32,
    height: u32,
    soft_tokens: usize,
    decode_ms: f64,
    preprocess_ms: f64,
    vision_ms: f64,
    text_ms: f64,
    vector: Vec<f32>,
}

#[derive(Serialize, Deserialize)]
struct IndexFile {
    variant: String,
    threads: usize,
    load_ms: f64,
    rss_after_load_mb: f64,
    peak_rss_mb: f64,
    images: Vec<Indexed>,
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(command) = args.first() else {
        bail!("usage: see src/main.rs");
    };
    let env = ort::init().with_name("kova-t1").build()?;
    match command.as_str() {
        "probe" => {
            for path in &args[1..] {
                let session = Session::builder(&env)?.commit_from_file(path)?;
                println!("== {}", name(path));
                for input in session.inputs() {
                    println!("  in  {} {:?}", input.name(), input.dtype());
                }
                for output in session.outputs() {
                    println!("  out {} {:?}", output.name(), output.dtype());
                }
            }
        }
        "compare" => compare(&env, &args[1], &args[2])?,
        "index" => index(&env, &args[1], args[2].parse()?, &args[3], &args[4])?,
        "eval" => eval(&env, &args[1], args[2].parse()?, &args[3], &args[4])?,
        "diff" => diff(&args[1], &args[2])?,
        "gemma-queries" => {
            // Token ids and vectors for each query line: the reference for Kova's runtime.
            let mut model = Embedder::load(&env, &model_dir(), &args[1], 4)?;
            let mut out = Vec::new();
            for q in lines(&args[2])? {
                let ids = model.query_ids(&q)?;
                let vector = model.embed_query(&q)?;
                out.push(serde_json::json!({ "text": q, "input_ids": ids, "vector": vector }));
            }
            println!("{}", serde_json::to_string(&out)?);
        }
        "siglip-queries" => {
            // Token ids and vectors for each query line, for the reference comparison.
            let dir = model_dir().with_file_name("kova-t1-siglip2");
            let mut model = Siglip::load(&env, &dir, 4)?;
            let mut out = Vec::new();
            for q in lines(&args[1])? {
                let ids = model.query_ids(&q)?;
                let vector = model.embed_query(&q)?;
                out.push(serde_json::json!({ "text": q, "input_ids": ids, "vector": vector }));
            }
            println!("{}", serde_json::to_string(&out)?);
        }
        other => bail!("unknown command {other}"),
    }
    Ok(())
}

fn compare(env: &ort::environment::Environment, variant: &str, ref_path: &str) -> Result<()> {
    let reference: Reference = serde_json::from_slice(&std::fs::read(ref_path)?)?;
    let mut embedder = Embedder::load(env, &model_dir(), variant, 4)?;

    println!("== text queries");
    let mut worst = 1f32;
    for t in &reference.texts {
        let ids = embedder.query_ids(&t.text)?;
        let v = embedder.embed_query(&t.text)?;
        let c = cosine(&v, &t.vector);
        worst = worst.min(c);
        println!(
            "  ids {} cos {c:.6}  {:?}",
            if ids == t.input_ids { "same" } else { "DIFFER" },
            t.text
        );
    }
    println!("  worst text cosine {worst:.6}");

    println!("== first image, reference pixels into the Rust graphs (graph equivalence)");
    let first = &reference.images[0];
    let pixels: Vec<f32> = std::fs::read(format!("{ref_path}.pixels.f32"))?
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    let positions: Vec<i64> = std::fs::read(format!("{ref_path}.positions.i64"))?
        .as_chunks::<8>()
        .0
        .iter()
        .map(|b| i64::from_le_bytes(*b))
        .collect();
    let max_patches = pixels.len() / PATCH_DIM;
    let ref_input = ImageInput {
        patches: pixels.clone(),
        positions: positions.clone(),
        max_patches,
        soft_tokens: first.soft_tokens,
        size: (0, 0),
    };
    if let Some(ids) = &first.input_ids {
        let same = embedder.image_ids(first.soft_tokens)? == *ids;
        println!("  image token ids {}", if same { "same" } else { "DIFFER" });
    }
    let (v, _) = embedder.embed_image(&ref_input)?;
    println!("  cos {:.6}", cosine(&v, &first.vector));

    println!("== first image, Rust preprocessing vs reference preprocessing");
    let rgb = load_rgb(&first.path, false)?;
    let mine = preprocess(&rgb, budget())?;
    let used = mine.positions.iter().filter(|&&p| p >= 0).count() / 2;
    let ref_used = positions.iter().filter(|&&p| p >= 0).count() / 2;
    let same_layout = mine.positions == positions;
    let mad: f32 = mine
        .patches
        .iter()
        .zip(&pixels)
        .map(|(a, b)| (a - b).abs())
        .sum::<f32>()
        / (used.max(1) * PATCH_DIM) as f32;
    println!(
        "  patches {used} vs {ref_used}, layout {}, mean |Δpixel| {mad:.4} (of 1.0)",
        if same_layout { "same" } else { "DIFFER" }
    );

    println!("== every image, full Rust pipeline vs full reference pipeline");
    let mut cosines = Vec::new();
    for image in &reference.images {
        let rgb = load_rgb(&image.path, false)?;
        let input = preprocess(&rgb, budget())?;
        let (v, _) = embedder.embed_image(&input)?;
        let c = cosine(&v, &image.vector);
        cosines.push(c as f64);
        println!(
            "  cos {c:.4}  tokens {} vs {}  {}",
            input.soft_tokens,
            image.soft_tokens,
            name(&image.path)
        );
    }
    println!(
        "  min {:.4}  median {:.4}",
        percentile(&cosines, 0.0),
        percentile(&cosines, 0.5)
    );
    Ok(())
}

fn index(
    env: &ort::environment::Environment,
    variant: &str,
    threads: usize,
    list: &str,
    out: &str,
) -> Result<()> {
    let paths = lines(list)?;
    let mut model = Any::load(env, variant, threads)?;
    let label = model.name(variant);
    let (_, rss_after_load) = rss_mb();
    println!(
        "{label}: loaded in {:.0} ms, RSS {rss_after_load:.0} MB",
        model.load_ms()
    );
    // Warm-up run so the first measured image does not carry one-off allocation costs.
    model.embed_rgb(&RgbImage::new(768, 768))?;

    let start = Instant::now();
    let mut images = Vec::new();
    for path in &paths {
        let t = Instant::now();
        let rgb = match load_rgb(path, true) {
            Ok(rgb) => rgb,
            Err(e) => {
                println!("  skip {}: {e}", name(path));
                continue;
            }
        };
        let decode_ms = ms(t);
        let e = model.embed_rgb(&rgb)?;
        images.push(Indexed {
            name: name(path),
            width: rgb.width(),
            height: rgb.height(),
            soft_tokens: e.tokens,
            decode_ms,
            preprocess_ms: e.preprocess_ms,
            vision_ms: e.vision_ms,
            text_ms: e.text_ms,
            vector: e.vector,
        });
    }
    let total_s = start.elapsed().as_secs_f64();
    let (peak, _) = rss_mb();
    let stat = |f: fn(&Indexed) -> f64| {
        let v: Vec<f64> = images.iter().map(f).collect();
        format!(
            "p50 {:6.1}  p95 {:6.1}",
            percentile(&v, 0.5),
            percentile(&v, 0.95)
        )
    };
    println!(
        "{} images in {total_s:.1} s = {:.2} images/s, peak RSS {peak:.0} MB",
        images.len(),
        images.len() as f64 / total_s
    );
    println!("  decode      {}", stat(|i| i.decode_ms));
    println!("  preprocess  {}", stat(|i| i.preprocess_ms));
    println!("  vision      {}", stat(|i| i.vision_ms));
    println!("  text model  {}", stat(|i| i.text_ms));
    let file = IndexFile {
        variant: label,
        threads,
        load_ms: model.load_ms(),
        rss_after_load_mb: rss_after_load,
        peak_rss_mb: peak,
        images,
    };
    std::fs::write(out, serde_json::to_vec(&file)?)?;
    Ok(())
}

/// queries.tsv: `query<TAB>expected1;expected2` where each expected entry is a file-name
/// substring. A query is a hit at k when any expected image ranks within the top k.
fn eval(
    env: &ort::environment::Environment,
    variant: &str,
    threads: usize,
    vectors: &str,
    queries: &str,
) -> Result<()> {
    let index: IndexFile = serde_json::from_slice(&std::fs::read(vectors)?)?;
    let mut model = Any::load(env, variant, threads)?;
    println!(
        "queries with {}, images from {}",
        model.name(variant),
        index.variant
    );
    model.embed_query("warm up")?;
    let rows: Vec<(String, Vec<String>)> = lines(queries)?
        .into_iter()
        .map(|l| {
            let (q, e) = l.split_once('\t').unwrap_or((&l, ""));
            (
                q.to_string(),
                e.split(';')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect(),
            )
        })
        .collect();

    let mut query_ms = Vec::new();
    let mut query_vectors = Vec::new();
    for (q, _) in &rows {
        let t = Instant::now();
        query_vectors.push(model.embed_query(q)?);
        query_ms.push(ms(t));
    }
    println!(
        "{} queries, embed p50 {:.1} ms p95 {:.1} ms",
        rows.len(),
        percentile(&query_ms, 0.5),
        percentile(&query_ms, 0.95)
    );

    for dim in [768usize, 512, 256, 128] {
        let images: Vec<Vec<f32>> = index
            .images
            .iter()
            .map(|i| truncate(&i.vector, dim))
            .collect();
        let (mut r1, mut r5, mut r10, mut mrr) = (0, 0, 0, 0.0);
        let mut detail = Vec::new();
        for ((q, expected), qv) in rows.iter().zip(&query_vectors) {
            let qv = truncate(qv, dim);
            let mut ranked: Vec<(f32, usize)> = images
                .iter()
                .enumerate()
                .map(|(i, v)| (cosine(&qv, v), i))
                .collect();
            ranked.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
            let rank = ranked
                .iter()
                .position(|(_, i)| {
                    expected
                        .iter()
                        .any(|e| index.images[*i].name.contains(e.as_str()))
                })
                .map(|r| r + 1);
            if let Some(r) = rank {
                r1 += (r <= 1) as usize;
                r5 += (r <= 5) as usize;
                r10 += (r <= 10) as usize;
                mrr += 1.0 / r as f64;
            }
            if dim == 768 {
                let top: Vec<String> = ranked[..3.min(ranked.len())]
                    .iter()
                    .map(|(s, i)| format!("{:.3} {}", s, index.images[*i].name))
                    .collect();
                detail.push(format!(
                    "  rank {:>3}  {q:?}\n      top: {}",
                    rank.map_or("-".into(), |r| r.to_string()),
                    top.join(" | ")
                ));
            }
        }
        let n = rows.len() as f64;
        println!(
            "dim {dim:>3}: hit@1 {:.2}  hit@5 {:.2}  hit@10 {:.2}  MRR {:.3}",
            r1 as f64 / n,
            r5 as f64 / n,
            r10 as f64 / n,
            mrr / n
        );
        for line in detail {
            println!("{line}");
        }
    }
    Ok(())
}

fn diff(a: &str, b: &str) -> Result<()> {
    let a: IndexFile = serde_json::from_slice(&std::fs::read(a)?)?;
    let b: IndexFile = serde_json::from_slice(&std::fs::read(b)?)?;
    let c: Vec<f64> = a
        .images
        .iter()
        .zip(&b.images)
        .map(|(x, y)| cosine(&x.vector, &y.vector) as f64)
        .collect();
    println!(
        "{} vs {}: {} images, cosine min {:.4} p05 {:.4} median {:.4}",
        a.variant,
        b.variant,
        c.len(),
        percentile(&c, 0.0),
        percentile(&c, 0.05),
        percentile(&c, 0.5)
    );
    Ok(())
}
