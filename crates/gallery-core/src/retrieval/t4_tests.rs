//! T4 tests: model installation and the background worker, with an in-memory "server" and a fake
//! model. No network, no ONNX Runtime; temporary folders only.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use image::{Rgb, RgbImage};

use super::catalog::Catalog;
use super::embed::{Embedder, EmbedderLoader};
use super::folders::SearchFolders;
use super::index::{Control, ForegroundGate};
use super::install::{self, Fetcher, InstallState, Phase, Progress, Response};
use super::models::{Artifact, Family, ModelSpec};
use super::service::{Runtime, SearchService, ServiceConfig, Status};
use crate::color::compute_palette;
use crate::error::{CoreError, CoreResult};
use crate::meta::{MetadataCache, modified_at_ms};

// ---- A fake model and server -------------------------------------------------------------------

pub(super) fn spec_with(
    files: &[(&'static str, Vec<u8>)],
    revision: &'static str,
) -> &'static ModelSpec {
    let artifacts: Vec<Artifact> = files
        .iter()
        .map(|(path, bytes)| Artifact {
            path,
            size: bytes.len() as u64,
            blake3: Box::leak(blake3::hash(bytes).to_hex().to_string().into_boxed_str()),
        })
        .collect();
    Box::leak(Box::new(ModelSpec {
        id: "fake-model",
        name: "Fake",
        summary: "For tests",
        family: Family::Siglip2,
        repository: "kova/fake",
        revision,
        artifacts: Box::leak(artifacts.into_boxed_slice()),
        dims: 4,
        close_match_floor: 0.99,
        profile_key: "fake@1/pre1",
        license: "none",
        attribution: "test",
    }))
}

pub(super) fn files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("tokenizer.json", b"{\"fake\": true}".to_vec()),
        (
            "onnx/model.onnx",
            (0..200_000u32).map(|i| (i % 251) as u8).collect(),
        ),
    ]
}

/// Serves `files` for `spec`'s URLs, with switchable misbehaviour.
#[derive(Default)]
pub(super) struct FakeServer {
    files: HashMap<String, Vec<u8>>,
    /// Cut each response after this many bytes (a dropped connection).
    cut_after: Mutex<Option<usize>>,
    ignore_ranges: AtomicBool,
    /// Flip one byte of every body.
    corrupt: AtomicBool,
    /// Send this many extra bytes.
    extra: AtomicUsize,
    offsets: Mutex<Vec<u64>>,
}

impl FakeServer {
    pub(super) fn new(spec: &ModelSpec, files: &[(&'static str, Vec<u8>)]) -> Self {
        let files = files
            .iter()
            .map(|(path, bytes)| {
                let artifact = spec.artifacts.iter().find(|a| a.path == *path).unwrap();
                (spec.url(artifact), bytes.clone())
            })
            .collect();
        Self {
            files,
            ..Self::default()
        }
    }
}

struct Cut<R> {
    inner: R,
    left: usize,
}

impl<R: Read> Read for Cut<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.left == 0 {
            return Err(io::Error::new(io::ErrorKind::ConnectionReset, "dropped"));
        }
        let n = buf.len().min(self.left);
        let read = self.inner.read(&mut buf[..n])?;
        self.left -= read;
        Ok(read)
    }
}

impl Fetcher for FakeServer {
    fn get(&self, url: &str, offset: u64) -> CoreResult<Response> {
        self.offsets.lock().unwrap().push(offset);
        let mut bytes = self
            .files
            .get(url)
            .ok_or_else(|| CoreError::NotFound("404".into()))?
            .clone();
        if self.corrupt.load(Ordering::Relaxed) {
            let last = bytes.len() - 1;
            bytes[last] ^= 0xff;
        }
        bytes.extend(std::iter::repeat_n(7, self.extra.load(Ordering::Relaxed)));
        let resumed = offset > 0 && !self.ignore_ranges.load(Ordering::Relaxed);
        let body = if resumed {
            bytes[offset as usize..].to_vec()
        } else {
            bytes
        };
        let length = Some(body.len() as u64 - self.extra.load(Ordering::Relaxed) as u64);
        let reader: Box<dyn Read + Send> = match *self.cut_after.lock().unwrap() {
            Some(left) => Box::new(Cut {
                inner: io::Cursor::new(body),
                left,
            }),
            None => Box::new(io::Cursor::new(body)),
        };
        Ok(Response {
            resumed,
            length,
            body: reader,
        })
    }
}

