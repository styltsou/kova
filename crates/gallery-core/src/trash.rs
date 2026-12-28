//! Move images to the freedesktop Trash and put them back.
//!
//! Kova never deletes user files permanently. Trashing and restoring go through the
//! `trash` crate, which implements the freedesktop.org Trash specification (home and per-mount
//! trash directories, `.trashinfo` files). A [`TrashReceipt`] is what undo needs to find the
//! item again.

use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;

/// Identifies one trashed file so it can be restored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrashReceipt {
    /// Where the file lived before it was trashed.
    pub original_path: PathBuf,
    /// The freedesktop identifier of the item in the Trash (its `.trashinfo` path).
    pub trash_id: String,
}

fn trash_failure(error: impl std::fmt::Display) -> CoreError {
    CoreError::TrashFailed(error.to_string())
}

/// Restore errors carry a message written for the user (no paths, no library text), because
/// `CoreError::user_message` shows it as is.
fn restore_failure(message: &str) -> CoreError {
    CoreError::RestoreFailed(message.to_string())
}

/// Validate that `path` is a plain, supported image file and return the path to trash.
///
/// Symlinks are refused rather than followed: trashing a link must never move its target,
/// and the folder scan never lists symlinks, so a symlink here means a stale or hostile path.
pub(crate) fn validate(path: &Path) -> CoreResult<PathBuf> {
    if !path.is_absolute() {
        return Err(CoreError::InvalidPath("path is not absolute".into()));
    }
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() {
        return Err(CoreError::InvalidPath("refusing to trash a symlink".into()));
    }
    if !metadata.is_file() {
        return Err(CoreError::InvalidPath("not a regular file".into()));
    }
    path.extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("only images can be trashed".into()))?;

    // Canonicalize the folder, keep the file name: the file itself is not a symlink here.
    let name = path
        .file_name()
        .ok_or_else(|| CoreError::InvalidPath("path has no file name".into()))?;
    let parent = path
        .parent()
        .ok_or_else(|| CoreError::InvalidPath("path has no parent".into()))?
        .canonicalize()?;
    Ok(parent.join(name))
}

/// Validate a supported regular media file without following a final symlink.
pub fn validate_media(path: &Path) -> CoreResult<PathBuf> {
    validate(path)
}

fn ids_for(original: &Path) -> CoreResult<HashSet<OsString>> {
    Ok(trash::os_limited::list()
        .map_err(trash_failure)?
        .into_iter()
        .filter(|item| item.original_path() == original)
        .map(|item| item.id)
        .collect())
}

/// Move one image to the Trash and return a receipt for undo.
pub fn trash_image(path: &Path) -> CoreResult<TrashReceipt> {
    let original = validate(path)?;
    trash_validated(original)
}

/// Shared Trash adaptation for paths already validated by the media or folder boundary.
pub(crate) fn trash_validated(original: PathBuf) -> CoreResult<TrashReceipt> {
    // The same path may already be in the Trash from an earlier delete; the new item is the
    // one that was not there before.
    let before = ids_for(&original)?;
    trash::delete(&original).map_err(trash_failure)?;
    let after = trash::os_limited::list().map_err(trash_failure)?;

    let item = after
        .into_iter()
        .find(|item| item.original_path() == original && !before.contains(&item.id))
        .ok_or_else(|| trash_failure("the file was trashed but could not be located"))?;

    let trash_id = item
        .id
        .into_string()
        .map_err(|_| trash_failure("trash item id is not UTF-8"))?;

    Ok(TrashReceipt {
        original_path: original,
        trash_id,
    })
}

