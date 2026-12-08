use super::*;
use crate::RecoveryLedger;

struct Fixture(tempfile::TempDir);
impl Fixture {
    fn new() -> Self {
        Self(tempfile::tempdir().expect("temporary fixtures"))
    }
    fn root(&self) -> PathBuf {
        self.0.path().canonicalize().expect("root")
    }
    fn folder(&self) -> PathBuf {
        let folder = self.root().join("Trip");
        fs::create_dir(&folder).expect("folder");
        fs::create_dir(folder.join("Day 1")).expect("nested");
        fs::write(folder.join("photo.jpg"), b"photo").expect("photo");
        fs::write(folder.join(".notes"), b"private notes").expect("hidden non-media");
        fs::write(folder.join("Day 1/clip.mp4"), b"clip").expect("nested video");
        folder
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        // Only generated fixtures; never purge an unrelated item from the system Trash.
        if let Ok(items) = trash::os_limited::list() {
            let ours: Vec<_> = items
                .into_iter()
                .filter(|item| item.original_path().starts_with(self.root()))
                .collect();
            if !ours.is_empty() {
                let _ = trash::os_limited::purge_all(ours);
            }
        }
    }
}

#[test]
fn creates_and_renames_without_replacing_anything() {
    let f = Fixture::new();
    let folder = create_folder(&f.root(), "New folder").expect("create");
    fs::write(folder.join("notes.txt"), b"notes").expect("notes");
    create_folder(&f.root(), "New folder").expect_err("existing folder");
    for bad in [
        "",
        ".",
        "..",
        "../escape",
        "a/b",
        "a\\b",
        "bad\0name",
        "bad\nname",
    ] {
        create_folder(&f.root(), bad).expect_err("invalid name");
        rename_folder(&folder, bad).expect_err("invalid rename");
    }
    let change = rename_folder(&folder, "Renamed").expect("rename");
    assert!(!folder.exists());
    assert_eq!(
        fs::read(change.path.join("notes.txt")).expect("notes"),
        b"notes"
    );
    let ledger = RecoveryLedger::new();
    let token = ledger.record_folder(change.receipt);
    ledger.undo("unissued").expect_err("only issued tokens");
    fs::create_dir(&folder).expect("collision");
    ledger
        .undo(&token)
        .expect_err("never replace even an empty directory");
    assert!(ledger.contains(&token));
    fs::remove_dir(&folder).expect("remove fixture collision");
    ledger.undo(&token).expect("retry");
    assert_eq!(
        fs::read(folder.join("notes.txt")).expect("restored"),
        b"notes"
    );
    ledger.undo(&token).expect_err("token consumed");
}

#[test]
fn rename_media_preserves_extension_refuses_collisions_and_undoes() {
    let f = Fixture::new();
    let folder = f.folder();
    let photo = folder.join("photo.jpg");
    fs::write(folder.join("taken.jpg"), b"other").expect("collision");
    rename_media(&photo, "taken").expect_err("collision");
    rename_media(&photo, "../escape").expect_err("path traversal");
    let change = rename_media(&photo, "holiday").expect("rename");
    assert_eq!(
        fs::read(folder.join("holiday.jpg")).expect("renamed"),
        b"photo"
    );
    let ledger = RecoveryLedger::new();
    let token = ledger.record_folder(change.receipt);
    ledger.undo(&token).expect("undo");
    assert_eq!(fs::read(&photo).expect("restored"), b"photo");
    assert_eq!(
        fs::read(folder.join("taken.jpg")).expect("unmodified"),
        b"other"
    );
}

#[test]
fn rename_and_flatten_refuse_existing_files_directories_and_dangling_links() {
    let f = Fixture::new();
    let folder = f.folder();
    let collision = f.root().join("photo.jpg");
    fs::write(&collision, b"other").expect("collision");
    assert_eq!(plan_flatten(&folder).expect("plan").conflicts, 1);
    flatten_folder(&folder).expect_err("collision");
    assert!(folder.join(".notes").exists(), "no earlier item moved");
    assert_eq!(fs::read(&collision).expect("untouched"), b"other");
    rename_folder(&folder, "photo.jpg").expect_err("file collision");
    fs::remove_file(&collision).expect("remove fixture");
    fs::create_dir(&collision).expect("empty directory");
    flatten_folder(&folder).expect_err("empty directory collision");
    rename_folder(&folder, "photo.jpg").expect_err("directory collision");
    #[cfg(unix)]
    {
        fs::remove_dir(&collision).expect("remove fixture");
        std::os::unix::fs::symlink("missing", &collision).expect("dangling link");
        flatten_folder(&folder).expect_err("dangling links occupy a name");
    }
}

