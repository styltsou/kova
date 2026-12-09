//! Move a photo or video to another folder, and move it back.
//!
//! A move never overwrites: a name already taken in the destination refuses the move. On the same
//! filesystem the file is linked to its new name before the old one is removed, so it always has at
//! least one name. Across filesystems it is copied under a hidden temporary name, compared byte for
//! byte, put in place, and only then removed from its old folder.

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use crate::error::{CoreError, CoreResult};
use crate::save::{TempFile, place_without_clobber, sync_directory, temp_path_for};
use crate::trash::validate;

/// Where a moved file came from and where it is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MoveReceipt {
    pub from: PathBuf,
    pub to: PathBuf,
}

const NAME_TAKEN: &str = "That folder already has a file with the same name.";

fn refused(message: &str) -> CoreError {
    CoreError::MoveFailed(message.to_string())
}

fn failure(error: io::Error) -> CoreError {
    match error.kind() {
        io::ErrorKind::AlreadyExists => refused(NAME_TAKEN),
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => {
            refused("Kova does not have permission to move this file there.")
        }
        io::ErrorKind::StorageFull => refused("There is not enough space in that folder."),
        io::ErrorKind::NotFound => refused("The file or folder no longer exists."),
        _ => refused("The file could not be moved."),
    }
}

/// Move one photo or video into `folder`, keeping its name.
pub fn move_media(path: &Path, folder: &Path) -> CoreResult<MoveReceipt> {
    let from = validate(path)?;
    if !folder.is_absolute() {
        return Err(CoreError::InvalidPath("folder is not absolute".into()));
    }
    let folder = folder.canonicalize()?;
    if !folder.is_dir() {
        return Err(CoreError::InvalidPath("not a folder".into()));
    }
    if from.parent() == Some(folder.as_path()) {
        return Err(refused("The file is already in that folder."));
    }
    let name = from
        .file_name()
        .ok_or_else(|| CoreError::InvalidPath("path has no file name".into()))?;
    let to = folder.join(name);
    relocate(&from, &to).map_err(failure)?;
    Ok(MoveReceipt { from, to })
}

/// Undo a move. Never overwrites a file that has appeared at the original path.
pub fn revert_move(receipt: &MoveReceipt) -> CoreResult<()> {
    let restore = |message: &str| CoreError::RestoreFailed(message.to_string());
    if fs::symlink_metadata(&receipt.from).is_ok() {
        return Err(restore(
            "A file with the same name already exists at the original location.",
        ));
    }
    if !receipt.from.parent().is_some_and(Path::is_dir) {
        return Err(restore("The original folder no longer exists."));
    }
    if validate(&receipt.to).is_err() {
        return Err(restore("The file is no longer where it was moved."));
    }
    relocate(&receipt.to, &receipt.from).map_err(|_| restore("The file could not be moved back."))
}

/// Give the file at `from` the name `to`, which must be free.
fn relocate(from: &Path, to: &Path) -> io::Result<()> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(io::Error::from(io::ErrorKind::AlreadyExists));
    }
    match fs::hard_link(from, to) {
        Ok(()) => remove_old_name(from, to)?,
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return Err(error),
        Err(error) if error.kind() == io::ErrorKind::CrossesDevices => copy_across(from, to)?,
        // No hard links here (exFAT, some network mounts): check, then rename.
        Err(_) => match fs::rename(from, to) {
            Err(error) if error.kind() == io::ErrorKind::CrossesDevices => copy_across(from, to)?,
            other => other?,
        },
    }
    sync_directory(to);
    sync_directory(from);
    Ok(())
}

/// Remove `from` now that `to` holds the file. If it cannot be removed, take `to` away again so
/// that a failed move leaves no second copy.
fn remove_old_name(from: &Path, to: &Path) -> io::Result<()> {
    fs::remove_file(from).inspect_err(|_| {
        let _ = fs::remove_file(to);
    })
}

fn copy_across(from: &Path, to: &Path) -> io::Result<()> {
    let mut temp = TempFile {
        path: temp_path_for(to),
        armed: true,
    };
    let mut source = fs::File::open(from)?;
    let metadata = source.metadata()?;
    let mut copy = fs::File::create_new(&temp.path)?;
    io::copy(&mut source, &mut copy)?;
    // The photo keeps its date; a filesystem that refuses either is not a reason to fail.
    if let Ok(modified) = metadata.modified() {
        let _ = copy.set_modified(modified);
    }
    let _ = copy.set_permissions(metadata.permissions());
    copy.sync_all()?;
    if !same_bytes(from, &temp.path)? {
        return Err(io::Error::other("the copy does not match the original"));
    }
    place_without_clobber(&temp.path, to)?;
    temp.armed = false;
    remove_old_name(from, to)
}