fn never() -> AtomicBool {
    AtomicBool::new(false)
}

pub(super) fn install_with(
    models: &Path,
    spec: &'static ModelSpec,
    server: &FakeServer,
    events: &mut Vec<Progress>,
) -> CoreResult<PathBuf> {
    install::install(
        models,
        spec,
        server,
        &mut |_| Ok(()),
        &mut |p| events.push(p),
        &never(),
    )
}

// ---- Installer ---------------------------------------------------------------------------------

#[test]
fn a_model_installs_verified_and_reports_progress() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "1111111111111111111111111111111111111111");
    let server = FakeServer::new(spec, &files());
    assert_eq!(install::state(models.path(), spec), InstallState::Absent);

    let mut events = Vec::new();
    let dir = install_with(models.path(), spec, &server, &mut events).unwrap();
    assert_eq!(
        install::state(models.path(), spec),
        InstallState::Installed { dir: dir.clone() }
    );
    assert_eq!(fs::read(dir.join("onnx/model.onnx")).unwrap(), files()[1].1);
    assert!(install::verify(models.path(), spec, &never()).unwrap());
    assert!(
        !models
            .path()
            .join(".staging/fake-model-1111111111111111111111111111111111111111")
            .exists()
    );

    let done: Vec<u64> = events.iter().map(|e| e.done_bytes).collect();
    assert!(done.windows(2).all(|w| w[0] <= w[1]), "progress only grows");
    let last = events.last().unwrap();
    assert_eq!(
        (last.phase, last.done_bytes),
        (Phase::Activating, spec.total_bytes())
    );
    assert!(events.iter().all(|e| e.operation == last.operation));
}

#[test]
fn a_corrupt_download_is_rejected_and_nothing_is_activated() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "2222222222222222222222222222222222222222");
    let server = FakeServer::new(spec, &files());
    server.corrupt.store(true, Ordering::Relaxed);
    assert!(install_with(models.path(), spec, &server, &mut Vec::new()).is_err());
    assert!(!matches!(
        install::state(models.path(), spec),
        InstallState::Installed { .. }
    ));
    assert!(!models.path().join("fake-model/active").exists());
}

#[test]
fn a_dropped_connection_resumes_where_it_stopped() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "3333333333333333333333333333333333333333");
    let server = FakeServer::new(spec, &files());
    *server.cut_after.lock().unwrap() = Some(50_000);
    assert!(install_with(models.path(), spec, &server, &mut Vec::new()).is_err());
    let InstallState::Partial { downloaded } = install::state(models.path(), spec) else {
        panic!("partial download kept");
    };
    assert!(downloaded >= 50_000);

    *server.cut_after.lock().unwrap() = None;
    server.offsets.lock().unwrap().clear();
    install_with(models.path(), spec, &server, &mut Vec::new()).unwrap();
    assert!(
        server.offsets.lock().unwrap().contains(&50_000),
        "{:?}",
        server.offsets.lock().unwrap()
    );
    assert!(install::verify(models.path(), spec, &never()).unwrap());
}

#[test]
fn a_server_that_ignores_ranges_gets_a_clean_restart() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "4444444444444444444444444444444444444444");
    let server = FakeServer::new(spec, &files());
    *server.cut_after.lock().unwrap() = Some(30_000);
    assert!(install_with(models.path(), spec, &server, &mut Vec::new()).is_err());
    *server.cut_after.lock().unwrap() = None;
    server.ignore_ranges.store(true, Ordering::Relaxed);
    install_with(models.path(), spec, &server, &mut Vec::new()).unwrap();
    assert!(install::verify(models.path(), spec, &never()).unwrap());
}

#[test]
fn a_body_longer_than_expected_is_refused() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "5555555555555555555555555555555555555555");
    let server = FakeServer::new(spec, &files());
    server.extra.store(10, Ordering::Relaxed);
    assert!(install_with(models.path(), spec, &server, &mut Vec::new()).is_err());
    let staged = models
        .path()
        .join(".staging/fake-model-5555555555555555555555555555555555555555/onnx");
    for entry in fs::read_dir(staged).into_iter().flatten().flatten() {
        assert!(entry.metadata().unwrap().len() <= 200_000);
    }
}

