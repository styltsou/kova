//! Installing a search model: download, verify, activate (technical-plan §5).
//!
//! ```text
//! <models>/.install.lock                      one installer at a time (OS file lock)
//! <models>/.staging/<id>-<revision>/…         downloads in progress (`*.part`) and verified files
//! <models>/<id>/<revision>/…                  an activated bundle
//! <models>/<id>/active                        pointer: which revision is installed and verified
//! ```
//!
//! A model is installed only when its pointer names the pinned revision and every file is there
//! at its expected size. The presence of `.onnx` files means nothing on its own. The pointer is
//! written last, atomically, so a crash at any point leaves either the previous state or the new
//! one, and an interrupted download resumes from its `.part` files.
//!
//! The network is behind [`Fetcher`] so this module stays testable offline. URLs come only from
//! the compiled-in [`ModelSpec`].

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use super::models::{Artifact, ModelSpec};
use crate::error::{CoreError, CoreResult};

const POINTER_HEADER: &str = "kova-model 1\n";
const CHUNK: usize = 256 * 1024;
const PROGRESS_EVERY: Duration = Duration::from_millis(100);
/// Head room kept free beyond the download itself.
const SPACE_MARGIN: u64 = 64 * 1024 * 1024;

/// One HTTP response body, positioned where the server says it starts.
pub struct Response {
    /// True when the server honoured the requested offset (206 with a matching range).
    pub resumed: bool,
    /// Body length, when the server said.
    pub length: Option<u64>,
    pub body: Box<dyn Read + Send>,
}

/// Fetches a URL, optionally from a byte offset. Implemented over HTTPS by the model crate, and
/// by fakes in tests. Must fail on any status other than 200 or 206.
pub trait Fetcher: Send + Sync {
    fn get(&self, url: &str, offset: u64) -> CoreResult<Response>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Downloading,
    Verifying,
    Activating,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Progress {
    /// Distinguishes one install attempt from the next, so late events can be ignored.
    pub operation: u64,
    pub phase: Phase,
    pub done_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallState {
    Absent,
    /// A download was started and not finished; `downloaded` bytes are kept for resuming.
    Partial {
        downloaded: u64,
    },
    Installed {
        dir: PathBuf,
    },
    /// The pointer exists but the files do not match: reinstall.
    Damaged,
}

pub fn default_models_dir() -> CoreResult<PathBuf> {
    Ok(dirs::data_dir()
        .ok_or_else(|| CoreError::Internal("no data directory".into()))?
        .join("kova")
        .join("models"))
}

static OPERATIONS: AtomicU64 = AtomicU64::new(1);

fn staging_dir(models: &Path, spec: &ModelSpec) -> PathBuf {
    models
        .join(".staging")
        .join(format!("{}-{}", spec.id, spec.revision))
}

fn model_dir(models: &Path, spec: &ModelSpec) -> PathBuf {
    models.join(spec.id)
}

fn bundle_dir(models: &Path, spec: &ModelSpec) -> PathBuf {
    model_dir(models, spec).join(spec.revision)
}

fn pointer(models: &Path, spec: &ModelSpec) -> PathBuf {
    model_dir(models, spec).join("active")
}

/// The artifact's place under `dir`, refusing anything that could leave it.
fn artifact_path(dir: &Path, artifact: &Artifact) -> CoreResult<PathBuf> {
    let mut path = dir.to_owned();
    for part in artifact.path.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains('\\') {
            return Err(CoreError::InvalidPath(
                "model file path is not allowed".into(),
            ));
        }
        path.push(part);
    }
    Ok(path)
}

fn part_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".part");
    path.with_file_name(name)
}