/// Put a trashed image back where it was. Never overwrites an existing file.
pub fn restore(receipt: &TrashReceipt) -> CoreResult<()> {
    if fs::symlink_metadata(&receipt.original_path).is_ok() {
        return Err(restore_failure(
            "A file with the same name already exists at the original location.",
        ));
    }

    let parent_exists = receipt.original_path.parent().is_some_and(Path::is_dir);
    if !parent_exists {
        return Err(restore_failure("The original folder no longer exists."));
    }

    let item = trash::os_limited::list()
        .map_err(|_| restore_failure("The Trash could not be read."))?
        .into_iter()
        .find(|item| item.id.to_str() == Some(receipt.trash_id.as_str()))
        .ok_or_else(|| restore_failure("The file is no longer in the Trash."))?;

    // The id is only trusted to select an item; where it goes back to is what the Trash says.
    if item.original_path() != receipt.original_path {
        return Err(restore_failure(
            "the receipt does not match the trashed item",
        ));
    }

    trash::os_limited::restore_all([item])
        .map_err(|_| restore_failure("The file could not be restored."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ErrorCode;

    /// Fixtures live in `/tmp`, which is its own mount, so items land in that mount's trash
    /// (`/tmp/.Trash-<uid>`), never the user's home Trash. Anything left over is purged.
    struct Fixture {
        dir: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            Self {
                dir: tempfile::tempdir().expect("tempdir"),
            }
        }

        fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self
                .dir
                .path()
                .canonicalize()
                .expect("canonical")
                .join(name);
            fs::write(&path, bytes).expect("fixture");
            path
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let root = self.dir.path().canonicalize().unwrap_or_default();
            if let Ok(items) = trash::os_limited::list() {
                let ours: Vec<_> = items
                    .into_iter()
                    .filter(|item| item.original_path().starts_with(&root))
                    .collect();
                if !ours.is_empty() {
                    let _ = trash::os_limited::purge_all(ours);
                }
            }
        }
    }

    #[test]
    fn trashes_then_restores_the_exact_bytes() {
        let fixture = Fixture::new();
        let path = fixture.file("photo.jpg", b"original-bytes");

        let receipt = trash_image(&path).expect("trash");
        assert!(!path.exists(), "file leaves its folder");
        assert_eq!(receipt.original_path, path);

        restore(&receipt).expect("restore");
        assert_eq!(fs::read(&path).expect("restored"), b"original-bytes");
    }

    #[cfg(feature = "video")]
    #[test]
    fn a_video_trashes_and_restores() {
        let fixture = Fixture::new();
        let path = fixture.file("clip.mp4", b"video-bytes");

        let receipt = trash_image(&path).expect("trash");
        assert!(!path.exists());

        restore(&receipt).expect("restore");
        assert_eq!(fs::read(&path).expect("restored"), b"video-bytes");
    }

    #[test]
    fn same_name_trashed_twice_restores_the_right_item() {
        let fixture = Fixture::new();
        let path = fixture.file("dup.png", b"first");
        let first = trash_image(&path).expect("first");

        fs::write(&path, b"second").expect("recreate");
        let second = trash_image(&path).expect("second");
        assert_ne!(first.trash_id, second.trash_id);

        restore(&second).expect("restore second");
        assert_eq!(fs::read(&path).expect("read"), b"second");
    }

    #[test]
    fn restore_never_overwrites_a_file_that_appeared_since() {
        let fixture = Fixture::new();
        let path = fixture.file("clash.jpg", b"trashed");
        let receipt = trash_image(&path).expect("trash");

        fs::write(&path, b"new file").expect("new file at the same path");

        let error = restore(&receipt).expect_err("collision");
        assert_eq!(error.code(), ErrorCode::RestoreFailed);
        assert_eq!(fs::read(&path).expect("untouched"), b"new file");

        // Once the path is free again the same receipt still works.
        fs::remove_file(&path).expect("free the path");
        restore(&receipt).expect("restore after freeing");
        assert_eq!(fs::read(&path).expect("restored"), b"trashed");
    }

    #[test]
    fn restore_fails_cleanly_when_the_item_left_the_trash() {
        let fixture = Fixture::new();
        let path = fixture.file("gone.jpg", b"x");
        let receipt = trash_image(&path).expect("trash");
        restore(&receipt).expect("first restore");
        fs::remove_file(&path).expect("remove");

        let error = restore(&receipt).expect_err("already restored");
        assert_eq!(error.code(), ErrorCode::RestoreFailed);
    }

    #[test]
    fn refuses_directories_symlinks_non_images_and_relative_paths() {
        let fixture = Fixture::new();
        let image = fixture.file("real.jpg", b"x");
        let text = fixture.file("notes.txt", b"x");
        let folder = fixture.dir.path().join("folder.jpg");
        fs::create_dir(&folder).expect("dir");
        let link = fixture.dir.path().join("link.jpg");
        std::os::unix::fs::symlink(&image, &link).expect("symlink");

        assert_eq!(
            trash_image(&folder).expect_err("dir").code(),
            ErrorCode::InvalidPath
        );
        assert_eq!(
            trash_image(&link).expect_err("symlink").code(),
            ErrorCode::InvalidPath
        );
        assert_eq!(
            trash_image(&text).expect_err("txt").code(),
            ErrorCode::UnsupportedFormat
        );
        assert_eq!(
            trash_image(Path::new("relative.jpg"))
                .expect_err("relative")
                .code(),
            ErrorCode::InvalidPath
        );

        // Nothing was touched, and the symlink target in particular is still there.
        assert!(image.exists() && text.exists() && folder.exists());
    }

    #[test]
    fn missing_file_is_not_found() {
        let fixture = Fixture::new();
        let error = trash_image(&fixture.dir.path().join("missing.jpg")).expect_err("missing");
        assert_eq!(error.code(), ErrorCode::NotFound);
    }
}