#[test]
fn flattens_all_direct_children_only_and_undo_restores_the_original_structure() {
    let f = Fixture::new();
    let folder = f.folder();
    let plan = plan_flatten(&folder).expect("plan");
    assert_eq!((plan.items, plan.conflicts, plan.parent), (3, 0, f.root()));
    let change = flatten_folder(&folder).expect("flatten");
    assert!(change.warning.is_none());
    assert!(!folder.exists());
    assert_eq!(
        fs::read(f.root().join("Day 1/clip.mp4")).expect("still nested"),
        b"clip"
    );
    assert!(!f.root().join("clip.mp4").exists());
    assert_eq!(
        fs::read(f.root().join(".notes")).expect("non-media included"),
        b"private notes"
    );
    let ledger = RecoveryLedger::new();
    let token = ledger.record_folder(change.receipt);
    assert_eq!(ledger.folder_moves(&token).len(), 3);
    ledger.undo(&token).expect("undo");
    assert_eq!(
        fs::read(folder.join("Day 1/clip.mp4")).expect("nested restored"),
        b"clip"
    );
    assert!(folder.join("photo.jpg").exists() && folder.join(".notes").exists());
    assert!(!f.root().join("photo.jpg").exists());
}

#[test]
fn a_partial_flatten_returns_an_undoable_receipt() {
    let f = Fixture::new();
    let folder = f.folder();
    let mut count = 0;
    let change = flatten_with(&folder, |m| {
        count += 1;
        if count == 2 {
            Err(refused("Injected failure"))
        } else {
            m.apply()
        }
    })
    .expect("partial outcome");
    assert!(
        change
            .warning
            .as_deref()
            .is_some_and(|s| s.contains("Use Undo"))
    );
    assert!(folder.exists());
    assert_eq!(change.receipt.moves().len(), 1);
    let ledger = RecoveryLedger::new();
    let token = ledger.record_folder(change.receipt);
    ledger.undo(&token).expect("partial undo");
    assert!(folder.join(".notes").exists());
    assert!(!f.root().join(".notes").exists());
}

#[test]
fn an_item_arriving_during_flatten_is_kept_and_undo_is_retryable() {
    let f = Fixture::new();
    let folder = f.folder();
    let change = flatten_with(&folder, |m| {
        m.apply()?;
        fs::write(folder.join("new.txt"), b"new")?;
        Ok(())
    })
    .expect("partial outcome");
    assert!(change.warning.is_some());
    assert!(folder.join("new.txt").exists());
    fs::write(folder.join("photo.jpg"), b"collision").expect("collision");
    let ledger = RecoveryLedger::new();
    let token = ledger.record_folder(change.receipt);
    ledger.undo(&token).expect_err("conflict");
    assert!(ledger.contains(&token));
    fs::remove_file(folder.join("photo.jpg")).expect("remove fixture collision");
    ledger.undo(&token).expect("retry");
    assert_eq!(
        fs::read(folder.join("photo.jpg")).expect("original"),
        b"photo"
    );
    assert_eq!(fs::read(folder.join("new.txt")).expect("new"), b"new");
}

#[test]
fn undo_refuses_a_replaced_item_and_keeps_its_receipt_after_restoring_the_container() {
    let f = Fixture::new();
    let folder = f.folder();
    let change = flatten_folder(&folder).expect("flatten");
    let moved = f.root().join("photo.jpg");
    let kept = f.root().join("kept.jpg");
    fs::rename(&moved, &kept).expect("external move");
    fs::write(&moved, b"newcomer").expect("replacement");
    let ledger = RecoveryLedger::new();
    let token = ledger.record_folder(change.receipt);
    ledger.undo(&token).expect_err("replacement refused");
    assert!(
        folder.is_dir(),
        "container restored before detecting the conflict"
    );
    assert!(ledger.contains(&token));
    assert_eq!(fs::read(&moved).expect("untouched"), b"newcomer");
    fs::remove_file(&moved).expect("remove fixture replacement");
    fs::rename(&kept, &moved).expect("put original back");
    ledger.undo(&token).expect("retry keeps progress");
    assert_eq!(
        fs::read(folder.join("photo.jpg")).expect("original"),
        b"photo"
    );
}