/// Where the installed model stands. Cheap: sizes only; [`verify`] reads every byte.
pub fn state(models: &Path, spec: &ModelSpec) -> InstallState {
    match fs::read_to_string(pointer(models, spec)) {
        Ok(text) => {
            let dir = bundle_dir(models, spec);
            let sizes_match = spec.artifacts.iter().all(|a| {
                artifact_path(&dir, a)
                    .ok()
                    .and_then(|p| fs::symlink_metadata(p).ok())
                    .is_some_and(|m| m.is_file() && m.len() == a.size)
            });
            if text == pointer_text(spec) && sizes_match {
                InstallState::Installed { dir }
            } else {
                InstallState::Damaged
            }
        }
        Err(_) => {
            let staging = staging_dir(models, spec);
            let downloaded: u64 = spec
                .artifacts
                .iter()
                .filter_map(|a| artifact_path(&staging, a).ok())
                .map(|p| {
                    fs::metadata(&p)
                        .or_else(|_| fs::metadata(part_path(&p)))
                        .map_or(0, |m| m.len())
                })
                .sum();
            if downloaded > 0 {
                InstallState::Partial { downloaded }
            } else {
                InstallState::Absent
            }
        }
    }
}

fn pointer_text(spec: &ModelSpec) -> String {
    format!("{POINTER_HEADER}{}\n", spec.revision)
}

/// Hold the models folder's install lock (released when dropped, or when the process dies).
struct InstallLock(File);

impl InstallLock {
    fn take(models: &Path) -> CoreResult<Self> {
        fs::create_dir_all(models)?;
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(models.join(".install.lock"))?;
        match file.try_lock() {
            Ok(()) => Ok(Self(file)),
            Err(fs::TryLockError::WouldBlock) => Err(CoreError::Internal(
                "another model installation is running".into(),
            )),
            Err(fs::TryLockError::Error(e)) => Err(e.into()),
        }
    }
}

impl Drop for InstallLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

/// Download, verify and activate `spec`. `validate` is given the complete, hash-checked staging
/// folder and must load it (and may run a test embedding) before it is activated. Cancelling keeps
/// the partial download for the next attempt.
pub fn install(
    models: &Path,
    spec: &ModelSpec,
    fetcher: &dyn Fetcher,
    validate: &mut dyn FnMut(&Path) -> CoreResult<()>,
    progress: &mut dyn FnMut(Progress),
    cancel: &AtomicBool,
) -> CoreResult<PathBuf> {
    let _lock = InstallLock::take(models)?;
    if let InstallState::Installed { dir } = state(models, spec) {
        return Ok(dir);
    }
    let operation = OPERATIONS.fetch_add(1, Ordering::Relaxed);
    let staging = staging_dir(models, spec);
    fs::create_dir_all(&staging)?;

    let total = spec.total_bytes();
    let already = match state(models, spec) {
        InstallState::Partial { downloaded } => downloaded,
        _ => 0,
    };
    preflight_space(models, total.saturating_sub(already))?;

    let mut reporter = Reporter {
        operation,
        total,
        last: None,
        sink: progress,
    };
    let mut done = 0;
    for artifact in spec.artifacts {
        let path = artifact_path(&staging, artifact)?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        if !finished_file_ok(&path, artifact)? {
            download(spec, artifact, &path, fetcher, done, &mut reporter, cancel)?;
        }
        done += artifact.size;
        reporter.report(Phase::Downloading, done, true);
    }

    reporter.report(Phase::Verifying, total, true);
    validate(&staging)?;
    if cancel.load(Ordering::Relaxed) {
        return Err(CoreError::Cancelled);
    }

    reporter.report(Phase::Activating, total, true);
    let bundle = bundle_dir(models, spec);
    fs::create_dir_all(model_dir(models, spec))?;
    let pointer_path = pointer(models, spec);
    // A damaged previous install: forget it first, so the pointer never names a half-replaced
    // folder.
    remove_if_exists(&pointer_path)?;
    if bundle.exists() {
        fs::remove_dir_all(&bundle)?;
    }
    fs::rename(&staging, &bundle)?;
    write_atomically(&pointer_path, pointer_text(spec).as_bytes())?;
    sync_dir(&model_dir(models, spec));
    Ok(bundle)
}

