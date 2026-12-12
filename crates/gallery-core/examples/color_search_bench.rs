//! Color T4 measurement: how long a color search takes over a large folder tree, split into
//! listing the folder, reading the cached palettes, and ranking them. Generates empty `.jpg`
//! files and random palettes in a temporary folder; never touches real photos.
//!
//! ```text
//! cargo run --release -p gallery-core --example color_search_bench -- [photos] [folder-for-the-fixture]
//! ```

use std::fs::{self, File};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use gallery_core::color::ranking::{normalize_query, relevance};
use gallery_core::color::{ColorSearch, Oklab, PaletteColor};
use gallery_core::tree::{TreeOptions, scan_tree, tree_image_path};
use gallery_core::{MetadataCache, ThumbnailConfig, ThumbnailService};

/// A small deterministic generator, so every run measures the same library.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        self.0 >> 33
    }

    fn unit(&mut self) -> f32 {
        (self.next() % 10_000) as f32 / 10_000.0
    }
}

fn random_palette(rng: &mut Rng) -> Vec<PaletteColor> {
    let count = 3 + (rng.next() % 6) as usize;
    let mut left = 1.0;
    (0..count)
        .map(|i| {
            let rgb = [rng.next() as u8, rng.next() as u8, rng.next() as u8];
            let coverage = if i + 1 == count {
                left
            } else {
                left * rng.unit()
            };
            left -= coverage;
            PaletteColor {
                rgb,
                oklab: Oklab::from_srgb(rgb),
                coverage,
                salience: rng.unit(),
                accent: rng.next().is_multiple_of(5),
            }
        })
        .collect()
}

fn main() {
    let photos: usize = std::env::args()
        .nth(1)
        .and_then(|n| n.parse().ok())
        .unwrap_or(50_000);
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("library");
    let cache =
        Arc::new(MetadataCache::open(&temp.path().join("metadata.sqlite3")).expect("cache"));
    let thumbs = Arc::new(ThumbnailService::new(ThumbnailConfig {
        cache_dir: temp.path().join("thumbs"),
        freedesktop_cache_dir: None,
        workers: 1,
        video_workers: 1,
        memory_bytes: 1024 * 1024,
    }));

    let started = Instant::now();
    let mut rng = Rng(7);
    let folders = (photos / 200).max(1);
    for folder in 0..folders {
        let dir = root
            .join(format!("year{}", folder % 20))
            .join(format!("event{folder}"));
        fs::create_dir_all(&dir).expect("folder");
        for n in 0..(photos / folders) {
            File::create(dir.join(format!("IMG_{n:05}.jpg"))).expect("file");
        }
    }
    let root: PathBuf = root.canonicalize().expect("root");
    let listing = scan_tree(
        &root,
        &TreeOptions::default(),
        &AtomicBool::new(false),
        &|_| {},
    )
    .expect("scan");
    for image in &listing.images {
        let path = tree_image_path(&listing, image);
        cache
            .put_palette(
                &path,
                image.size,
                image.modified_at_ms,
                &random_palette(&mut rng),
            )
            .expect("palette");
    }
    println!(
        "Generated {} photos in {folders} folders, with palettes, in {:.1} s\n",
        listing.images.len(),
        started.elapsed().as_secs_f32()
    );

    fn best(runs: usize, mut work: impl FnMut()) -> f64 {
        (0..runs)
            .map(|_| {
                let from = Instant::now();
                work();
                from.elapsed().as_secs_f64() * 1000.0
            })
            .fold(f64::INFINITY, f64::min)
    }

    let list_ms = best(5, || {
        scan_tree(
            &root,
            &TreeOptions::default(),
            &AtomicBool::new(false),
            &|_| {},
        )
        .expect("scan");
    });
    let read_ms = best(5, || {
        let mut rows = 0;
        cache
            .palettes_under(&root, |_| {
                rows += 1;
                true
            })
            .expect("read");
        assert!(rows > 0);
    });

    let red = [200, 30, 30];
    let searches: [(&str, Vec<[u8; 3]>); 3] = [
        ("1 color", vec![red]),
        ("2 colors", vec![red, [30, 60, 200]]),
        (
            "5 colors",
            vec![
                red,
                [30, 60, 200],
                [40, 170, 60],
                [240, 220, 40],
                [250, 250, 250],
            ],
        ),
    ];
    println!("| Step ({} photos) | Best of 5 |", listing.images.len());
    println!("|---|---|");
    println!("| List the folder tree | {list_ms:.0} ms |");
    println!("| Read every cached palette (no ranking) | {read_ms:.0} ms |");
    let palettes: Vec<Vec<PaletteColor>> = {
        let mut rng = Rng(7);
        (0..listing.images.len())
            .map(|_| random_palette(&mut rng))
            .collect()
    };
    for (label, colors) in &searches {
        let query = normalize_query(colors);
        let rank_ms = best(5, || {
            let found = palettes
                .iter()
                .filter(|palette| relevance(&query, palette).is_some())
                .count();
            std::hint::black_box(found);
        });
        println!("| Rank every palette, {label} | {rank_ms:.0} ms |");
    }
    // The worst case for ranking: a black-and-white library, where every palette color is near
    // every searched color, so no photo is turned away early.
    let grays: Vec<[u8; 3]> = (0..5).map(|n| [110 + n * 9; 3]).collect();
    let gray_palettes: Vec<Vec<PaletteColor>> = {
        let mut rng = Rng(11);
        (0..listing.images.len())
            .map(|_| {
                (0..10)
                    .map(|i| {
                        let level = 100 + (rng.next() % 60) as u8;
                        let rgb = [level; 3];
                        PaletteColor {
                            rgb,
                            oklab: Oklab::from_srgb(rgb),
                            coverage: 0.1,
                            salience: 1.0 - i as f32 / 10.0,
                            accent: false,
                        }
                    })
                    .collect()
            })
            .collect()
    };
    let query = normalize_query(&grays);
    let worst_ms = best(3, || {
        let found = gray_palettes
            .iter()
            .filter(|palette| relevance(&query, palette).is_some())
            .count();
        std::hint::black_box(found);
    });
    println!(
        "| Rank every palette, worst case ({} grays against ten grays each) | {worst_ms:.0} ms |",
        query.len()
    );
    let service = ColorSearch::new(Arc::clone(&cache), Arc::clone(&thumbs));
    let mut request = 0;
    for (label, colors) in &searches {
        let mut hits = 0;
        let total = best(5, || {
            request += 1;
            let results = service.search(request, &root, colors, 100).expect("search");
            hits = results.hits.len();
            assert_eq!(results.coverage.waiting, 0);
        });
        println!("| **Whole search, {label}** ({hits} results) | {total:.0} ms |");
    }
}
