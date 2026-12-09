//! Copy a photo or video into a folder, and take the copy away again.
//!
//! A copy never overwrites: the file is written under a hidden temporary name, compared byte for
//! byte with the original, and only then given a free name. Pasting into another folder keeps the
//! name when it is free; otherwise (and when duplicating in place) the name gets " copy", then
//! " copy 2", and so on. Undoing a copy moves it to the Trash, and only while it is still exactly
//! what was copied: a copy that has been edited since is left alone.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::error::{CoreError, CoreResult};
use crate::relocate::same_bytes;
use crate::save::{TempFile, place_without_clobber, sync_directory, temp_path_for};
use crate::trash::{trash_image, validate};

/// The most names tried before giving up (a folder with that many copies is not a real case).
const MAX_NAMES: usize = 1000;

/// A copy that was made: where it came from and where it is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyReceipt {
    pub from: PathBuf,
    pub to: PathBuf,
    size: u64,
    modified: Option<SystemTime>,
}

fn failed(message: &str) -> CoreError {
    CoreError::SaveFailed(message.to_string())
}

fn failure(error: &io::Error) -> CoreError {
    match error.kind() {
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => {
            failed("Kova does not have permission to copy files into that folder.")
        }
        io::ErrorKind::StorageFull => failed("There is not enough space in that folder."),
        io::ErrorKind::NotFound => failed("The file or folder no longer exists."),
        _ => failed("The file could not be copied."),
    }
}

/// The names a copy of `source` may take in order: its own (unless `in_place`), then
/// `name copy.ext`, `name copy 2.ext`, …
fn candidates(source: &Path, in_place: bool) -> impl Iterator<Item = String> + '_ {
    let stem = source
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extension = source
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    let own = source
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|_| !in_place);
    own.into_iter().chain((1..).map(move |n| {
        if n == 1 {
            format!("{stem} copy{extension}")
        } else {
            format!("{stem} copy {n}{extension}")
        }
    }))
}

/// Copy one photo or video into `folder`.
pub fn copy_media(path: &Path, folder: &Path) -> CoreResult<CopyReceipt> {
    let from = validate(path)?;
    if !folder.is_absolute() {
        return Err(CoreError::InvalidPath("folder is not absolute".into()));
    }
    let folder = folder.canonicalize()?;
    if !folder.is_dir() {
        return Err(CoreError::InvalidPath("not a folder".into()));
    }
    let in_place = from.parent() == Some(folder.as_path());

    let original = from.clone();
    let mut names = candidates(&original, in_place).take(MAX_NAMES);
    let first = folder.join(
        names
            .next()
            .ok_or_else(|| CoreError::InvalidPath("path has no file name".into()))?,
    );
    let mut temp = TempFile {
        path: temp_path_for(&first),
        armed: true,
    };
    let mut source = fs::File::open(&from).map_err(|error| failure(&error))?;
    let metadata = source.metadata().map_err(|error| failure(&error))?;
    write_temp(&mut source, &metadata, &temp.path, &from).map_err(|error| failure(&error))?;

    let mut destination = first;
    loop {
        match place_without_clobber(&temp.path, &destination) {
            Ok(()) => break,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                let Some(name) = names.next() else {
                    return Err(failed("That folder has too many copies of this file."));
                };
                destination = folder.join(name);
            }
            Err(error) => return Err(failure(&error)),
        }
    }
    temp.armed = false;
    sync_directory(&destination);

    let placed = fs::metadata(&destination).map_err(|error| failure(&error))?;
    Ok(CopyReceipt {
        from,
        to: destination,
        size: placed.len(),
        modified: placed.modified().ok(),
    })
}

fn write_temp(
    source: &mut fs::File,
    metadata: &fs::Metadata,
    temp: &Path,
    from: &Path,
) -> io::Result<()> {
    let mut copy = fs::File::create_new(temp)?;
    io::copy(source, &mut copy)?;
    // The copy keeps the photo's date; a filesystem that refuses either is not a reason to fail.
    if let Ok(modified) = metadata.modified() {
        let _ = copy.set_modified(modified);
    }
    let _ = copy.set_permissions(metadata.permissions());
    copy.sync_all()?;
    if !same_bytes(from, temp)? {
        return Err(io::Error::other("the copy does not match the original"));
    }
    Ok(())
}

