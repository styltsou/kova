//! End-to-end checks with the real model files, offline. Ignored by default: they need the T1
//! model files and reference outputs, which are not in the repository.
//!
//! ```text
//! KOVA_MODEL_SRC=~/.cache/kova-t1-siglip2 KOVA_T1_REF=<scratch>/ref_siglip.json \
//!   cargo test --release -p search-model --test real_model siglip -- --ignored --nocapture
//! KOVA_GEMMA_SRC=~/.cache/kova-t1 KOVA_GEMMA_REF=<scratch>/ref_gemma.json \
//!   cargo test --release -p search-model --test real_model gemma -- --ignored --nocapture
//! ```
//!
//! `KOVA_MODEL_SRC` / `KOVA_GEMMA_SRC` is a folder laid out like the repository; the test
//! "downloads" from it through the real installer (hash checks, bundle validation, activation).
//! `KOVA_T1_REF` is the T1 reference (transformers.js) output for SigLIP 2; `KOVA_GEMMA_REF` is the
//! T1 spike's output for EmbeddingGemma 2 at 140 image tokens (`gemma-queries` and `index`). Both
//! hold queries and photos with their vectors. Photos are only read.

use std::fs::File;
use std::io::{Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use gallery_core::retrieval::ModelSpec;
use gallery_core::retrieval::catalog::EmbeddingWork;
use gallery_core::retrieval::embed::prepare;
use gallery_core::retrieval::identify::content_hash;
use gallery_core::retrieval::install::{self, InstallState};
use gallery_core::retrieval::models::{EMBEDDINGGEMMA2, SIGLIP2_BASE};
use gallery_core::retrieval::service::validate_bundle;
use gallery_core::retrieval::{EmbedderLoader, Fetcher, Prepared, Response};
use gallery_core::{CoreError, CoreResult};
use search_model::Loader;

/// Serves `spec`'s files from a local folder laid out like the repository.
struct LocalFetcher(&'static ModelSpec, PathBuf);

impl Fetcher for LocalFetcher {
    fn get(&self, url: &str, offset: u64) -> CoreResult<Response> {
        let prefix = format!(
            "https://huggingface.co/{}/resolve/{}/",
            self.0.repository, self.0.revision
        );
        let relative = url
            .strip_prefix(&prefix)
            .ok_or_else(|| CoreError::Internal(format!("unexpected URL {url}")))?;
        let mut file = File::open(self.1.join(relative))?;
        let length = file.metadata()?.len() - offset;
        file.seek(SeekFrom::Start(offset))?;
        Ok(Response {
            resumed: offset > 0,
            length: Some(length),
            body: Box::new(file),
        })
    }
}

fn env_path(name: &str) -> Option<PathBuf> {
    let value = std::env::var_os(name)?;
    let text = value.to_string_lossy();
    Some(match text.strip_prefix("~/") {
        Some(rest) => dirs_home().join(rest),
        None => PathBuf::from(value),
    })
}

fn dirs_home() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").unwrap_or_default())
}

fn rss_mb() -> f64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("VmRSS:"))
                .and_then(|l| l.split_whitespace().nth(1)?.parse::<f64>().ok())
        })
        .map_or(0.0, |kb| kb / 1024.0)
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let dot: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let na = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let nb = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    dot / (na * nb)
}

/// Minimal JSON reading for the reference file, without a JSON dependency.
mod reference {
    pub struct Query {
        pub text: String,
        pub vector: Vec<f32>,
    }
    pub struct Photo {
        pub path: String,
        pub vector: Vec<f32>,
    }

    fn string_after(s: &str, key: &str) -> Option<String> {
        let start = s.find(&format!("\"{key}\""))?;
        let rest = &s[start + key.len() + 2..];
        let open = rest.find('"')? + 1;
        let mut out = String::new();
        let mut chars = rest[open..].chars();
        while let Some(c) = chars.next() {
            match c {
                '"' => return Some(out),
                '\\' => match chars.next()? {
                    'n' => out.push('\n'),
                    'u' => {
                        let hex: String = chars.by_ref().take(4).collect();
                        out.push(char::from_u32(u32::from_str_radix(&hex, 16).ok()?)?);
                    }
                    other => out.push(other),
                },
                c => out.push(c),
            }
        }
        None
    }

    fn numbers_after<T: std::str::FromStr>(s: &str, key: &str) -> Option<Vec<T>> {
        let start = s.find(&format!("\"{key}\""))?;
        let rest = &s[start..];
        let open = rest.find('[')? + 1;
        let close = rest[open..].find(']')? + open;
        rest[open..close]
            .split(',')
            .map(|n| n.trim().parse().ok())
            .collect()
    }

