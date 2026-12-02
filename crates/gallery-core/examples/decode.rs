//! Where does the time go when a photo is shown? Times each stage for the given JPEG files.
//!
//! `cargo run --release -p gallery-core --example decode -- photo.jpg [more.jpg …]`

use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use std::time::Instant;

use image::imageops::FilterType;
use image::{DynamicImage, ImageReader};

fn time<T>(label: &str, f: impl FnOnce() -> T) -> T {
    let start = Instant::now();
    let value = f();
    println!(
        "  {label:<42} {:>8.1} ms",
        start.elapsed().as_secs_f64() * 1000.0
    );
    value
}

fn scaled_decode(path: &Path, target: u16) -> DynamicImage {
    let mut decoder = jpeg_decoder::Decoder::new(BufReader::new(File::open(path).expect("open")));
    decoder.read_info().expect("info");
    let (width, height) = decoder.scale(target, target).expect("scale");
    let pixels = decoder.decode().expect("decode");
    DynamicImage::ImageRgb8(
        image::RgbImage::from_raw(u32::from(width), u32::from(height), pixels).expect("rgb"),
    )
}

fn main() {
    if std::env::var("FOLIO_TIME_COLD_META").is_ok() {
        let dir = std::env::temp_dir().join(format!("folio-cold-meta-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        let paths: Vec<_> = std::env::args()
            .skip(1)
            .map(std::path::PathBuf::from)
            .collect();
        let cache = gallery_core::MetadataCache::open(&dir.join("m.sqlite3")).expect("open");
        time("load_metadata as the first thing in the process", || {
            gallery_core::load_metadata(&paths, Some(&cache)).expect("load")
        });
        time("again (cache warm)", || {
            gallery_core::load_metadata(&paths, Some(&cache)).expect("load")
        });
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }
    if std::env::var("FOLIO_TIME_CACHE").is_ok() {
        let dir = std::env::temp_dir().join(format!("folio-cache-timing-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        let cache = time("open metadata cache", || {
            gallery_core::MetadataCache::open(&dir.join("m.sqlite3")).expect("open")
        });
        let paths: Vec<_> = std::env::args()
            .skip(1)
            .map(std::path::PathBuf::from)
            .collect();
        let metas: Vec<_> = paths
            .iter()
            .map(|p| gallery_core::read_meta(p).expect("meta"))
            .collect();
        let fresh = dir.join("fresh.sqlite3");
        let fresh_cache = gallery_core::MetadataCache::open(&fresh).expect("fresh");
        time("load_metadata, cold, 16 files", || {
            gallery_core::load_metadata(&paths, Some(&fresh_cache)).expect("load")
        });
        time("load_metadata, no cache, 16 files", || {
            gallery_core::load_metadata(&paths, None).expect("load")
        });
        for path in paths.iter().take(3) {
            time("read_meta one file", || {
                gallery_core::read_meta(path).expect("meta")
            });
        }
        time("16 cache puts", || {
            for meta in &metas {
                cache.put(meta).expect("put")
            }
        });
        time("16 cache gets", || {
            for path in &paths {
                let m = std::fs::metadata(path).expect("m");
                let _ = cache.get(path, m.len(), gallery_core::meta::modified_at_ms(&m));
            }
        });
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }
    for argument in std::env::args().skip(1) {
        let path = Path::new(&argument);
        let (width, height) = image::image_dimensions(path).expect("dims");
        println!(
            "{argument}: {width} x {height} ({:.1} MP)",
            f64::from(width * height) / 1e6
        );

        time("read file", || std::fs::read(path).expect("read"));
        time("header size (imagesize)", || {
            imagesize::size(path).expect("size")
        });
        time("exif container read (kamadak)", || {
            let file = File::open(path).expect("open");
            let _ = exif::Reader::new().read_from_container(&mut BufReader::new(file));
        });
        time("read_meta (metadata pass per file)", || {
            gallery_core::read_meta(path).expect("meta")
        });
        let full = time("full decode (image crate, current)", || {
            ImageReader::open(path)
                .expect("open")
                .decode()
                .expect("decode")
        });
        time("thumbnail 512 from full (current)", || {
            full.resize_to_fill(512, 512, FilterType::Triangle)
        });
        time("thumbnail 512 from full, image::thumbnail (box)", || {
            let (w, h) = (full.width(), full.height());
            let scale = 512.0 / f64::from(w.min(h));
            let boxed = full.thumbnail_exact(
                (f64::from(w) * scale).round() as u32,
                (f64::from(h) * scale).round() as u32,
            );
            let (bw, bh) = (boxed.width(), boxed.height());
            boxed.crop_imm((bw - 512) / 2, (bh - 512) / 2, 512, 512)
        });
        let small = time("decode at 1/8-ish scale for 512 (candidate)", || {
            scaled_decode(path, 512)
        });
        println!("      -> decoded {} x {}", small.width(), small.height());
        time("thumbnail 512 from scaled decode (candidate)", || {
            small.resize_to_fill(512, 512, FilterType::Triangle)
        });
        let half = time("decode at scale for 4096 view (candidate)", || {
            scaled_decode(path, 4096)
        });
        println!("      -> decoded {} x {}", half.width(), half.height());
        println!();
    }
}
