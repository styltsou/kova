//! Killing the process in the middle of a replace-save.
//!
//! The Trash move and the final rename are two separate filesystem operations, so there is a
//! window between them that cannot be made atomic. This test pins down what is left behind if
//! the process dies *exactly* there, and proves that nothing is lost: the original is in the
//! Trash and restorable, and the finished edit sits in a hidden temp file next to it.
//!
//! The test re-runs itself as a child process (selected by an environment variable) that aborts
//! at that point, then inspects the aftermath from the parent.

mod common;

use image::GenericImageView;

use std::fs;
use std::path::PathBuf;
use std::process::Command;

use common::*;
use gallery_core::{EditState, Faults, SaveMode, SaveRequest, Stage, save_edit, save_with_faults};

const CHILD_ENV: &str = "FOLIO_CRASH_TEST_SOURCE";
const TEST_NAME: &str = "killed_mid_replace_leaves_the_original_in_the_trash_and_the_edit_on_disk";

/// Dies the way a crash or `kill -9` would: no unwinding, no destructors, no cleanup.
struct DieAt(Stage);

impl Faults for DieAt {
    fn at(&self, stage: Stage) -> std::io::Result<()> {
        if stage == self.0 {
            std::process::abort();
        }
        Ok(())
    }
}

#[test]
fn killed_mid_replace_leaves_the_original_in_the_trash_and_the_edit_on_disk() {
    // Child: do the save and die between "original trashed" and "edit in place".
    if let Ok(source) = std::env::var(CHILD_ENV) {
        let source = PathBuf::from(source);
        let request = SaveRequest {
            source: &source,
            edit: EditState::rotation_only(true),
            mode: SaveMode::Replace,
            expected_modified_ms: None,
        };
        let _ = save_with_faults(&request, &DieAt(Stage::OriginalTrashed));
        unreachable!("the process should have aborted");
    }

    // Parent.
    let fixture = Fixture::new();
    let source = fixture.path("precious.png");
    write_png(&source, &quadrants(40, 20));
    let original_bytes = fs::read(&source).expect("original");

    let status = Command::new(std::env::current_exe().expect("test exe"))
        .args(["--exact", TEST_NAME, "--test-threads=1", "--nocapture"])
        .env(CHILD_ENV, &source)
        .status()
        .expect("spawn child");
    assert!(
        !status.success(),
        "the child must have been killed, not exited cleanly"
    );

    // 1. The original is not at its path, but it is in the Trash and byte-for-byte restorable.
    assert!(
        !source.exists(),
        "the crash happened after the original was trashed"
    );
    let item = trash::os_limited::list()
        .expect("list trash")
        .into_iter()
        .find(|item| item.original_path() == source)
        .expect("the original is in the Trash");

    // 2. The finished edit survived as a hidden, fully valid temp file beside it.
    let temps = fixture.temp_files();
    assert_eq!(temps.len(), 1, "exactly one leftover temp file: {temps:?}");
    assert!(temps[0].starts_with('.'), "hidden, so folder scans skip it");
    let leftover = fixture.root().join(&temps[0]);
    assert_eq!(
        decode(&leftover).dimensions(),
        (20, 40),
        "the rotated edit is intact"
    );

    // 3. Restoring from the Trash puts the original back exactly.
    trash::os_limited::restore_all([item]).expect("restore");
    assert_eq!(fs::read(&source).expect("restored"), original_bytes);

    // 4. After the restore the folder is sane: original in place, one inert hidden file.
    assert!(source.exists());
}

#[test]
fn a_crash_before_the_original_is_touched_loses_nothing() {
    if let Ok(source) = std::env::var("FOLIO_CRASH_EARLY_SOURCE") {
        let source = PathBuf::from(source);
        let request = SaveRequest {
            source: &source,
            edit: EditState::rotation_only(true),
            mode: SaveMode::Replace,
            expected_modified_ms: None,
        };
        let _ = save_with_faults(&request, &DieAt(Stage::Validated));
        unreachable!("the process should have aborted");
    }

    let fixture = Fixture::new();
    let source = fixture.path("early.png");
    write_png(&source, &quadrants(40, 20));
    let original_bytes = fs::read(&source).expect("original");

    let status = Command::new(std::env::current_exe().expect("test exe"))
        .args([
            "--exact",
            "a_crash_before_the_original_is_touched_loses_nothing",
            "--test-threads=1",
            "--nocapture",
        ])
        .env("FOLIO_CRASH_EARLY_SOURCE", &source)
        .status()
        .expect("spawn child");
    assert!(!status.success());

    assert_eq!(
        fs::read(&source).expect("original untouched"),
        original_bytes
    );
    assert!(trashed_from(&fixture.root()).is_empty(), "never trashed");
    // Only a hidden temp file is left over; the visible folder content is unchanged.
    let visible: Vec<_> = fixture
        .names()
        .into_iter()
        .filter(|n| !n.starts_with('.'))
        .collect();
    assert_eq!(visible, vec!["early.png"]);

    // And a later save still works despite the stale temp file.
    save_edit(&SaveRequest {
        source: &source,
        edit: EditState::rotation_only(true),
        mode: SaveMode::Copy,
        expected_modified_ms: None,
    })
    .expect("later save succeeds");
}