    /// Objects of the top-level array `key`, as raw text.
    fn objects<'a>(s: &'a str, key: &str) -> Vec<&'a str> {
        let Some(start) = s.find(&format!("\"{key}\"")) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        let bytes = s.as_bytes();
        let mut i = start + s[start..].find('[').unwrap_or(0) + 1;
        let mut depth = 0;
        let mut begin = 0;
        let mut in_string = false;
        while i < bytes.len() {
            let c = bytes[i];
            if in_string {
                if c == b'\\' {
                    i += 1;
                } else if c == b'"' {
                    in_string = false;
                }
            } else {
                match c {
                    b'"' => in_string = true,
                    b'{' => {
                        if depth == 0 {
                            begin = i;
                        }
                        depth += 1;
                    }
                    b'}' => {
                        depth -= 1;
                        if depth == 0 {
                            out.push(&s[begin..=i]);
                        }
                    }
                    b']' if depth == 0 => break,
                    _ => {}
                }
            }
            i += 1;
        }
        out
    }

    pub fn load(text: &str) -> (Vec<Query>, Vec<Photo>) {
        let queries = objects(text, "texts")
            .into_iter()
            .filter_map(|o| {
                Some(Query {
                    text: string_after(o, "text")?,
                    vector: numbers_after(o, "vector")?,
                })
            })
            .collect();
        let photos = objects(text, "images")
            .into_iter()
            .filter_map(|o| {
                Some(Photo {
                    path: string_after(o, "path")?,
                    vector: numbers_after(o, "vector")?,
                })
            })
            .collect();
        (queries, photos)
    }
}

#[test]
#[ignore = "needs the real model files (KOVA_MODEL_SRC)"]
fn siglip_installs_offline_and_matches_the_t1_reference() {
    let Some(source) = env_path("KOVA_MODEL_SRC") else {
        panic!("set KOVA_MODEL_SRC to a folder with the SigLIP 2 files");
    };
    let models = tempfile::tempdir().unwrap();
    let loader = Loader;
    let rss_start = rss_mb();

    // Install through the real installer: every byte hashed, bundle validated, then activated.
    let t = Instant::now();
    let mut events = 0;
    let dir = install::install(
        models.path(),
        &SIGLIP2_BASE,
        &LocalFetcher(&SIGLIP2_BASE, source),
        &mut |dir| validate_bundle(&loader, &SIGLIP2_BASE, dir),
        &mut |_| events += 1,
        &AtomicBool::new(false),
    )
    .unwrap();
    println!(
        "install (copy + verify + validate) {:>7.0} ms, {events} progress events",
        t.elapsed().as_secs_f64() * 1e3
    );
    assert_eq!(
        install::state(models.path(), &SIGLIP2_BASE),
        InstallState::Installed { dir: dir.clone() }
    );
    let t = Instant::now();
    assert!(install::verify(models.path(), &SIGLIP2_BASE, &AtomicBool::new(false)).unwrap());
    println!(
        "verify all bytes                   {:>7.0} ms",
        t.elapsed().as_secs_f64() * 1e3
    );

    let t = Instant::now();
    let mut model = loader.load(&SIGLIP2_BASE, &dir, 4).unwrap();
    println!(
        "load                               {:>7.0} ms",
        t.elapsed().as_secs_f64() * 1e3
    );
    let rss_loaded = rss_mb();

    if let Some(reference) = env_path("KOVA_T1_REF") {
        let text = std::fs::read_to_string(reference).unwrap();
        let (queries, photos) = reference::load(&text);
        assert!(
            !queries.is_empty() && !photos.is_empty(),
            "reference parsed"
        );
        let mut worst_text: f32 = 1.0;
        for query in &queries {
            let vector = model.embed_query(&query.text).unwrap();
            worst_text = worst_text.min(cosine(&vector, &query.vector));
        }
        println!(
            "queries: worst cosine to reference {worst_text:.6} ({})",
            queries.len()
        );
        assert!(worst_text > 0.9999);

        // T1 measured 0.964–0.993 against transformers.js, whose resize is not antialiased.
        let mut worst_photo: f32 = 1.0;
        // How far decoding at ≥ 448 px (JPEG DCT scaling) moves a vector from a full decode.
        let mut worst_scaling: f32 = 1.0;
        let mut times = Vec::new();
        for photo in &photos {
            let path = Path::new(&photo.path);
            let Ok(bytes) = std::fs::read(path) else {
                continue;
            };
            let root = path.parent().unwrap().canonicalize().unwrap();
            let work = EmbeddingWork {
                content_id: 0,
                hash: content_hash(&bytes),
                path: root.join(path.file_name().unwrap()),
            };
            let t = Instant::now();
            let Prepared::Image(image) = prepare(&root, &work, model.decode_side()) else {
                panic!("reference photo should prepare");
            };
            let vector = model.embed_image(&image).unwrap();
            times.push(t.elapsed().as_secs_f64() * 1e3);
            let Prepared::Image(full) = prepare(&root, &work, 1_000_000) else {
                panic!("reference photo should prepare");
            };
            let full_vector = model.embed_image(&full).unwrap();
            let scaled_vs_full = cosine(&vector, &full_vector);
            println!(
                "  photo {}x{} decoded at {}x{}: vs reference {:.4} (full decode {:.4}), \
                 scaled vs full decode {scaled_vs_full:.4}",
                full.width(),
                full.height(),
                image.width(),
                image.height(),
                cosine(&vector, &photo.vector),
                cosine(&full_vector, &photo.vector)
            );
            worst_photo = worst_photo.min(cosine(&full_vector, &photo.vector));
            worst_scaling = worst_scaling.min(scaled_vs_full);
        }
        times.sort_by(f64::total_cmp);
        println!(
            "photos: worst cosine to reference {worst_photo:.4} ({}), read+decode+embed median {:.0} ms",
            times.len(),
            times.get(times.len() / 2).copied().unwrap_or(0.0)
        );
        println!("scaled decode vs full decode: worst cosine {worst_scaling:.4}");
        assert!(worst_photo > 0.96, "full pipeline drifted from T1");
        assert!(worst_scaling > 0.98, "scaled decode moves vectors too far");
    }

    drop(model);
    let rss_dropped = rss_mb();
    gallery_core::retrieval::service::release_freed_memory();
    let rss_unloaded = rss_mb();
    println!(
        "RSS: start {rss_start:.0} MB, loaded {rss_loaded:.0} MB, dropped {rss_dropped:.0} MB, \
         after unload (trimmed) {rss_unloaded:.0} MB"
    );
}