pub(crate) fn same_bytes(first: &Path, second: &Path) -> io::Result<bool> {
    let mut first = fs::File::open(first)?;
    let mut second = fs::File::open(second)?;
    if first.metadata()?.len() != second.metadata()?.len() {
        return Ok(false);
    }
    let mut a = vec![0; 64 * 1024];
    let mut b = vec![0; 64 * 1024];
    loop {
        let read = first.read(&mut a)?;
        if read == 0 {
            return Ok(true);
        }
        second.read_exact(&mut b[..read])?;
        if a[..read] != b[..read] {
            return Ok(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ledger::RecoveryLedger;

    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().canonicalize().expect("canonical");
        let album = root.join("album");
        fs::create_dir(&album).expect("album");
        let photo = root.join("photo.jpg");
        fs::write(&photo, b"bytes").expect("photo");
        (dir, photo, album)
    }

    #[test]
    fn moves_and_undoes_with_the_same_bytes() {
        let (_dir, photo, album) = fixture();
        let receipt = move_media(&photo, &album).expect("move");
        assert!(!photo.exists());
        assert_eq!(receipt.to, album.join("photo.jpg"));
        assert_eq!(fs::read(&receipt.to).expect("moved"), b"bytes");

        let ledger = RecoveryLedger::new();
        let token = ledger.record_move(receipt.clone());
        assert_eq!(ledger.moved_to(&token), Some(receipt.to.clone()));
        assert_eq!(ledger.undo(&token).expect("undo"), photo);
        assert!(!receipt.to.exists());
        assert_eq!(fs::read(&photo).expect("back"), b"bytes");
    }

    #[test]
    fn a_moved_photo_leads_its_new_folders_previews() {
        let (_dir, photo, album) = fixture();
        fs::write(album.join("a.jpg"), b"x").expect("older");
        std::thread::sleep(std::time::Duration::from_millis(30));
        move_media(&photo, &album).expect("move");
        let summary = crate::summarize_folder(&album).expect("summary");
        assert_eq!(summary.previews[0].name, "photo.jpg");
    }

    #[test]
    fn never_overwrites_in_either_direction() {
        let (_dir, photo, album) = fixture();
        let taken = album.join("photo.jpg");
        fs::write(&taken, b"other").expect("taken");

        let error = move_media(&photo, &album).expect_err("name is taken");
        assert_eq!(error.user_message(), NAME_TAKEN);
        assert_eq!(fs::read(&photo).expect("source"), b"bytes");
        assert_eq!(fs::read(&taken).expect("destination"), b"other");

        fs::remove_file(&taken).expect("free");
        let receipt = move_media(&photo, &album).expect("move");
        fs::write(&photo, b"newcomer").expect("newcomer");
        revert_move(&receipt).expect_err("original path is taken");
        assert_eq!(fs::read(&photo).expect("newcomer"), b"newcomer");
        assert_eq!(fs::read(&receipt.to).expect("moved"), b"bytes");
    }

    #[test]
    fn refuses_its_own_folder_non_media_and_missing_destinations() {
        let (_dir, photo, album) = fixture();
        let root = photo.parent().expect("root");
        move_media(&photo, root).expect_err("same folder");
        move_media(&photo, &root.join("missing")).expect_err("no folder");
        move_media(&photo, &photo).expect_err("not a folder");
        move_media(&album, root).expect_err("folders are not moved yet");
        let text = root.join("notes.txt");
        fs::write(&text, b"x").expect("text");
        move_media(&text, &album).expect_err("not media");
        assert!(photo.exists() && text.exists());
    }

    #[test]
    fn a_copy_between_filesystems_keeps_bytes_and_date() {
        let (_dir, photo, album) = fixture();
        let before = fs::metadata(&photo)
            .expect("meta")
            .modified()
            .expect("date");
        let to = album.join("photo.jpg");
        copy_across(&photo, &to).expect("copy");
        assert!(!photo.exists());
        assert_eq!(fs::read(&to).expect("moved"), b"bytes");
        assert_eq!(
            fs::metadata(&to).expect("meta").modified().expect("date"),
            before
        );
        assert_eq!(fs::read_dir(&album).expect("list").count(), 1);
    }
}
