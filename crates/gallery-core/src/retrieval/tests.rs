//! Fixture tests for T3: reconciliation, identity reuse and read safety. Every test works in a
//! fresh temporary folder; the files are small byte strings because only their content identity
//! matters here, not their pixels.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, SystemTime};

use super::catalog::state;
use super::*;

struct Fixture {
    dir: tempfile::TempDir,
    root: PathBuf,
    catalog: Catalog,
    folders: SearchFolders,
    profile: i64,
}

const DIMS: usize = 4;

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Pictures");
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let mut folders = SearchFolders::load(&dir.path().join("search-folders")).unwrap();
    folders.add(&root).unwrap();
    let catalog = Catalog::open(&dir.path().join("search.sqlite3")).unwrap();
    let profile = catalog.profile("test-model@1/v1", DIMS).unwrap();
    Fixture {
        dir,
        root,
        catalog,
        folders,
        profile,
    }
}

fn never() -> AtomicBool {
    AtomicBool::new(false)
}

impl Fixture {
    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    fn write(&self, rel: &str, bytes: &[u8]) -> PathBuf {
        let path = self.path(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        path
    }

    fn check_with(&mut self, limits: Limits) -> Vec<FolderCheck> {
        check_folders(&mut self.catalog, &self.folders, limits, &never()).unwrap()
    }

    /// Check the single searchable folder and return its report.
    fn check(&mut self) -> ReconcileReport {
        let mut checks = self.check_with(Limits::default());
        assert_eq!(checks.len(), 1);
        checks.remove(0).result.unwrap()
    }

    fn identify(&mut self) -> IdentifyReport {
        let roots = self.folders.active_roots();
        identify_pending(
            &mut self.catalog,
            &roots,
            Some(self.profile),
            &never(),
            &mut |_| Ok(()),
        )
        .unwrap()
    }

    /// Check, identify, and give every content a vector, as a finished index would.
    fn index(&mut self) {
        self.check();
        self.identify();
        for work in self
            .catalog
            .needing_embedding(self.profile, 0, 1_000)
            .unwrap()
        {
            let v = [0.5, 0.5, 0.5, work.content_id as f32];
            assert!(
                self.catalog
                    .put_embedding(work.content_id, self.profile, &v)
                    .unwrap()
            );
        }
    }

    fn row(&self, rel: &str) -> Option<(i64, i64, Option<i64>)> {
        self.catalog.file(&self.path(rel)).unwrap()
    }

    fn counts(&self) -> Counts {
        self.catalog.counts().unwrap()
    }
}

fn set_mtime(path: &Path, time: SystemTime) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(time)
        .unwrap();
}

#[test]
fn a_first_check_follows_the_gallery_skip_rules() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    f.write("b.PNG", b"b");
    f.write("sub/c.webp", b"c");
    f.write("clip.mp4", b"video");
    f.write("notes.txt", b"text");
    f.write(".hidden.jpg", b"h");
    f.write(".cache/x.jpg", b"x");
    f.write("node_modules/y.jpg", b"y");
    f.write("__pycache__/z.jpg", b"z");
    f.write("quiet/.nomedia", b"");
    f.write("quiet/d.jpg", b"d");
    f.write("quiet/deeper/e.jpg", b"e");
    f.write(".nomedia", b""); // the chosen folder itself is always searched
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(f.path("a.jpg"), f.path("link.jpg")).unwrap();
        std::os::unix::fs::symlink(f.path("sub"), f.path("linked-folder")).unwrap();
    }

    let report = f.check();
    assert_eq!(report.added, 3, "{report:?}");
    assert!(report.complete);
    for rel in ["a.jpg", "b.PNG", "sub/c.webp"] {
        assert_eq!(f.row(rel).unwrap().1, state::PENDING, "{rel}");
    }
    assert!(f.row("quiet/d.jpg").is_none());
    assert!(f.row("link.jpg").is_none());
    assert!(f.catalog.last_complete_check(&f.root).unwrap().is_some());
}