/// Read every installed byte and compare with the pinned hashes ("verify contents thoroughly").
pub fn verify(models: &Path, spec: &ModelSpec, cancel: &AtomicBool) -> CoreResult<bool> {
    let InstallState::Installed { dir } = state(models, spec) else {
        return Ok(false);
    };
    for artifact in spec.artifacts {
        let path = artifact_path(&dir, artifact)?;
        if hash_file(&path, cancel)? != artifact.blake3 {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Remove an installed or partial model. The caller must have unloaded it first.
pub fn remove(models: &Path, spec: &ModelSpec) -> CoreResult<()> {
    let _lock = InstallLock::take(models)?;
    remove_if_exists(&pointer(models, spec))?;
    for dir in [model_dir(models, spec), staging_dir(models, spec)] {
        if dir.exists() {
            fs::remove_dir_all(dir)?;
        }
    }
    Ok(())
}

/// Delete revisions no pointer names and staging for models or revisions Kova no longer offers.
/// Keeps the staging of `keep_partial` (a download the user may resume). Returns bytes freed.
pub fn remove_stale(models: &Path, known: &[ModelSpec], keep_partial: bool) -> CoreResult<u64> {
    let _lock = InstallLock::take(models)?;
    let mut freed = 0;
    let Ok(entries) = fs::read_dir(models) else {
        return Ok(0);
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let path = entry.path();
        if !entry.file_type()?.is_dir() {
            continue;
        }
        if name == ".staging" {
            for staged in fs::read_dir(&path)?.flatten() {
                let wanted = keep_partial
                    && known.iter().any(|s| {
                        staged.file_name().to_str() == Some(&format!("{}-{}", s.id, s.revision))
                    });
                if !wanted {
                    freed += remove_tree(&staged.path())?;
                }
            }
            continue;
        }
        let Some(spec) = known.iter().find(|s| name.to_str() == Some(s.id)) else {
            freed += remove_tree(&path)?;
            continue;
        };
        for revision in fs::read_dir(&path)?.flatten() {
            if revision.file_type()?.is_dir()
                && revision.file_name().to_str() != Some(spec.revision)
            {
                freed += remove_tree(&revision.path())?;
            }
        }
    }
    Ok(freed)
}

fn remove_tree(path: &Path) -> CoreResult<u64> {
    let size = tree_size(path);
    fs::remove_dir_all(path)?;
    Ok(size)
}

fn tree_size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if !meta.is_dir() {
        return meta.len();
    }
    fs::read_dir(path)
        .map(|entries| entries.flatten().map(|e| tree_size(&e.path())).sum())
        .unwrap_or(0)
}

fn remove_if_exists(path: &Path) -> CoreResult<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// A finished staging file from an earlier attempt counts only if its hash matches.
fn finished_file_ok(path: &Path, artifact: &Artifact) -> CoreResult<bool> {
    match fs::metadata(path) {
        Ok(meta) if meta.len() == artifact.size => {
            if hash_file(path, &AtomicBool::new(false))? == artifact.blake3 {
                return Ok(true);
            }
            fs::remove_file(path)?;
            Ok(false)
        }
        Ok(_) => {
            fs::remove_file(path)?;
            Ok(false)
        }
        Err(_) => Ok(false),
    }
}

fn download(
    spec: &ModelSpec,
    artifact: &Artifact,
    path: &Path,
    fetcher: &dyn Fetcher,
    before: u64,
    reporter: &mut Reporter<'_>,
    cancel: &AtomicBool,
) -> CoreResult<()> {
    let part = part_path(path);
    let mut have = fs::metadata(&part).map_or(0, |m| m.len());
    if have > artifact.size {
        fs::remove_file(&part)?;
        have = 0;
    }
    let mut hasher = blake3::Hasher::new();
    if have == artifact.size {
        // Complete but never renamed: check it below without fetching anything.
        hasher.update_reader(File::open(&part)?)?;
    } else {
        let response = fetcher.get(&spec.url(artifact), have)?;
        let mut out = if have > 0 && response.resumed {
            hasher.update_reader(File::open(&part)?.take(have))?;
            File::options().append(true).open(&part)?
        } else {
            have = 0;
            File::create(&part)?
        };
        if let Some(length) = response.length
            && have + length != artifact.size
        {
            return Err(CoreError::Internal(format!(
                "model file {} has an unexpected size",
                artifact.path
            )));
        }
        let mut body = response.body;
        let mut buffer = vec![0; CHUNK];
        loop {
            if cancel.load(Ordering::Relaxed) {
                out.sync_all()?;
                return Err(CoreError::Cancelled);
            }
            let read = match body.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => read,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    out.sync_all()?;
                    return Err(e.into());
                }
            };
            if have + read as u64 > artifact.size {
                drop(out);
                fs::remove_file(&part)?;
                return Err(CoreError::Internal(format!(
                    "model file {} is larger than expected",
                    artifact.path
                )));
            }
            out.write_all(&buffer[..read])?;
            hasher.update(&buffer[..read]);
            have += read as u64;
            reporter.report(Phase::Downloading, before + have, false);
        }
        out.sync_all()?;
    }
    if have != artifact.size {
        // The connection ended early; keep what arrived for the next attempt.
        return Err(CoreError::Internal(format!(
            "download of {} ended early",
            artifact.path
        )));
    }
    if hasher.finalize().to_hex().as_str() != artifact.blake3 {
        fs::remove_file(&part)?;
        return Err(CoreError::Internal(format!(
            "model file {} failed verification",
            artifact.path
        )));
    }
    fs::rename(&part, path)?;
    Ok(())
}

