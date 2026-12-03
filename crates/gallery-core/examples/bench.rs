//! Release-mode measurement harness for the M1 scan, metadata, and thumbnail paths.
//!
//! ```text
//! cargo run --release -p gallery-core --example bench -- <folder> <cache-dir>
//! ```
//!
//! Use a throwaway folder and cache directory. The harness never writes outside the cache
//! directory it is given and never removes any files.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use gallery_core::{
    MetadataCache, SortDirection, SortKey, SortOptions, ThumbnailConfig, ThumbnailService,
    load_metadata, scan_folder,
};

fn main() {
    let mut args = std::env::args().skip(1);
    let folder = args.next().unwrap_or_else(|| {
        eprintln!("usage: bench <folder> <cache-dir>");
        std::process::exit(2);
    });
    let cache_dir = args.next().unwrap_or_else(|| {
        eprintln!("usage: bench <folder> <cache-dir>");
        std::process::exit(2);
    });

    let folder = PathBuf::from(folder);
    let cache_dir = PathBuf::from(cache_dir);

    let cache_was_empty = !cache_dir.exists()
        || std::fs::read_dir(&cache_dir)
            .map(|mut entries| entries.next().is_none())
            .unwrap_or(true);

    println!("folder: {}", folder.display());
    println!(
        "cache:  {} ({})",
        cache_dir.display(),
        if cache_was_empty {
            "empty at start"
        } else {
            "existing at start"
        }
    );

    let started = Instant::now();
    let listing = scan_folder(
        &folder,
        SortOptions {
            key: SortKey::Name,
            direction: SortDirection::Ascending,
        },
    )
    .expect("scan folder");
    let scan_time = started.elapsed();

    println!(
        "listing: {} folders, {} images in {}",
        listing.folders.len(),
        listing.images.len(),
        format_duration(scan_time)
    );

    let paths: Vec<PathBuf> = listing
        .images
        .iter()
        .map(|image| image.path.clone())
        .collect();
    if paths.is_empty() {
        return;
    }

    std::fs::create_dir_all(&cache_dir).expect("cache dir");
    let metadata_cache =
        MetadataCache::open(&cache_dir.join("metadata.sqlite3")).expect("metadata cache");

    let started = Instant::now();
    let cold_meta = load_metadata(&paths, Some(&metadata_cache)).expect("cold metadata");
    let cold_meta_time = started.elapsed();
    println!(
        "metadata pass 1: {} entries in {} ({}/s)",
        cold_meta.len(),
        format_duration(cold_meta_time),
        rate(cold_meta.len(), cold_meta_time)
    );

    let started = Instant::now();
    let warm_meta = load_metadata(&paths, Some(&metadata_cache)).expect("warm metadata");
    let warm_meta_time = started.elapsed();
    println!(
        "metadata pass 2: {} entries in {} ({}/s)",
        warm_meta.len(),
        format_duration(warm_meta_time),
        rate(warm_meta.len(), warm_meta_time)
    );

    let service = Arc::new(ThumbnailService::new(ThumbnailConfig {
        cache_dir: cache_dir.join("thumbs"),
        freedesktop_cache_dir: None,
        workers: 8,
        video_workers: 2,
        memory_bytes: 64 * 1024 * 1024,
    }));

    let started = Instant::now();
    let cold_errors = request_in_parallel(Arc::clone(&service), &paths);
    let cold_thumb_time = started.elapsed();
    println!(
        "thumbnails pass 1: {} images in {} ({}/s, {} errors)",
        paths.len(),
        format_duration(cold_thumb_time),
        rate(paths.len(), cold_thumb_time),
        cold_errors
    );

    let started = Instant::now();
    let warm_errors = request_in_parallel(Arc::clone(&service), &paths);
    let warm_thumb_time = started.elapsed();
    println!(
        "thumbnails pass 2: {} images in {} ({}/s, {} errors)",
        paths.len(),
        format_duration(warm_thumb_time),
        rate(paths.len(), warm_thumb_time),
        warm_errors
    );

    drop(service);
}

fn request_in_parallel(service: Arc<ThumbnailService>, paths: &[PathBuf]) -> usize {
    let next = Arc::new(AtomicUsize::new(0));
    let errors = Arc::new(AtomicUsize::new(0));
    let workers = 8;

    let handles: Vec<_> = (0..workers)
        .map(|_| {
            let service = Arc::clone(&service);
            let next = Arc::clone(&next);
            let errors = Arc::clone(&errors);
            let paths = paths.to_vec();

            thread::spawn(move || {
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(path) = paths.get(index) else {
                        break;
                    };
                    if let Err(error) = service.get(path, 512) {
                        eprintln!("thumbnail error for {}: {error}", path.display());
                        errors.fetch_add(1, Ordering::Relaxed);
                    }
                }
            })
        })
        .collect();

    for handle in handles {
        handle.join().expect("thumbnail worker");
    }

    errors.load(Ordering::Relaxed)
}

fn rate(count: usize, elapsed: Duration) -> String {
    let seconds = elapsed.as_secs_f64().max(0.001);
    format!("{:.0}", count as f64 / seconds)
}

fn format_duration(duration: Duration) -> String {
    if duration.as_secs_f64() < 1.0 {
        format!("{:.0} ms", duration.as_secs_f64() * 1000.0)
    } else {
        format!("{:.2} s", duration.as_secs_f64())
    }
}