#[test]
fn an_unchanged_folder_rechecks_without_rehashing() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    f.write("b.jpg", b"b");
    f.index();
    let before = f.counts();
    assert_eq!(before.identified, 2);
    assert_eq!(before.embeddings, 2);

    let report = f.check();
    assert_eq!(report.unchanged, 2);
    assert_eq!(
        (report.added, report.changed, report.moved, report.removed),
        (0, 0, 0, 0)
    );
    assert_eq!(f.identify(), IdentifyReport::default(), "nothing to hash");
    assert_eq!(f.counts(), before);
}

#[test]
fn an_edit_made_while_kova_was_closed_is_rehashed_and_the_old_vector_dropped() {
    let mut f = fixture();
    let a = f.write("a.jpg", b"original");
    f.index();
    let (id, _, old_content) = f.row("a.jpg").unwrap();

    fs::write(&a, b"edited, and longer").unwrap();
    let report = f.check();
    assert_eq!(report.changed, 1);
    let (same_id, st, content) = f.row("a.jpg").unwrap();
    assert_eq!((same_id, st, content), (id, state::PENDING, None));

    assert_eq!(f.identify().identified, 1);
    let (_, st, new_content) = f.row("a.jpg").unwrap();
    assert_eq!(st, state::IDENTIFIED);
    assert_ne!(new_content, old_content);
    // The old content's vector went with it; the new content waits for one.
    let counts = f.counts();
    assert_eq!((counts.contents, counts.embeddings), (1, 0));
    assert_eq!(
        f.catalog.needing_embedding(f.profile, 0, 10).unwrap().len(),
        1
    );
}

#[test]
fn a_same_size_same_time_replacement_is_still_noticed() {
    let mut f = fixture();
    let a = f.write("a.jpg", b"one");
    f.index();
    let old = f.row("a.jpg").unwrap().2;
    let mtime = fs::metadata(&a).unwrap().modified().unwrap();

    // Written beside the photo and renamed over it: a new inode, same size, same time.
    let temp = f.path("a.jpg.part");
    fs::write(&temp, b"two").unwrap();
    set_mtime(&temp, mtime);
    fs::rename(&temp, &a).unwrap();

    assert_eq!(f.check().changed, 1);
    f.identify();
    assert_ne!(f.row("a.jpg").unwrap().2, old);
}

#[test]
fn a_rename_keeps_the_row_its_content_and_its_vector() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    f.index();
    let (id, _, content) = f.row("a.jpg").unwrap();

    fs::create_dir(f.path("Holiday")).unwrap();
    fs::rename(f.path("a.jpg"), f.path("Holiday/beach.jpg")).unwrap();
    let report = f.check();
    assert_eq!((report.moved, report.added, report.removed), (1, 0, 0));
    assert_eq!(
        f.row("Holiday/beach.jpg").unwrap(),
        (id, state::IDENTIFIED, content)
    );
    assert!(f.row("a.jpg").is_none());
    assert_eq!(f.identify(), IdentifyReport::default());
    assert!(
        f.catalog
            .embedding(content.unwrap(), f.profile)
            .unwrap()
            .is_some()
    );
}

#[test]
fn a_renamed_folder_moves_every_photo_in_it() {
    let mut f = fixture();
    for i in 0..20 {
        f.write(&format!("2024/img{i}.jpg"), format!("photo {i}").as_bytes());
    }
    f.index();
    fs::rename(f.path("2024"), f.path("2024 Summer")).unwrap();
    let report = f.check();
    assert_eq!((report.moved, report.added, report.removed), (20, 0, 0));
    assert_eq!(f.counts().embeddings, 20);
    assert!(f.row("2024 Summer/img7.jpg").is_some());
}

