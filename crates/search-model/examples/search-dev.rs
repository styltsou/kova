//! Developer tool for photo search before it has a UI (T4). Uses the same locations as the app.
//!
//! ```text
//! cargo run --release -p search-model --example search-dev -- install      # download the model
//! cargo run --release -p search-model --example search-dev -- add ~/Pictures
//! cargo run --release -p search-model --example search-dev -- pass         # index now
//! cargo run --release -p search-model --example search-dev -- status
//! cargo run --release -p search-model --example search-dev -- search "a dog on a beach" [folder]
//! cargo run --release -p search-model --example search-dev -- remove-folder ~/Pictures
//! cargo run --release -p search-model --example search-dev -- remove-model
//! ```
//!
//! `install` takes `--from <folder>` to install from local files laid out like the repository
//! instead of downloading. `KOVA_SEARCH_HOME=<folder>` keeps the catalog, folder list and model
//! there instead of the app's own locations. `KOVA_SEARCH_MODEL=<id>` picks the model from Kova's
//! catalog (default: SigLIP 2 Base). Prints counts only, never photo paths (`search` prints the
//! file names of its top results).

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use gallery_core::retrieval::ModelSpec;
use gallery_core::retrieval::models::{EMBEDDINGGEMMA2, MODELS, SIGLIP2_BASE};
use gallery_core::retrieval::{
    Catalog, Fetcher, Response, SearchFolders, SearchService, ServiceConfig, install,
};
use gallery_core::{CoreError, CoreResult};
use search_model::{HttpsFetcher, Loader};

struct LocalFetcher(&'static ModelSpec, PathBuf);

impl Fetcher for LocalFetcher {
    fn get(&self, url: &str, offset: u64) -> CoreResult<Response> {
        let prefix = format!(
            "https://huggingface.co/{}/resolve/{}/",
            self.0.repository, self.0.revision
        );
        let relative = url
            .strip_prefix(&prefix)
            .ok_or_else(|| CoreError::Internal("unexpected URL".into()))?;
        let mut file = File::open(self.1.join(relative))?;
        let length = file.metadata()?.len() - offset;
        file.seek(SeekFrom::Start(offset))?;
        Ok(Response {
            resumed: offset > 0,
            length: Some(length),
            body: Box::new(file.take(length)),
        })
    }
}

/// The model named by `KOVA_SEARCH_MODEL`, or SigLIP 2 Base.
fn chosen_model() -> CoreResult<&'static ModelSpec> {
    let Ok(id) = std::env::var("KOVA_SEARCH_MODEL") else {
        return Ok(&SIGLIP2_BASE);
    };
    MODELS
        .iter()
        .chain([&EMBEDDINGGEMMA2])
        .find(|m| m.id == id)
        .ok_or_else(|| CoreError::Internal(format!("no model {id}")))
}