#[test]
fn cancelling_keeps_the_partial_download() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "6666666666666666666666666666666666666666");
    let server = FakeServer::new(spec, &files());
    let cancel = AtomicBool::new(true);
    let result = install::install(
        models.path(),
        spec,
        &server,
        &mut |_| Ok(()),
        &mut |_| {},
        &cancel,
    );
    assert!(matches!(result, Err(CoreError::Cancelled)));
    assert!(!matches!(
        install::state(models.path(), spec),
        InstallState::Installed { .. }
    ));
}

#[test]
fn a_bundle_that_fails_validation_is_not_activated_but_not_downloaded_again() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "7777777777777777777777777777777777777777");
    let server = FakeServer::new(spec, &files());
    let refused = install::install(
        models.path(),
        spec,
        &server,
        &mut |_| Err(CoreError::Internal("model would not load".into())),
        &mut |_| {},
        &never(),
    );
    assert!(refused.is_err());
    assert!(!models.path().join("fake-model/active").exists());

    server.offsets.lock().unwrap().clear();
    install_with(models.path(), spec, &server, &mut Vec::new()).unwrap();
    assert!(
        server.offsets.lock().unwrap().is_empty(),
        "verified files reused"
    );
}

#[test]
fn only_one_installer_runs_at_a_time() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "8888888888888888888888888888888888888888");
    let server = FakeServer::new(spec, &files());
    let lock = fs::File::create(models.path().join(".install.lock")).unwrap();
    lock.try_lock().unwrap();
    assert!(install_with(models.path(), spec, &server, &mut Vec::new()).is_err());
    lock.unlock().unwrap();
    install_with(models.path(), spec, &server, &mut Vec::new()).unwrap();
}

#[test]
fn a_damaged_install_is_reported_and_repaired() {
    let models = tempfile::tempdir().unwrap();
    let spec = spec_with(&files(), "9999999999999999999999999999999999999999");
    let server = FakeServer::new(spec, &files());
    let dir = install_with(models.path(), spec, &server, &mut Vec::new()).unwrap();
    fs::remove_file(dir.join("tokenizer.json")).unwrap();
    assert_eq!(install::state(models.path(), spec), InstallState::Damaged);
    install_with(models.path(), spec, &server, &mut Vec::new()).unwrap();
    assert!(install::verify(models.path(), spec, &never()).unwrap());
}

#[test]
fn removing_and_cleaning_up_touch_only_model_files() {
    let models = tempfile::tempdir().unwrap();
    let old = spec_with(&files(), "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    let new = spec_with(&files(), "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    install_with(
        models.path(),
        old,
        &FakeServer::new(old, &files()),
        &mut Vec::new(),
    )
    .unwrap();
    install_with(
        models.path(),
        new,
        &FakeServer::new(new, &files()),
        &mut Vec::new(),
    )
    .unwrap();
    fs::create_dir_all(models.path().join("retired-model/abc")).unwrap();

    // The new revision's pointer replaced the old one; the old files are now stale.
    let freed = install::remove_stale(models.path(), &[*new], false).unwrap();
    assert!(freed >= old.total_bytes());
    assert!(!models.path().join("fake-model").join(old.revision).exists());
    assert!(!models.path().join("retired-model").exists());
    assert!(matches!(
        install::state(models.path(), new),
        InstallState::Installed { .. }
    ));

    install::remove(models.path(), new).unwrap();
    assert_eq!(install::state(models.path(), new), InstallState::Absent);
}

// ---- Foreground gate ---------------------------------------------------------------------------

#[test]
fn background_work_waits_for_a_quiet_moment() {
    let control = Control {
        foreground: ForegroundGate::new(Duration::from_millis(120)),
        ..Control::default()
    };
    let start = Instant::now();
    control.admit().unwrap();
    assert!(
        start.elapsed() < Duration::from_millis(50),
        "idle app: no wait"
    );

    control.foreground.touch();
    let start = Instant::now();
    control.admit().unwrap();
    assert!(start.elapsed() >= Duration::from_millis(100));

    control.cancel.store(true, Ordering::Relaxed);
    assert!(matches!(control.admit(), Err(CoreError::Cancelled)));
}

// ---- The worker --------------------------------------------------------------------------------

#[derive(Default)]
pub(super) struct Counters {
    pub(super) loads: AtomicUsize,
    pub(super) drops: AtomicUsize,
    pub(super) images: AtomicUsize,
    pub(super) queries: AtomicUsize,
    /// Make every image take this long, to catch the worker mid-pass.
    pub(super) delay_ms: AtomicUsize,
    /// Make every query take this long.
    pub(super) query_delay_ms: AtomicUsize,
    /// Fail every inference, as a broken runtime would.
    pub(super) broken: AtomicBool,
}

/// The fake model's vector for a colour: images use their top-left pixel, queries spell it
/// ("rgb 200 50 90"); anything else is a neutral query.
pub(super) fn colour_vector(r: f32, g: f32, b: f32) -> Vec<f32> {
    let v = [r + 1.0, g, b, 1.0];
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    v.iter().map(|x| x / n).collect()
}

struct FakeEmbedder {
    spec: &'static ModelSpec,
    counters: Arc<Counters>,
}

impl Drop for FakeEmbedder {
    fn drop(&mut self) {
        self.counters.drops.fetch_add(1, Ordering::SeqCst);
    }
}

impl Embedder for FakeEmbedder {
    fn spec(&self) -> &'static ModelSpec {
        self.spec
    }
    fn decode_side(&self) -> u32 {
        16
    }
    fn embed_image(&mut self, image: &RgbImage) -> CoreResult<Vec<f32>> {
        std::thread::sleep(Duration::from_millis(
            self.counters.delay_ms.load(Ordering::Relaxed) as u64,
        ));
        if self.counters.broken.load(Ordering::Relaxed) {
            return Err(CoreError::Internal("runtime failure".into()));
        }
        self.counters.images.fetch_add(1, Ordering::SeqCst);
        let p = image.get_pixel(0, 0);
        Ok(colour_vector(
            f32::from(p[0]),
            f32::from(p[1]),
            f32::from(p[2]),
        ))
    }
    fn embed_query(&mut self, text: &str) -> CoreResult<Vec<f32>> {
        std::thread::sleep(Duration::from_millis(
            self.counters.query_delay_ms.load(Ordering::Relaxed) as u64,
        ));
        self.counters.queries.fetch_add(1, Ordering::SeqCst);
        let rgb: Vec<f32> = text
            .strip_prefix("rgb ")
            .map(|rest| rest.split(' ').filter_map(|n| n.parse().ok()).collect())
            .unwrap_or_default();
        Ok(match rgb[..] {
            [r, g, b] => colour_vector(r, g, b),
            _ => vec![0.5; 4],
        })
    }
}

