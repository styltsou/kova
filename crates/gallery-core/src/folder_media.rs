//! Recursive media presence for the gallery's empty-folder filter. No image decoding or counts.

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;
use crate::scan::canonicalize_directory;
use crate::tree::{NOMEDIA, skipped_dir_name};

const MAX_DIRS: usize = 50_000;
const MAX_ENTRIES: usize = 1_000_000;
const MAX_TIME: Duration = Duration::from_secs(5);

/// Whether any supported photo or video exists anywhere below `path`, following the Flat view
/// skip rules. `Some(false)` means the entire eligible tree was read without finding media.
/// Unreadable or over-budget trees return `None`, so the UI never hides an unproven empty folder.
/// The explicit root is read even if its own name or `.nomedia` would normally skip it.
pub fn folder_has_media(
    path: &Path,
    include_hidden: bool,
    cancel: &AtomicBool,
) -> CoreResult<Option<bool>> {
    has_media_with_limits(
        path,
        include_hidden,
        cancel,
        MAX_DIRS,
        MAX_ENTRIES,
        MAX_TIME,
    )
}

fn has_media_with_limits(
    path: &Path,
    include_hidden: bool,
    cancel: &AtomicBool,
    max_dirs: usize,
    max_entries: usize,
    max_time: Duration,
) -> CoreResult<Option<bool>> {
    let root = canonicalize_directory(path)?;
    let mut stack = vec![root.clone()];
    let mut dirs = 0;
    let mut entries_seen = 0;
    let mut complete = true;
    let started = Instant::now();
    while let Some(dir) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err(CoreError::Cancelled);
        }
        if dirs >= max_dirs || started.elapsed() >= max_time {
            return Ok(None);
        }
        dirs += 1;
        // Check before looking for media: directory iteration order must not defeat `.nomedia`.
        if dir != root {
            match fs::symlink_metadata(dir.join(NOMEDIA)) {
                Ok(metadata) if metadata.is_file() => continue,
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => {
                    complete = false;
                    continue;
                }
            }
        }
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) => {
                complete = false;
                continue;
            }
        };
        for entry in entries {
            if cancel.load(Ordering::Relaxed) {
                return Err(CoreError::Cancelled);
            }
            if entries_seen >= max_entries || started.elapsed() >= max_time {
                return Ok(None);
            }
            entries_seen += 1;
            let Ok(entry) = entry else {
                complete = false;
                continue;
            };
            let Ok(kind) = entry.file_type() else {
                complete = false;
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                complete = false;
                continue;
            };
            if !include_hidden && name.starts_with('.') {
                continue;
            }
            if kind.is_dir() {
                if !skipped_dir_name(name, include_hidden) {
                    if dirs + stack.len() >= max_dirs {
                        // Continue checking known directories: finding any media still proves
                        // non-emptiness, even if another branch cannot fit in the budget.
                        complete = false;
                    } else {
                        stack.push(entry.path());
                    }
                }
            } else if kind.is_file()
                && Path::new(name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .and_then(MediaKind::from_extension)
                    .is_some()
            {
                return Ok(Some(true));
            }
        }
    }
    Ok(complete.then_some(false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::VIDEO_ENABLED;

    fn check(path: &Path, hidden: bool) -> Option<bool> {
        folder_has_media(path, hidden, &AtomicBool::new(false)).expect("presence")
    }

    #[test]
    fn empty_descendants_and_non_media_files_do_not_make_a_folder_nonempty() {
        let temp = tempfile::tempdir().expect("tempdir");
        fs::create_dir_all(temp.path().join("a/b/c/last")).expect("tree");
        fs::write(temp.path().join("a/b/c/notes.txt"), b"notes").expect("notes");
        assert_eq!(check(temp.path(), false), Some(false));
        for (name, is_media) in [
            ("photo.jpg", true),
            ("clip.mp4", VIDEO_ENABLED),
            ("photo.png", true),
            ("clip.webm", VIDEO_ENABLED),
        ] {
            let media = temp.path().join("a/b/c/last").join(name);
            fs::write(&media, b"fixture").expect("media");
            assert_eq!(check(temp.path(), false), Some(is_media), "{name}");
            fs::remove_file(media).expect("remove fixture");
        }
    }

    #[test]
    fn presence_is_not_limited_to_the_256_folder_preview_search() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut last = temp.path().to_path_buf();
        for _ in 0..300 {
            last.push("d");
            fs::create_dir(&last).expect("nested directory");
        }
        assert_eq!(check(temp.path(), false), Some(false));
        fs::write(last.join("deep.jpg"), b"fixture").expect("photo");
        assert_eq!(check(temp.path(), false), Some(true));
    }

    #[test]
    fn skip_rules_match_browsing_and_hidden_entries_follow_the_toggle() {
        let temp = tempfile::tempdir().expect("tempdir");
        for dir in [".hidden", "node_modules", "__pycache__", "excluded"] {
            fs::create_dir(temp.path().join(dir)).expect("directory");
            fs::write(temp.path().join(dir).join("photo.jpg"), b"fixture").expect("photo");
        }
        fs::write(temp.path().join("excluded/.nomedia"), b"").expect("nomedia");
        assert_eq!(check(temp.path(), false), Some(false));
        assert_eq!(check(temp.path(), true), Some(true));
        fs::remove_dir_all(temp.path().join(".hidden")).expect("remove hidden fixture");
        assert_eq!(check(temp.path(), true), Some(false));
        fs::write(temp.path().join(".photo.jpg"), b"fixture").expect("hidden photo");
        assert_eq!(check(temp.path(), false), Some(false));
        assert_eq!(check(temp.path(), true), Some(true));
    }

    #[test]
    fn budgets_never_claim_that_an_incomplete_tree_is_empty() {
        let temp = tempfile::tempdir().expect("tempdir");
        fs::create_dir_all(temp.path().join("a/b/c")).expect("tree");
        fs::write(temp.path().join("a/b/c/photo.jpg"), b"fixture").expect("photo");
        let cancel = AtomicBool::new(false);
        assert_eq!(
            has_media_with_limits(temp.path(), false, &cancel, 2, MAX_ENTRIES, MAX_TIME)
                .expect("limited"),
            None
        );
        assert_eq!(
            has_media_with_limits(temp.path(), false, &cancel, MAX_DIRS, 0, MAX_TIME)
                .expect("limited"),
            None
        );
        assert_eq!(
            has_media_with_limits(
                temp.path(),
                false,
                &cancel,
                MAX_DIRS,
                MAX_ENTRIES,
                Duration::ZERO
            )
            .expect("limited"),
            None
        );
        cancel.store(true, Ordering::Relaxed);
        assert!(matches!(
            folder_has_media(temp.path(), false, &cancel),
            Err(CoreError::Cancelled)
        ));
        assert!(
            folder_has_media(&temp.path().join("missing"), false, &AtomicBool::new(false)).is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_never_contribute_media_or_create_loops() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().expect("tempdir");
        let outside = tempfile::tempdir().expect("outside");
        let photo = outside.path().join("photo.jpg");
        fs::write(&photo, b"fixture").expect("photo");
        symlink(temp.path(), temp.path().join("loop")).expect("loop");
        symlink(outside.path(), temp.path().join("outside")).expect("directory link");
        symlink(&photo, temp.path().join("photo.jpg")).expect("file link");
        assert_eq!(check(temp.path(), false), Some(false));
    }
}