fn hash_file(path: &Path, cancel: &AtomicBool) -> CoreResult<String> {
    let mut file = File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buffer = vec![0; CHUNK];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(CoreError::Cancelled);
        }
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

struct Reporter<'a> {
    operation: u64,
    total: u64,
    last: Option<Instant>,
    sink: &'a mut dyn FnMut(Progress),
}

impl Reporter<'_> {
    fn report(&mut self, phase: Phase, done: u64, force: bool) {
        let now = Instant::now();
        if !force && self.last.is_some_and(|t| now - t < PROGRESS_EVERY) {
            return;
        }
        self.last = Some(now);
        (self.sink)(Progress {
            operation: self.operation,
            phase,
            done_bytes: done,
            total_bytes: self.total,
        });
    }
}

fn write_atomically(path: &Path, bytes: &[u8]) -> CoreResult<()> {
    let temp = part_path(path);
    let mut out = File::create(&temp)?;
    out.write_all(bytes)?;
    out.sync_all()?;
    fs::rename(&temp, path)?;
    Ok(())
}

fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(dir) = File::open(dir) {
        let _ = dir.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

fn preflight_space(models: &Path, needed: u64) -> CoreResult<()> {
    if let Some(available) = available_bytes(models)
        && available < needed + SPACE_MARGIN
    {
        return Err(CoreError::Internal(format!(
            "not enough disk space for the search model: {} MB needed, {} MB free",
            (needed + SPACE_MARGIN) / 1_000_000,
            available / 1_000_000
        )));
    }
    Ok(())
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn available_bytes(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `path` is a valid C string and `stats` is written by statvfs before it is read.
    let result = unsafe { libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) };
    if result != 0 {
        return None;
    }
    // SAFETY: statvfs returned 0, so it filled the struct.
    let stats = unsafe { stats.assume_init() };
    // The field types are u64 on 64-bit glibc but narrower elsewhere.
    #[allow(clippy::unnecessary_cast)]
    Some((stats.f_bavail as u64).saturating_mul(stats.f_frsize as u64))
}

/// Porting gap: no free-space check yet outside Linux glibc; the download fails cleanly instead.
#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
fn available_bytes(_dir: &Path) -> Option<u64> {
    None
}
