//! Saving an edit: as a new `-edited` copy, or replacing the original.
//!
//! # Safety sequence
//!
//! Both modes first write the finished image to a hidden temporary file in the *same directory*
//! (so the final step can be a same-filesystem link/rename), fsync it, then re-open and decode it
//! to prove it is a valid image of the expected size. Only then does anything visible change.
//!
//! * **Copy**: the temp file is linked to `name-edited.ext` (`-2`, `-3`, … when taken) with a
//!   no-clobber hard link, so an existing file can never be overwritten, even by a race. The
//!   source is never touched.
//! * **Replace**: the original is moved to the freedesktop Trash, then the temp file is linked
//!   into the original's path. If that fails the original is restored from the Trash. A
//!   [`SaveOutcome`] carries the receipt so the replace can be undone.
//!
//! # Failure modes (what the tests inject)
//!
//! Every stage can fail, via [`Faults`]. Before the original is trashed a failure leaves the
//! original untouched and the temp file removed. After it, the original is restored; if even that
//! fails the error says the original is in the Trash. The Trash move and the rename are two
//! filesystem operations, so the sequence is **not atomic**: a process killed between them leaves
//! the original in the Trash and the finished edit in a hidden `.kova-tmp` file beside it. Both
//! are recoverable, and the crash test pins exactly that state.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{DynamicImage, ImageFormat, ImageReader};

use crate::edit::EditState;
use crate::encode::{
    JPEG_QUALITY, JPEG_TRANSFORM_QUALITY, Source, carry_metadata, encode_to_file, load_source,
};
use crate::error::{CoreError, CoreResult};
use crate::meta::{modified_at_ms, read_meta};
use crate::model::MediaKind;
use crate::trash::{TrashReceipt, restore, trash_image};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SaveMode {
    /// Write `name-edited.ext` next to the source.
    Copy,
    /// Replace the original (the original goes to the Trash first).
    Replace,
}

#[derive(Debug, Clone)]
pub struct SaveRequest<'a> {
    pub source: &'a Path,
    pub edit: EditState,
    pub mode: SaveMode,
    /// The source's modification time (ms) when editing started. The save is refused if the file
    /// has changed on disk since.
    pub expected_modified_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SaveOutcome {
    /// Where the edited image now lives.
    pub path: PathBuf,
    pub mode: SaveMode,
    /// For [`SaveMode::Replace`]: the original, now in the Trash.
    pub original: Option<TrashReceipt>,
    /// Things that could not be preserved (colour profile, EXIF, XMP). Empty when nothing was lost.
    pub warnings: Vec<String>,
    pub width: u32,
    pub height: u32,
}

/// The points where a save can be made to fail in tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// The temp file is fully written and fsynced.
    Encoded,
    /// The temp file was re-opened and decoded successfully.
    Validated,
    /// Replace only: the original is in the Trash, the new file is not in place yet.
    OriginalTrashed,
    /// About to put the new file at its final path.
    Finalizing,
}

pub trait Faults {
    fn at(&self, stage: Stage) -> io::Result<()>;
}

struct NoFaults;

impl Faults for NoFaults {
    fn at(&self, _stage: Stage) -> io::Result<()> {
        Ok(())
    }
}

pub fn save(request: &SaveRequest<'_>) -> CoreResult<SaveOutcome> {
    save_with_faults(request, &NoFaults)
}

/// Removes the temp file when dropped, unless disarmed. A killed process skips this, which is
/// the crash case the tests cover.
pub(crate) struct TempFile {
    pub(crate) path: PathBuf,
    pub(crate) armed: bool,
}