#[test]
fn a_photo_moved_between_searchable_folders_keeps_its_vector_whichever_is_checked_first() {
    for destination_first in [false, true] {
        let mut f = fixture();
        let other = f.dir.path().join("Camera");
        fs::create_dir(&other).unwrap();
        let other = other.canonicalize().unwrap();
        if destination_first {
            // The list order decides the walk order.
            f.folders.remove(&f.root.clone()).unwrap();
            f.folders.add(&other).unwrap();
            f.folders.add(&f.root.clone()).unwrap();
        } else {
            f.folders.add(&other).unwrap();
        }
        f.write("a.jpg", b"travelling photo");
        let checks = f.check_with(Limits::default());
        assert_eq!(checks.len(), 2);
        f.identify();
        let (id, _, content) = f.row("a.jpg").unwrap();
        f.catalog
            .put_embedding(content.unwrap(), f.profile, &[1.0, 0.0, 0.0, 0.0])
            .unwrap();

        fs::rename(f.path("a.jpg"), other.join("a.jpg")).unwrap();
        let checks = f.check_with(Limits::default());
        let moved: u64 = checks
            .iter()
            .map(|c| c.result.as_ref().unwrap().moved)
            .sum();
        let removed: u64 = checks
            .iter()
            .map(|c| c.result.as_ref().unwrap().removed)
            .sum();
        assert_eq!(
            (moved, removed),
            (1, 0),
            "destination first: {destination_first}"
        );
        assert_eq!(f.catalog.file(&other.join("a.jpg")).unwrap().unwrap().0, id);
        assert_eq!(f.counts().embeddings, 1);
    }
}

#[cfg(unix)]
#[test]
fn a_hard_link_is_a_second_file_not_a_move() {
    let mut f = fixture();
    f.write("a.jpg", b"linked");
    f.index();
    fs::hard_link(f.path("a.jpg"), f.path("b.jpg")).unwrap();
    let report = f.check();
    assert_eq!((report.added, report.moved, report.unchanged), (1, 0, 1));
    // The copy shares the content, so it needs no model work.
    assert_eq!(f.identify().reused, 1);
}

#[test]
fn model_work_for_content_that_went_away_is_dropped() {
    let mut f = fixture();
    let a = f.write("a.jpg", b"old");
    f.check();
    f.identify();
    let stale = f
        .catalog
        .needing_embedding(f.profile, 0, 10)
        .unwrap()
        .remove(0);
    // The photo is replaced before the model finishes; the old content is collected.
    fs::write(&a, b"new and different").unwrap();
    f.check();
    f.identify();
    let fresh = f
        .catalog
        .needing_embedding(f.profile, 0, 10)
        .unwrap()
        .remove(0);
    assert_ne!(
        fresh.content_id, stale.content_id,
        "content ids are never reused"
    );
    let stored = f
        .catalog
        .put_embedding(stale.content_id, f.profile, &[1.0, 0.0, 0.0, 0.0])
        .unwrap();
    assert!(!stored);
    assert_eq!(f.counts().embeddings, 0);
}

#[test]
fn a_deleted_photo_takes_its_content_and_vector_with_it() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    f.write("b.jpg", b"b");
    f.index();
    fs::remove_file(f.path("a.jpg")).unwrap();
    assert_eq!(f.check().removed, 1);
    let counts = f.counts();
    assert_eq!(
        (counts.files, counts.contents, counts.embeddings),
        (1, 1, 1)
    );
}

#[test]
fn copies_share_content_and_reuse_one_vector() {
    let mut f = fixture();
    f.write("a.jpg", b"same bytes");
    f.write("copy/a.jpg", b"same bytes");
    f.check();
    let report = f.identify();
    assert_eq!(report.identified + report.reused, 2);
    let work = f.catalog.needing_embedding(f.profile, 0, 10).unwrap();
    assert_eq!(work.len(), 1, "one model run for two files");
    f.catalog
        .put_embedding(work[0].content_id, f.profile, &[0.0, 1.0, 0.0, 0.0])
        .unwrap();

    f.write("another copy.jpg", b"same bytes");
    f.check();
    assert_eq!(f.identify().reused, 1);
    assert!(
        f.catalog
            .needing_embedding(f.profile, 0, 10)
            .unwrap()
            .is_empty()
    );

    // Deleting one copy keeps the shared vector.
    fs::remove_file(f.path("a.jpg")).unwrap();
    f.check();
    assert_eq!(f.counts().embeddings, 1);
}