#[test]
#[ignore = "needs the real model files (KOVA_GEMMA_SRC)"]
fn gemma_installs_offline_and_matches_the_t1_spike() {
    let Some(source) = env_path("KOVA_GEMMA_SRC") else {
        panic!("set KOVA_GEMMA_SRC to a folder with the EmbeddingGemma 2 files");
    };
    let spec = &EMBEDDINGGEMMA2;
    let models = tempfile::tempdir().unwrap();
    let loader = Loader;

    let t = Instant::now();
    let dir = install::install(
        models.path(),
        spec,
        &LocalFetcher(spec, source),
        &mut |dir| validate_bundle(&loader, spec, dir),
        &mut |_| {},
        &AtomicBool::new(false),
    )
    .unwrap();
    println!(
        "install (copy + verify + validate) {:>7.0} ms",
        t.elapsed().as_secs_f64() * 1e3
    );
    assert_eq!(
        install::state(models.path(), spec),
        InstallState::Installed { dir: dir.clone() }
    );

    let t = Instant::now();
    let mut model = loader.load(spec, &dir, 4).unwrap();
    println!(
        "load                               {:>7.0} ms, RSS {:.0} MB",
        t.elapsed().as_secs_f64() * 1e3,
        rss_mb()
    );
    assert_eq!(model.decode_side(), 1056);

    let Some(reference) = env_path("KOVA_GEMMA_REF") else {
        return;
    };
    let text = std::fs::read_to_string(reference).unwrap();
    let (queries, photos) = reference::load(&text);
    assert!(
        !queries.is_empty() && !photos.is_empty(),
        "reference parsed"
    );

    let mut worst_text: f32 = 1.0;
    for query in &queries {
        let t = Instant::now();
        let vector = model.embed_query(&query.text).unwrap();
        let c = cosine(&vector, &query.vector);
        println!(
            "  query {:>5.0} ms  cos {c:.6}",
            t.elapsed().as_secs_f64() * 1e3
        );
        worst_text = worst_text.min(c);
    }
    println!("queries: worst cosine to the spike {worst_text:.6}");
    assert!(worst_text > 0.9999);

    let mut worst_full: f32 = 1.0;
    let mut worst_scaling: f32 = 1.0;
    for photo in &photos {
        let path = Path::new(&photo.path);
        let bytes = std::fs::read(path).unwrap();
        let root = path.parent().unwrap().canonicalize().unwrap();
        let work = EmbeddingWork {
            content_id: 0,
            hash: content_hash(&bytes),
            path: root.join(path.file_name().unwrap()),
        };
        let Prepared::Image(full) = prepare(&root, &work, 1_000_000) else {
            panic!("reference photo should prepare");
        };
        let t = Instant::now();
        let full_vector = model.embed_image(&full).unwrap();
        let ms = t.elapsed().as_secs_f64() * 1e3;
        let Prepared::Image(scaled) = prepare(&root, &work, model.decode_side()) else {
            panic!("reference photo should prepare");
        };
        let scaled_vector = model.embed_image(&scaled).unwrap();
        let vs_spike = cosine(&full_vector, &photo.vector);
        let scaled_vs_full = cosine(&scaled_vector, &full_vector);
        println!(
            "  photo {}x{} (decoded at {}x{}): {ms:>5.0} ms, vs spike {vs_spike:.6}, \
             scaled vs full decode {scaled_vs_full:.4}",
            full.width(),
            full.height(),
            scaled.width(),
            scaled.height(),
        );
        worst_full = worst_full.min(vs_spike);
        worst_scaling = worst_scaling.min(scaled_vs_full);
    }
    println!("photos: worst cosine to the spike {worst_full:.6}");
    println!("scaled decode vs full decode: worst cosine {worst_scaling:.4}");
    // PNGs match exactly. JPEGs land at 0.9993–0.9999: Kova decodes them with `jpeg-decoder`
    // (for DCT scaling), the spike with the `image` crate's decoder, and the two round
    // differently. The model's own steps are the same.
    assert!(worst_full > 0.999, "image pipeline differs from the spike");
    assert!(worst_scaling > 0.98, "scaled decode moves vectors too far");
}