fn main() -> CoreResult<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let spec = chosen_model()?;
    let mut config = ServiceConfig::standard(spec)?;
    // Keep everything (catalog, folder list, model) under one folder instead of the app's.
    if let Some(home) = std::env::var_os("KOVA_SEARCH_HOME").map(PathBuf::from) {
        config.catalog = home.join("search.sqlite3");
        config.folders = home.join("search-folders");
        config.models = home.join("models");
    }
    match args.first().map(String::as_str) {
        Some("install") => {
            let fetcher: Arc<dyn Fetcher> = match args.get(1).map(String::as_str) {
                Some("--from") => Arc::new(LocalFetcher(
                    spec,
                    PathBuf::from(
                        args.get(2)
                            .ok_or_else(|| CoreError::Internal("--from <folder>".into()))?,
                    ),
                )),
                _ => Arc::new(HttpsFetcher::default()),
            };
            let service = SearchService::start(config, Arc::new(Loader), |_| {})?;
            let start = Instant::now();
            // Make it the model in use first (at once when nothing is indexed yet).
            println!("{:?}", service.use_model(spec.id)?);
            let handle = service.install(spec, fetcher, Arc::new(AtomicBool::new(false)), |p| {
                eprint!(
                    "\r{:?} {:>5.1} / {:.1} MB   ",
                    p.phase,
                    p.done_bytes as f64 / 1e6,
                    p.total_bytes as f64 / 1e6
                );
            })?;
            let dir = handle
                .join()
                .map_err(|_| CoreError::Internal("installer panicked".into()))??;
            eprintln!(
                "\ninstalled in {:.1} s at {}",
                start.elapsed().as_secs_f64(),
                dir.display()
            );
            service.cancel_pass();
            service.shutdown();
        }
        Some("add") => {
            let dir = args
                .get(1)
                .ok_or_else(|| CoreError::Internal("add <folder>".into()))?;
            let outcome = SearchFolders::load(&config.folders)?.add(&PathBuf::from(dir))?;
            println!("{outcome:?}");
        }
        Some("remove-folder") => {
            let dir = PathBuf::from(
                args.get(1)
                    .ok_or_else(|| CoreError::Internal("remove-folder <folder>".into()))?,
            )
            .canonicalize()?;
            let mut folders = SearchFolders::load(&config.folders)?;
            folders.remove(&dir)?;
            let removed =
                Catalog::open(&config.catalog)?.remove_root(&dir, &folders.all_paths())?;
            println!("forgot {removed} photos");
        }
        Some("remove-model") => {
            let service = SearchService::start(config, Arc::new(Loader), |_| {})?;
            service.remove_model(spec)?;
            service.shutdown();
            println!("model and its vectors removed");
        }
        Some("pass") => {
            let rss = || {
                std::fs::read_to_string("/proc/self/status")
                    .ok()
                    .and_then(|s| {
                        s.lines()
                            .find(|l| l.starts_with("VmRSS:"))
                            .and_then(|l| l.split_whitespace().nth(1)?.parse::<f64>().ok())
                    })
                    .map_or(0.0, |kb| kb / 1024.0)
            };
            let idle = Duration::from_secs(2);
            let config = ServiceConfig {
                idle_unload: idle,
                ..config
            };
            let rss_start = rss();
            let service = SearchService::start(config, Arc::new(Loader), |s| {
                if let Some(p) = s.progress {
                    eprint!("\r{:?}: {} ready of {:?}   ", p.stage, p.ready, p.total);
                }
            })?;
            if service.status().paused {
                println!("preparation is paused: resume it in Kova's Settings");
                service.shutdown();
                return Ok(());
            }
            let start = Instant::now();
            service.request_pass();
            let mut peak: f64 = 0.0;
            let report = loop {
                std::thread::sleep(Duration::from_millis(200));
                peak = peak.max(rss());
                let status = service.status();
                if let Some(error) = status.last_error {
                    return Err(CoreError::Internal(error));
                }
                if let Some(report) = status.last_pass {
                    break report;
                }
            };
            eprintln!(
                "\npass took {:.1} s: {report:?}",
                start.elapsed().as_secs_f64()
            );
            std::thread::sleep(idle + Duration::from_millis(500));
            println!(
                "RSS: start {rss_start:.0} MB, peak {peak:.0} MB, after idle unload {:.0} MB ({:?})",
                rss(),
                service.status().runtime
            );
            service.shutdown();
        }
        Some("search") => {
            // Each further argument after the first query is another query, timed separately;
            // a trailing `--in <folder>` scopes them all.
            let mut queries: Vec<&str> = args[1..].iter().map(String::as_str).collect();
            let folder = match queries.iter().position(|q| *q == "--in") {
                Some(at) => {
                    let folder = queries.get(at + 1).map(PathBuf::from);
                    queries.truncate(at);
                    folder
                }
                None => None,
            };
            let service = SearchService::start(config, Arc::new(Loader), |_| {})?;
            for (request, query) in queries.iter().enumerate() {
                let start = Instant::now();
                let result = service.search(request as u64 + 1, query, folder.as_deref(), 10)?;
                println!(
                    "{query:?}: {} hits in {:.0} ms (index generation {}, {} searched, {} waiting, \
                     coverage {:?}, {} stale)",
                    result.hits.len(),
                    start.elapsed().as_secs_f64() * 1000.0,
                    result.generation,
                    result.coverage.searched,
                    result.coverage.waiting,
                    result.coverage.kind,
                    result.stale_skipped,
                );
                for hit in result.hits.iter().take(5) {
                    let name = hit.path.file_name().unwrap_or_default().to_string_lossy();
                    println!("  {:.3}  {name}", hit.score);
                }
            }
            service.shutdown();
        }
        Some("status") => {
            println!("model: {:?}", install::state(&config.models, spec));
            for folder in SearchFolders::load(&config.folders)?.list() {
                println!("folder: {}", folder.path.display());
            }
            let catalog = Catalog::open(&config.catalog)?;
            println!("{:?}", catalog.counts()?);
            let profile = catalog.profile(spec.profile_key, spec.dims)?;
            let (done, failed, total) = catalog.embedding_progress(profile)?;
            println!("vectors: {done} ready, {failed} unusable, of {total} photos");
        }
        _ => eprintln!(
            "usage: search-dev install [--from <folder>] | add <folder> | remove-folder <folder> \
             | pass | status | search <query>... [--in <folder>] | remove-model"
        ),
    }
    Ok(())
}