#[cfg(unix)]
#[test]
fn an_unreadable_folder_keeps_its_rows() {
    use std::os::unix::fs::PermissionsExt;
    let mut f = fixture();
    f.write("private/a.jpg", b"a");
    f.write("b.jpg", b"b");
    f.index();
    let private = f.path("private");
    fs::set_permissions(&private, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::read_dir(&private).is_ok() {
        // Running as root: permissions are not enforced, nothing to test.
        fs::set_permissions(&private, fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }
    let report = f.check();
    fs::set_permissions(&private, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(report.removed, 0);
    assert!(!report.complete);
    assert!(f.row("private/a.jpg").is_some());
    assert_eq!(f.counts().embeddings, 2);
}

#[test]
fn a_walk_stopped_by_a_limit_removes_nothing() {
    let mut f = fixture();
    for name in ["a.jpg", "b.jpg", "c.jpg"] {
        f.write(name, name.as_bytes());
    }
    f.index();
    fs::remove_file(f.path("a.jpg")).unwrap();
    let mut checks = f.check_with(Limits {
        max_images: 1,
        ..Limits::default()
    });
    let report = checks.remove(0).result.unwrap();
    assert!(!report.complete);
    assert_eq!(report.removed, 0);
    assert_eq!(f.counts().files, 3);
}

#[test]
fn an_unavailable_folder_keeps_everything() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    f.index();
    // As if the drive were unplugged: the folder is gone, not empty.
    let parked = f.dir.path().join("parked");
    fs::rename(&f.root, &parked).unwrap();
    let mut checks = f.check_with(Limits::default());
    assert!(checks.remove(0).result.is_err());
    assert_eq!(f.counts().files, 1);
    fs::rename(&parked, &f.root).unwrap();
    assert_eq!(f.check().unchanged, 1);
}

#[test]
fn a_paused_folder_is_neither_walked_nor_hashed_but_keeps_its_work() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    f.index();
    f.write("b.jpg", b"b");
    f.check();
    f.folders.set_paused(&f.root.clone(), true).unwrap();
    fs::remove_file(f.path("a.jpg")).unwrap();
    assert!(f.check_with(Limits::default()).is_empty());
    assert_eq!(
        f.identify().skipped,
        1,
        "no active folder covers it: not hashed"
    );
    let counts = f.counts();
    assert_eq!((counts.files, counts.pending, counts.embeddings), (2, 1, 1));
}

#[test]
fn removing_a_folder_keeps_what_another_folder_covers() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    f.write("Trips/b.jpg", b"b");
    let trips = f.path("Trips").canonicalize().unwrap();
    assert!(matches!(
        f.folders.add(&trips).unwrap(),
        AddOutcome::AddedCovered { .. }
    ));
    f.index();
    assert_eq!(f.counts().files, 2, "overlapping folders are walked once");

    let root = f.root.clone();
    f.folders.remove(&root).unwrap();
    let removed = f
        .catalog
        .remove_root(&root, &f.folders.all_paths())
        .unwrap();
    assert_eq!(removed, 1);
    assert!(f.row("a.jpg").is_none());
    assert!(f.row("Trips/b.jpg").is_some());
    let counts = f.counts();
    assert_eq!((counts.contents, counts.embeddings), (1, 1));
    assert_eq!(f.check().unchanged, 1);
}

#[test]
fn rows_of_a_folder_no_longer_listed_are_forgotten_on_the_next_check() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    f.index();
    // Consent was withdrawn while the catalog was not told (a crash, an older build).
    let prefs = f.dir.path().join("search-folders");
    fs::remove_file(&prefs).unwrap();
    f.folders = SearchFolders::load(&prefs).unwrap();
    assert!(f.check_with(Limits::default()).is_empty());
    assert_eq!(f.counts(), Counts::default());
}