#[test]
fn trashing_a_folder_preserves_all_nested_contents_and_undoes_by_token() {
    let f = Fixture::new();
    let folder = f.folder();
    let receipt = trash_folder(&folder).expect("trash");
    assert!(!folder.exists());
    let ledger = RecoveryLedger::new();
    let token = ledger.record_trash(receipt);
    ledger.undo(&token).expect("undo");
    assert_eq!(
        fs::read(folder.join("Day 1/clip.mp4")).expect("video"),
        b"clip"
    );
    assert_eq!(
        fs::read(folder.join(".notes")).expect("hidden"),
        b"private notes"
    );
}

#[test]
fn empty_folder_flattening_is_undoable_and_unsafe_roots_are_refused() {
    let f = Fixture::new();
    let empty = create_folder(&f.root(), "Empty").expect("empty");
    let change = flatten_folder(&empty).expect("flatten empty");
    let ledger = RecoveryLedger::new();
    let token = ledger.record_folder(change.receipt);
    ledger.undo(&token).expect("undo empty");
    assert!(empty.is_dir());
    for path in [Path::new("relative"), Path::new("/")] {
        flatten_folder(path).expect_err("unsafe root");
        trash_folder(path).expect_err("unsafe root");
        rename_folder(path, "Other").expect_err("unsafe root");
    }
    #[cfg(unix)]
    {
        let link = f.root().join("link");
        std::os::unix::fs::symlink(&empty, &link).expect("link");
        trash_folder(&link).expect_err("refuse final symlink");
        flatten_folder(&link).expect_err("refuse final symlink");
        flatten_folder(&link.join("")).expect_err("refuse symlink with trailing separator");
        assert!(empty.is_dir());
    }
}

#[test]
fn a_destination_appearing_after_preflight_is_never_overwritten() {
    let f = Fixture::new();
    let folder = f.folder();
    let error = flatten_with(&folder, |m| {
        fs::write(&m.to, b"new arrival")?;
        m.apply()
    })
    .expect_err("atomic no-overwrite rename");
    assert!(error.user_message().contains("Nothing was overwritten"));
    assert_eq!(
        fs::read(f.root().join(".notes")).expect("new arrival"),
        b"new arrival"
    );
    assert_eq!(
        fs::read(folder.join(".notes")).expect("source preserved"),
        b"private notes"
    );
}

#[cfg(unix)]
#[test]
fn direct_links_and_non_utf8_names_move_as_entries_without_following_targets() {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;
    let f = Fixture::new();
    let folder = f.folder();
    let target = f.root().join("outside.txt");
    fs::write(&target, b"outside").expect("target");
    std::os::unix::fs::symlink(&target, folder.join("link")).expect("link");
    let name = OsString::from_vec(b"non-utf8-\xff.txt".to_vec());
    fs::write(folder.join(&name), b"non-utf8").expect("fixture");
    let change = flatten_folder(&folder).expect("flatten");
    assert!(
        fs::symlink_metadata(f.root().join("link"))
            .expect("link")
            .file_type()
            .is_symlink()
    );
    assert_eq!(fs::read(&target).expect("target unchanged"), b"outside");
    assert_eq!(
        fs::read(f.root().join(&name)).expect("name preserved"),
        b"non-utf8"
    );
    let ledger = RecoveryLedger::new();
    let token = ledger.record_folder(change.receipt);
    ledger.undo(&token).expect("undo");
    assert_eq!(
        fs::read_link(folder.join("link")).expect("same link"),
        target
    );
    assert_eq!(
        fs::read(folder.join(&name)).expect("non-utf8 restored"),
        b"non-utf8"
    );
}