/// Take a copy away: to the Trash, never permanently, and only if it is still what was copied.
pub fn revert_copy(receipt: &CopyReceipt) -> CoreResult<()> {
    let restore = |message: &str| CoreError::RestoreFailed(message.to_string());
    if validate(&receipt.to).is_err() {
        return Err(restore("The copy is no longer there."));
    }
    let now = fs::metadata(&receipt.to).map_err(|_| restore("The copy is no longer there."))?;
    if now.len() != receipt.size || now.modified().ok() != receipt.modified {
        return Err(restore(
            "The copy has changed since it was made, so it was kept.",
        ));
    }
    trash_image(&receipt.to).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().canonicalize().expect("canonical");
        let album = root.join("album");
        fs::create_dir(&album).expect("album");
        let photo = root.join("photo.jpg");
        fs::write(&photo, b"bytes").expect("photo");
        (dir, photo, album)
    }

    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(folder)
            .expect("read")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        names.sort();
        names
    }

    #[test]
    fn pastes_into_another_folder_keeping_the_name() {
        let (_dir, photo, album) = fixture();
        let receipt = copy_media(&photo, &album).expect("copy");
        assert_eq!(receipt.to, album.join("photo.jpg"));
        assert_eq!(fs::read(&receipt.to).expect("copy"), b"bytes");
        assert_eq!(fs::read(&photo).expect("original"), b"bytes");
        // Nothing but the copy is left behind in the destination.
        assert_eq!(names(&album), ["photo.jpg"]);
    }

    #[test]
    fn a_taken_name_becomes_copy_then_copy_2_and_nothing_is_overwritten() {
        let (_dir, photo, album) = fixture();
        fs::write(album.join("photo.jpg"), b"other").expect("taken");

        let first = copy_media(&photo, &album).expect("first");
        assert_eq!(first.to, album.join("photo copy.jpg"));
        let second = copy_media(&photo, &album).expect("second");
        assert_eq!(second.to, album.join("photo copy 2.jpg"));
        assert_eq!(fs::read(album.join("photo.jpg")).expect("kept"), b"other");
        assert_eq!(
            names(&album),
            ["photo copy 2.jpg", "photo copy.jpg", "photo.jpg"]
        );
    }

    #[test]
    fn duplicating_in_place_never_uses_the_original_name() {
        let (_dir, photo, _album) = fixture();
        let folder = photo.parent().expect("parent").to_path_buf();
        let first = copy_media(&photo, &folder).expect("first");
        assert_eq!(first.to, folder.join("photo copy.jpg"));
        let second = copy_media(&first.to, &folder).expect("second");
        assert_eq!(second.to, folder.join("photo copy copy.jpg"));
        assert_eq!(fs::read(&photo).expect("original"), b"bytes");
    }

    #[test]
    fn keeps_the_modified_time() {
        let (_dir, photo, album) = fixture();
        let old = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
        fs::File::options()
            .write(true)
            .open(&photo)
            .expect("open")
            .set_modified(old)
            .expect("set");
        let receipt = copy_media(&photo, &album).expect("copy");
        assert_eq!(
            fs::metadata(&receipt.to).expect("meta").modified().ok(),
            Some(old)
        );
    }

    #[test]
    fn refuses_unsupported_files_and_missing_folders() {
        let (dir, photo, album) = fixture();
        let text = dir.path().join("notes.txt");
        fs::write(&text, b"x").expect("txt");
        assert!(copy_media(&text, &album).is_err());
        assert!(copy_media(&photo, &album.join("missing")).is_err());
        assert!(copy_media(&photo, Path::new("relative")).is_err());
    }

    #[test]
    fn undoing_by_token_takes_only_the_copy_away() {
        use crate::ledger::RecoveryLedger;
        let (_dir, photo, album) = fixture();
        let receipt = copy_media(&photo, &album).expect("copy");
        let ledger = RecoveryLedger::new();
        let token = ledger.record_copy(receipt.clone());
        assert_eq!(ledger.affected_paths(&token), vec![receipt.to.clone()]);
        assert_eq!(ledger.undo(&token).expect("undo"), receipt.to);
        assert!(!receipt.to.exists());
        assert_eq!(fs::read(&photo).expect("original"), b"bytes");
        // Used once: it cannot be undone again.
        assert!(ledger.undo(&token).is_err());
    }

    #[test]
    fn undo_refuses_a_copy_that_has_changed_or_gone() {
        let (_dir, photo, album) = fixture();
        let receipt = copy_media(&photo, &album).expect("copy");
        fs::write(&receipt.to, b"edited afterwards").expect("edit");
        let error = revert_copy(&receipt).expect_err("changed");
        assert!(error.user_message().contains("changed"));
        assert!(receipt.to.exists());

        fs::remove_file(&receipt.to).expect("remove");
        assert!(revert_copy(&receipt).is_err());
    }
}