pub(super) struct FakeLoader(pub(super) Arc<Counters>);

impl EmbedderLoader for FakeLoader {
    fn load(
        &self,
        spec: &'static ModelSpec,
        dir: &Path,
        _threads: usize,
    ) -> CoreResult<Box<dyn Embedder>> {
        assert!(
            dir.join("tokenizer.json").is_file(),
            "loads the installed bundle"
        );
        self.0.loads.fetch_add(1, Ordering::SeqCst);
        Ok(Box::new(FakeEmbedder {
            spec,
            counters: Arc::clone(&self.0),
        }))
    }
}

pub(super) struct World {
    pub(super) home: tempfile::TempDir,
    pub(super) photos: PathBuf,
    pub(super) config: ServiceConfig,
    pub(super) counters: Arc<Counters>,
}

pub(super) fn world(photos: usize, idle_unload: Duration) -> World {
    let home = tempfile::tempdir().unwrap();
    let photo_dir = home.path().join("Pictures");
    fs::create_dir(&photo_dir).unwrap();
    for i in 0..photos {
        RgbImage::from_pixel(24, 20, Rgb([(i * 10) as u8, 50, 90]))
            .save(photo_dir.join(format!("p{i}.png")))
            .unwrap();
    }
    let photo_dir = photo_dir.canonicalize().unwrap();
    let folders_file = home.path().join("search-folders");
    SearchFolders::load(&folders_file)
        .unwrap()
        .add(&photo_dir)
        .unwrap();
    let models = home.path().join("models");
    let spec = spec_with(&files(), "cccccccccccccccccccccccccccccccccccccccc");
    install_with(
        &models,
        spec,
        &FakeServer::new(spec, &files()),
        &mut Vec::new(),
    )
    .unwrap();
    let config = ServiceConfig {
        catalog: home.path().join("search.sqlite3"),
        folders: folders_file,
        models,
        model: spec,
        offered: vec![spec],
        threads: 1,
        idle_unload,
        holder: "test-app".into(),
        palettes: None,
    };
    World {
        home,
        photos: photo_dir,
        config,
        counters: Arc::default(),
    }
}