impl Drop for TempFile {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// `.name.kova-tmp-<pid>-<n>.ext`: hidden (scans skip it) and keeping the real extension.
pub(crate) fn temp_path_for(source: &Path) -> PathBuf {
    let stem = source
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extension = source
        .extension()
        .map(|extension| extension.to_string_lossy().into_owned())
        .unwrap_or_default();
    let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let name = format!(
        ".{stem}.kova-tmp-{}-{counter}.{extension}",
        std::process::id()
    );
    source.with_file_name(name)
}

fn fault(faults: &dyn Faults, stage: Stage) -> CoreResult<()> {
    faults.at(stage).map_err(CoreError::Io)
}

/// Flush the directory entry so a completed rename survives a power cut. Best effort: some
/// filesystems do not support syncing a directory.
pub(crate) fn sync_directory(path: &Path) {
    if let Some(parent) = path.parent()
        && let Ok(directory) = fs::File::open(parent)
    {
        let _ = directory.sync_all();
    }
}

/// Put `temp` at `destination` without ever replacing an existing file. A hard link is created
/// atomically and fails if the name is taken; filesystems without hard links fall back to a
/// check-then-rename.
pub(crate) fn place_without_clobber(temp: &Path, destination: &Path) -> io::Result<()> {
    match fs::hard_link(temp, destination) {
        Ok(()) => fs::remove_file(temp),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(error),
        Err(_) => {
            if fs::symlink_metadata(destination).is_ok() {
                Err(io::Error::from(io::ErrorKind::AlreadyExists))
            } else {
                fs::rename(temp, destination)
            }
        }
    }
}

/// `name-edited.ext`, then `name-edited-2.ext`, `-3`, …
fn copy_candidates(source: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    let stem = source
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extension = source
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    (1u32..=9_999).map(move |n| {
        let name = if n == 1 {
            format!("{stem}-edited{extension}")
        } else {
            format!("{stem}-edited-{n}{extension}")
        };
        source.with_file_name(name)
    })
}

fn image_format(kind: MediaKind) -> ImageFormat {
    match kind {
        MediaKind::Jpeg => ImageFormat::Jpeg,
        MediaKind::Png => ImageFormat::Png,
        MediaKind::WebP => ImageFormat::WebP,
        MediaKind::Gif => ImageFormat::Gif,
        MediaKind::Bmp => ImageFormat::Bmp,
        MediaKind::Tiff => ImageFormat::Tiff,
        // Videos never reach the encoder: `validate_source` refuses them first.
        MediaKind::Mp4 | MediaKind::Mov | MediaKind::WebM | MediaKind::Mkv => {
            unreachable!("videos are refused before saving")
        }
    }
}

/// Prove the temp file is a complete image of the expected format and size, with no stale EXIF
/// rotation left in it.
fn validate_output(path: &Path, kind: MediaKind, size: (u32, u32)) -> CoreResult<()> {
    let invalid = |reason: &str| {
        CoreError::SaveFailed(format!(
            "The edited image was not valid ({reason}), so nothing was changed."
        ))
    };

    let mut reader = ImageReader::open(path)?
        .with_guessed_format()
        .map_err(|_| invalid("unreadable"))?;
    reader.no_limits();
    if reader.format() != Some(image_format(kind)) {
        return Err(invalid("wrong format"));
    }
    let decoded = reader.decode().map_err(|_| invalid("not decodable"))?;
    if (decoded.width(), decoded.height()) != size {
        return Err(invalid("wrong size"));
    }
    if read_meta(path).is_ok_and(|meta| meta.orientation != 1) {
        return Err(invalid("stale orientation"));
    }
    Ok(())
}

/// Encode into `temp`, carry metadata, and validate. If metadata made the file invalid, retry
/// once without it and report that as a warning, so a metadata quirk never blocks a save.
fn write_validated_temp(
    source: &Source,
    rendered: &DynamicImage,
    quality: u8,
    temp: &Path,
) -> CoreResult<Vec<String>> {
    let size = (rendered.width(), rendered.height());

    let mut warnings = encode_to_file(rendered, source.kind, source.icc.as_deref(), quality, temp)?;
    warnings.extend(carry_metadata(source, temp, size));

    match validate_output(temp, source.kind, size) {
        Ok(()) => Ok(warnings),
        Err(first) => {
            // Start over with a bare encode: remove the temp file and write it again.
            fs::remove_file(temp)?;
            let mut retry =
                encode_to_file(rendered, source.kind, source.icc.as_deref(), quality, temp)?;
            validate_output(temp, source.kind, size).map_err(|_| first)?;
            retry.push("The camera details (EXIF) could not be kept.".to_string());
            Ok(retry)
        }
    }
}

#[doc(hidden)]
pub fn save_with_faults(request: &SaveRequest<'_>, faults: &dyn Faults) -> CoreResult<SaveOutcome> {
    let source = load_source(request.source)?;

    if let Some(expected) = request.expected_modified_ms
        && source.modified_ms != expected
    {
        return Err(CoreError::SaveFailed(
            "The file changed on disk after you started editing. Nothing was saved.".into(),
        ));
    }

    let (width, height) = (source.image.width(), source.image.height());
    if request.edit.is_noop(width, height) {
        return Err(CoreError::InvalidEdit("there is nothing to save".into()));
    }

    let rendered = request.edit.render(source.image.clone())?;
    let size = (rendered.width(), rendered.height());
    let quality = if request.edit.is_transform_only(width, height) {
        JPEG_TRANSFORM_QUALITY
    } else {
        JPEG_QUALITY
    };

    let mut temp = TempFile {
        path: temp_path_for(&source.path),
        armed: true,
    };
    let warnings = write_validated_temp(&source, &rendered, quality, &temp.path)?;
    fault(faults, Stage::Encoded)?;
    // `write_validated_temp` validated; the stage marks that point for injection.
    fault(faults, Stage::Validated)?;

    if let Ok(metadata) = fs::metadata(&source.path) {
        let _ = fs::set_permissions(&temp.path, metadata.permissions());
    }

    match request.mode {
        SaveMode::Copy => {
            fault(faults, Stage::Finalizing)?;
            let mut placed = None;
            for candidate in copy_candidates(&source.path) {
                match place_without_clobber(&temp.path, &candidate) {
                    Ok(()) => {
                        placed = Some(candidate);
                        break;
                    }
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(error) => return Err(CoreError::Io(error)),
                }
            }
            let path = placed.ok_or_else(|| {
                CoreError::SaveFailed("Too many edited copies already exist.".into())
            })?;
            temp.armed = false;
            sync_directory(&path);
            Ok(SaveOutcome {
                path,
                mode: SaveMode::Copy,
                original: None,
                warnings,
                width: size.0,
                height: size.1,
            })
        }
        SaveMode::Replace => {
            let receipt = trash_image(&source.path)?;

            let finalize = fault(faults, Stage::OriginalTrashed)
                .and_then(|()| fault(faults, Stage::Finalizing))
                .and_then(|()| {
                    place_without_clobber(&temp.path, &source.path).map_err(CoreError::Io)
                });

            if finalize.is_err() {
                // The original is in the Trash and the new file never arrived: put it back. The
                // underlying cause is deliberately not shown (it can contain paths).
                return Err(match restore(&receipt) {
                    Ok(()) => CoreError::SaveFailed(
                        "The edit could not be saved. Your original photo is unchanged.".into(),
                    ),
                    Err(_) => CoreError::SaveFailed(
                        "The edit could not be saved, and your original photo is in the Trash. \
                         Restore it from there."
                            .into(),
                    ),
                });
            }

            temp.armed = false;
            sync_directory(&source.path);
            Ok(SaveOutcome {
                path: source.path.clone(),
                mode: SaveMode::Replace,
                original: Some(receipt),
                warnings,
                width: size.0,
                height: size.1,
            })
        }
    }
}

/// Undo a replace: the edited file goes to the Trash and the original comes back. If bringing the
/// original back fails, the edited file is put back so nothing is lost either way.
pub fn revert_replace(edited: &Path, original: &TrashReceipt) -> CoreResult<()> {
    let edited_receipt = trash_image(edited)?;
    match restore(original) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = restore(&edited_receipt);
            Err(error)
        }
    }
}

/// Outcome of one file in a batch rotate.
pub type RotateResult = (PathBuf, CoreResult<SaveOutcome>);

/// Rotate several images 90° (clockwise or not), each through the same safe replace as a normal
/// edit. A failure on one file never stops the others; per-file outcomes are returned.
pub fn rotate_images(
    paths: &[PathBuf],
    clockwise: bool,
    mut progress: impl FnMut(usize, usize),
) -> Vec<RotateResult> {
    let total = paths.len();
    let mut results = Vec::with_capacity(total);
    for (index, path) in paths.iter().enumerate() {
        let request = SaveRequest {
            source: path,
            edit: EditState::rotation_only(clockwise),
            mode: SaveMode::Replace,
            expected_modified_ms: fs::metadata(path).ok().map(|m| modified_at_ms(&m)),
        };
        results.push((path.clone(), save(&request)));
        progress(index + 1, total);
    }
    results
}