#[cfg(unix)]
#[test]
fn a_photo_swapped_for_a_symlink_after_the_scan_is_not_read() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    let secret = f.dir.path().join("secret.jpg");
    fs::write(&secret, b"outside the searchable folder").unwrap();
    f.check();
    fs::remove_file(f.path("a.jpg")).unwrap();
    std::os::unix::fs::symlink(&secret, f.path("a.jpg")).unwrap();
    let report = f.identify();
    assert_eq!(report.failed, 1, "{report:?}");
    assert_eq!(f.counts().contents, 0);
}

#[cfg(unix)]
#[test]
fn a_folder_swapped_for_a_symlink_after_the_scan_is_not_read_through() {
    let mut f = fixture();
    f.write("sub/a.jpg", b"a");
    f.check();
    // Same file (same inode), but now reached through a link: the path check must refuse it.
    fs::rename(f.path("sub"), f.path("real")).unwrap();
    std::os::unix::fs::symlink(f.path("real"), f.path("sub")).unwrap();
    let report = f.identify();
    assert_eq!(report.failed, 1, "{report:?}");
    assert_eq!(f.counts().contents, 0);
}

#[test]
fn a_file_changed_after_the_scan_is_requeued_not_identified() {
    let mut f = fixture();
    let a = f.write("a.jpg", b"first");
    f.check();
    fs::write(&a, b"rewritten, longer").unwrap();
    let report = f.identify();
    assert_eq!(report.changed, 1, "{report:?}");
    assert_eq!(f.row("a.jpg").unwrap().1, state::PENDING);
    // The next round hashes the new version.
    assert_eq!(f.identify().identified, 1);
    assert_eq!(f.counts().pending, 0);
}

#[test]
fn a_hash_taken_from_a_file_that_changed_meanwhile_is_discarded() {
    let mut f = fixture();
    let a = f.write("a.jpg", b"first");
    f.check();
    let item = f.catalog.pending(0, 10).unwrap().remove(0);
    let HashOutcome::Hashed { hash, .. } = hash_file(&f.root, &item, &never()).unwrap() else {
        panic!("unchanged file should hash");
    };
    // The write finished while the hash was being committed.
    fs::write(&a, b"second, longer").unwrap();
    let now = Observation::of(&fs::metadata(&a).unwrap());
    assert_eq!(
        f.catalog
            .identify(&item, &hash, &now, Some(f.profile))
            .unwrap(),
        Identified::Changed
    );
    assert_eq!(f.counts().contents, 0);
    assert_eq!(f.catalog.pending(0, 10).unwrap()[0].observation, now);
}

#[test]
fn work_taken_before_a_newer_check_is_superseded() {
    let mut f = fixture();
    let a = f.write("a.jpg", b"first");
    f.check();
    let stale = f.catalog.pending(0, 10).unwrap().remove(0);
    let HashOutcome::Hashed { hash, observation } = hash_file(&f.root, &stale, &never()).unwrap()
    else {
        panic!("unchanged file should hash");
    };
    let later = SystemTime::now() + Duration::from_secs(5);
    set_mtime(&a, later);
    f.check();
    assert_eq!(
        f.catalog
            .identify(&stale, &hash, &observation, Some(f.profile))
            .unwrap(),
        Identified::Superseded
    );
    assert_eq!(f.counts().contents, 0);
}

#[test]
fn files_outside_the_searchable_folder_are_refused() {
    let f = fixture();
    let outside = f.dir.path().join("outside.jpg");
    fs::write(&outside, b"x").unwrap();
    let item = WorkItem {
        file_id: 1,
        path: outside.canonicalize().unwrap(),
        observation: Observation::of(&fs::metadata(&outside).unwrap()),
    };
    assert!(hash_file(&f.root, &item, &never()).is_err());
}