impl World {
    pub(super) fn start(&self) -> SearchService {
        SearchService::start(
            self.config.clone(),
            Arc::new(FakeLoader(Arc::clone(&self.counters))),
            |_| {},
        )
        .unwrap()
    }

    pub(super) fn catalog(&self) -> Catalog {
        Catalog::open(&self.config.catalog).unwrap()
    }
}

pub(super) fn wait_for(
    service: &SearchService,
    what: &str,
    done: impl Fn(&Status) -> bool,
) -> Status {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let status = service.status();
        if done(&status) {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {what}: {status:?}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_pass_indexes_every_photo_then_the_model_unloads_when_idle() {
    let w = world(5, Duration::from_millis(150));
    let service = w.start();
    service.request_pass();
    let status = wait_for(&service, "the pass", |s| s.last_pass.is_some());
    let report = status.last_pass.unwrap();
    assert_eq!(report.embedded, 5, "{report:?}");
    assert_eq!(report.folders_complete, 1);
    assert_eq!(w.catalog().counts().unwrap().embeddings, 5);

    wait_for(&service, "idle unload", |s| s.runtime == Runtime::Unloaded);
    assert_eq!(w.counters.loads.load(Ordering::SeqCst), 1);
    assert_eq!(w.counters.drops.load(Ordering::SeqCst), 1);

    // Nothing new: the next pass embeds nothing and does not even load the model.
    service.request_pass();
    wait_for(&service, "second pass", |s| {
        s.last_pass.as_ref().is_some_and(|r| r.embedded == 0)
    });
    assert_eq!(w.counters.loads.load(Ordering::SeqCst), 1);
    assert_eq!(w.counters.images.load(Ordering::SeqCst), 5);
    service.shutdown();
}

#[test]
fn a_pass_caches_the_palette_of_every_photo_it_embeds() {
    let mut w = world(3, Duration::from_secs(60));
    let cache = Arc::new(MetadataCache::open(&w.home.path().join("metadata.sqlite3")).unwrap());
    w.config.palettes = Some(Arc::clone(&cache));
    let service = w.start();
    service.request_pass();
    let report = wait_for(&service, "the pass", |s| s.last_pass.is_some())
        .last_pass
        .unwrap();
    assert_eq!(report.embedded, 3, "{report:?}");
    service.shutdown();
    for i in 0..3 {
        let path = w.photos.join(format!("p{i}.png"));
        let metadata = fs::metadata(&path).unwrap();
        let palette = cache
            .palette(&path, metadata.len(), modified_at_ms(&metadata))
            .unwrap()
            .expect("a palette for every embedded photo");
        assert_eq!(palette, compute_palette(&path).unwrap());
    }
}

#[test]
fn a_broken_photo_is_recorded_once_and_a_broken_runtime_marks_nothing() {
    let w = world(2, Duration::from_secs(60));
    fs::write(w.photos.join("broken.jpg"), b"not a jpeg at all").unwrap();
    let service = w.start();
    service.request_pass();
    let report = wait_for(&service, "the pass", |s| s.last_pass.is_some())
        .last_pass
        .unwrap();
    assert_eq!((report.embedded, report.unusable), (2, 1), "{report:?}");

    // A new photo arrives, but the runtime fails: an error, and no photo is blamed.
    RgbImage::from_pixel(20, 20, Rgb([1, 2, 3]))
        .save(w.photos.join("new.png"))
        .unwrap();
    w.counters.broken.store(true, Ordering::Relaxed);
    service.request_pass();
    let status = wait_for(&service, "the failing pass", |s| s.last_error.is_some());
    assert!(status.last_error.unwrap().contains("runtime failure"));
    let (done, failed, total) = w.catalog().embedding_progress(1).unwrap();
    assert_eq!((done, failed, total), (2, 1, 4));
    service.shutdown();
}

#[test]
fn pausing_holds_work_and_resuming_finishes_it() {
    let w = world(3, Duration::from_secs(60));
    let service = w.start();
    service.pause();
    service.request_pass();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(
        w.counters.images.load(Ordering::SeqCst),
        0,
        "paused: nothing admitted"
    );
    assert_eq!(
        w.counters.loads.load(Ordering::SeqCst),
        0,
        "paused: no model loaded"
    );
    assert!(service.status().paused);
    service.resume();
    let report = wait_for(&service, "the pass", |s| s.last_pass.is_some())
        .last_pass
        .unwrap();
    assert_eq!(report.embedded, 3);
    service.shutdown();
}

#[test]
fn pausing_a_running_pass_unloads_the_model_and_keeps_finished_work() {
    // A long idle timeout: only the pause can be what unloads it.
    let w = world(20, Duration::from_secs(60));
    w.counters.delay_ms.store(20, Ordering::Relaxed);
    let service = w.start();
    service.request_pass();
    wait_for(&service, "some photos", |_| {
        w.counters.images.load(Ordering::SeqCst) >= 3
    });
    service.pause();
    wait_for(&service, "the unload", |s| {
        s.runtime == Runtime::Unloaded && s.progress.is_none()
    });
    assert_eq!(w.counters.drops.load(Ordering::SeqCst), 1);
    let done = w.counters.images.load(Ordering::SeqCst);
    assert!(done < 20, "stopped part way, after {done}");
    assert_eq!(w.catalog().counts().unwrap().embeddings as usize, done);

    service.resume();
    wait_for(&service, "the rest", |s| s.last_pass.is_some());
    assert_eq!(w.counters.images.load(Ordering::SeqCst), 20);
    service.shutdown();
}

#[test]
fn a_pause_is_remembered_after_a_restart_until_resumed() {
    let w = world(2, Duration::from_secs(60));
    let service = w.start();
    service.pause();
    service.shutdown();

    let service = w.start();
    assert!(service.status().paused);
    service.request_pass();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(w.counters.loads.load(Ordering::SeqCst), 0);
    service.resume();
    wait_for(&service, "the pass", |s| s.last_pass.is_some());
    service.shutdown();

    let service = w.start();
    assert!(!service.status().paused);
    service.shutdown();
}

#[test]
fn shutdown_stops_a_running_pass_promptly_and_keeps_finished_work() {
    let w = world(40, Duration::from_secs(60));
    w.counters.delay_ms.store(20, Ordering::Relaxed);
    let service = w.start();
    service.request_pass();
    wait_for(&service, "some progress", |_| {
        w.counters.images.load(Ordering::SeqCst) >= 3
    });
    let start = Instant::now();
    service.shutdown();
    assert!(
        start.elapsed() < Duration::from_secs(1),
        "{:?}",
        start.elapsed()
    );
    let embedded = w.catalog().counts().unwrap().embeddings;
    assert!((3..40).contains(&embedded), "{embedded}");
    assert_eq!(
        w.counters.drops.load(Ordering::SeqCst),
        1,
        "unloaded on shutdown"
    );

    // A restart picks up where it stopped, without redoing finished photos.
    w.counters.delay_ms.store(0, Ordering::Relaxed);
    let before = w.counters.images.load(Ordering::SeqCst);
    let service = w.start();
    service.request_pass();
    wait_for(&service, "the rest", |s| s.last_pass.is_some());
    assert_eq!(w.catalog().counts().unwrap().embeddings, 40);
    assert_eq!(
        w.counters.images.load(Ordering::SeqCst) - before,
        40 - embedded as usize
    );
}

#[test]
fn another_holder_of_the_lease_blocks_the_pass() {
    let w = world(1, Duration::from_secs(60));
    assert!(
        w.catalog()
            .acquire_lease("headless-indexer", 60_000)
            .unwrap()
    );
    let service = w.start();
    service.request_pass();
    let status = wait_for(&service, "the refusal", |s| s.last_error.is_some());
    assert!(status.last_error.unwrap().contains("another indexer"));
    assert_eq!(w.catalog().counts().unwrap().embeddings, 0);
    service.shutdown();
}

#[test]
fn removing_the_model_unloads_it_and_drops_its_vectors() {
    let w = world(2, Duration::from_secs(60));
    let service = w.start();
    service.request_pass();
    wait_for(&service, "the pass", |s| s.last_pass.is_some());
    assert_eq!(service.status().runtime, Runtime::Ready);

    service.remove_model(w.config.model).unwrap();
    assert_eq!(w.counters.drops.load(Ordering::SeqCst), 1);
    assert_eq!(service.install_state(), InstallState::Absent);
    assert_eq!(w.catalog().counts().unwrap().embeddings, 0);
    // Photos and the folder list are untouched.
    assert_eq!(fs::read_dir(&w.photos).unwrap().count(), 2);
    assert_eq!(
        SearchFolders::load(&w.config.folders).unwrap().list().len(),
        1
    );

    // Without a model, a pass loads nothing.
    service.request_pass();
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(w.counters.loads.load(Ordering::SeqCst), 1);
    service.shutdown();
    drop(w.home);
}