#[test]
fn hashes_are_blake3_of_the_whole_file() {
    let f = fixture();
    let bytes: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
    let a = f.write("big.jpg", &bytes);
    let item = WorkItem {
        file_id: 1,
        path: a.clone(),
        observation: Observation::of(&fs::metadata(&a).unwrap()),
    };
    let HashOutcome::Hashed { hash, .. } = hash_file(&f.root, &item, &never()).unwrap() else {
        panic!("should hash");
    };
    assert_eq!(hash, *blake3::hash(&bytes).as_bytes());
}

#[test]
fn cancelling_stops_a_check_and_leaves_the_catalog_as_it_was() {
    let mut f = fixture();
    f.write("a.jpg", b"a");
    let cancel = AtomicBool::new(true);
    assert!(matches!(
        check_folders(&mut f.catalog, &f.folders, Limits::default(), &cancel),
        Err(crate::error::CoreError::Cancelled)
    ));
    assert_eq!(f.counts(), Counts::default());
}

#[cfg(unix)]
#[test]
fn names_that_are_not_utf8_are_searchable() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    let mut f = fixture();
    let odd = f.root.join(OsStr::from_bytes(b"f\xf6to.jpg"));
    if fs::write(&odd, b"latin-1 name").is_err() {
        return; // filesystem refuses non-UTF-8 names
    }
    f.index();
    let row = f.catalog.file(&odd).unwrap().unwrap();
    assert_eq!(row.1, state::IDENTIFIED);
}

#[test]
fn vectors_are_stored_as_half_floats() {
    let f = fixture();
    let profile = f.catalog.profile("wide", 768).unwrap();
    let v: Vec<f32> = (0..768).map(|i| (i as f32 / 768.0) - 0.5).collect();
    f.catalog
        .conn
        .execute(
            "INSERT INTO content (id, hash, size) VALUES (7, x'07', 1)",
            [],
        )
        .unwrap();
    assert!(f.catalog.put_embedding(7, profile, &v).unwrap());
    let bytes: i64 = f
        .catalog
        .conn
        .query_row("SELECT length(vector) FROM embedding", [], |r| r.get(0))
        .unwrap();
    assert_eq!(bytes, 768 * 2);
    let back = f.catalog.embedding(7, profile).unwrap().unwrap();
    assert!(v.iter().zip(&back).all(|(a, b)| (a - b).abs() < 1e-3));
}

/// Timing at a realistic size, for the T3 notes. Run with
/// `cargo test --release -p gallery-core retrieval::tests::scale -- --ignored --nocapture`.
#[test]
#[ignore]
fn scale() {
    use std::time::Instant;
    let n: usize = std::env::var("KOVA_T3_FILES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(20_000);
    let mut f = fixture();
    for i in 0..n {
        f.write(
            &format!("d{:03}/img{i}.jpg", i % 200),
            format!("photo {i}").as_bytes(),
        );
    }
    let time = |label: &str, start: Instant| {
        println!(
            "{label:<28} {:>8.1} ms",
            start.elapsed().as_secs_f64() * 1e3
        );
    };
    let t = Instant::now();
    let r = f.check();
    time("first check", t);
    assert_eq!(r.added as usize, n);
    let t = Instant::now();
    let r = f.identify();
    time("identify (hash + link)", t);
    assert_eq!(r.identified as usize, n);
    let t = Instant::now();
    let r = f.check();
    time("unchanged recheck", t);
    assert_eq!(r.unchanged as usize, n);
    let t = Instant::now();
    let r = f.check();
    time("unchanged recheck (warm)", t);
    assert_eq!(r.unchanged as usize, n);
    for i in 0..100 {
        fs::rename(
            f.path(&format!("d{i:03}")),
            f.path(&format!("renamed{i:03}")),
        )
        .unwrap();
    }
    let t = Instant::now();
    let r = f.check();
    time("recheck, half renamed", t);
    assert_eq!(r.moved as usize, n / 2);
    let db = fs::metadata(f.dir.path().join("search.sqlite3"))
        .unwrap()
        .len();
    println!(
        "catalog file                 {:>8.1} MB (without WAL)",
        db as f64 / 1e6
    );
}
