//! What to show when Kova is launched with a file or folder ("Open with", `kova photo.jpg`).
//!
//! Arguments come from the command line, a file manager, or a second launch forwarded to the
//! running instance, so they are untrusted: each is resolved and validated here before anything
//! is shown. Paths and `file://` URIs (as `%U` would pass them) are both accepted.

use std::path::{Path, PathBuf};

use percent_encoding::percent_decode_str;

use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchTarget {
    /// The folder to open.
    pub folder: PathBuf,
    /// The photo to show in the viewer, when a photo (not a folder) was opened.
    pub file: Option<PathBuf>,
}

fn path_from_argument(argument: &str, cwd: Option<&Path>) -> CoreResult<PathBuf> {
    let raw = if let Some(rest) = argument.strip_prefix("file://") {
        // `file:///home/a%20b.jpg` or `file://localhost/home/...`; other hosts are not local.
        let rest = rest.strip_prefix("localhost").unwrap_or(rest);
        if !rest.starts_with('/') {
            return Err(CoreError::InvalidPath("not a local file URI".into()));
        }
        let decoded = percent_decode_str(rest)
            .decode_utf8()
            .map_err(|_| CoreError::InvalidPath("file URI is not UTF-8".into()))?;
        PathBuf::from(decoded.into_owned())
    } else if argument.contains("://") {
        return Err(CoreError::InvalidPath(
            "only local files can be opened".into(),
        ));
    } else {
        PathBuf::from(argument)
    };

    if raw.is_absolute() {
        return Ok(raw);
    }
    let base = match cwd {
        Some(cwd) => cwd.to_path_buf(),
        None => std::env::current_dir()?,
    };
    Ok(base.join(raw))
}

/// Resolve one argument to a folder (and photo). Relative paths are relative to `cwd` (the
/// launching process's working directory), or to this process's when `None`.
pub fn resolve_launch_target(argument: &str, cwd: Option<&Path>) -> CoreResult<LaunchTarget> {
    let path = path_from_argument(argument, cwd)?;
    let canonical = path.canonicalize()?;

    if canonical.is_dir() {
        return Ok(LaunchTarget {
            folder: canonical,
            file: None,
        });
    }
    if !canonical.is_file() {
        return Err(CoreError::InvalidPath("not a file or folder".into()));
    }
    canonical
        .extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("not a supported image".into()))?;
    let folder = canonical
        .parent()
        .ok_or_else(|| CoreError::InvalidPath("file has no folder".into()))?
        .to_path_buf();

    Ok(LaunchTarget {
        folder,
        file: Some(canonical),
    })
}

/// The first argument that resolves, skipping the program name and anything that looks like a
/// flag. `argv` is the full argument list, including the program name.
pub fn launch_target_from_args<I, S>(argv: I, cwd: Option<&Path>) -> Option<LaunchTarget>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    argv.into_iter()
        .skip(1)
        .filter(|argument| !argument.as_ref().starts_with('-'))
        .find_map(|argument| resolve_launch_target(argument.as_ref(), cwd).ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ErrorCode;
    use crate::model::VIDEO_ENABLED;
    use std::fs;

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path().canonicalize().expect("canonical");
        fs::create_dir(root.join("Trips 2024")).expect("dir");
        fs::write(root.join("Trips 2024").join("beach day.jpg"), b"jpg").expect("photo");
        fs::write(root.join("notes.txt"), b"text").expect("text");
        (temp, root)
    }

    #[test]
    fn a_photo_opens_its_folder_and_shows_the_photo() {
        let (_temp, root) = fixture();
        let photo = root.join("Trips 2024").join("beach day.jpg");

        let target = resolve_launch_target(photo.to_str().expect("utf8"), None).expect("target");

        assert_eq!(target.folder, root.join("Trips 2024"));
        assert_eq!(target.file, Some(photo));
    }

    #[test]
    fn a_video_opens_only_in_a_build_with_videos() {
        let (_temp, root) = fixture();
        let clip = root.join("clip.mp4");
        fs::write(&clip, b"mp4").expect("clip");

        let target = resolve_launch_target(clip.to_str().expect("utf8"), None);

        match target {
            Ok(target) if VIDEO_ENABLED => assert_eq!(target.file, Some(clip)),
            Err(error) if !VIDEO_ENABLED => assert_eq!(error.code(), ErrorCode::UnsupportedFormat),
            other => panic!("unexpected: {other:?}"),
        }
    }

    #[test]
    fn a_folder_opens_the_folder() {
        let (_temp, root) = fixture();
        let target = resolve_launch_target(root.to_str().expect("utf8"), None).expect("target");
        assert_eq!(
            target,
            LaunchTarget {
                folder: root,
                file: None
            }
        );
    }

    #[test]
    fn file_uris_are_decoded() {
        let (_temp, root) = fixture();
        let uri = format!("file://{}/Trips%202024/beach%20day.jpg", root.display());

        let target = resolve_launch_target(&uri, None).expect("target");

        assert_eq!(
            target.file,
            Some(root.join("Trips 2024").join("beach day.jpg"))
        );
        let localhost = format!("file://localhost{}/Trips%202024", root.display());
        assert_eq!(
            resolve_launch_target(&localhost, None).expect("dir").folder,
            root.join("Trips 2024")
        );
    }

    #[test]
    fn relative_paths_resolve_against_the_launching_directory() {
        let (_temp, root) = fixture();
        let target =
            resolve_launch_target("Trips 2024/beach day.jpg", Some(&root)).expect("relative");
        assert_eq!(target.folder, root.join("Trips 2024"));
    }

    #[test]
    fn non_ascii_names_open_from_paths_and_uris() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path().canonicalize().expect("canonical");
        let folder = root.join("Café 2024");
        fs::create_dir(&folder).expect("dir");
        let photo = folder.join("déjà vu 🎂.jpg");
        fs::write(&photo, b"jpg").expect("photo");

        let target = resolve_launch_target(photo.to_str().expect("utf8"), None).expect("photo");
        assert_eq!(target.folder, folder);
        assert_eq!(target.file, Some(photo));

        // A file URI keeps the slashes and encodes everything else.
        use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};

        const PATH_SET: percent_encoding::AsciiSet = NON_ALPHANUMERIC.remove(b'/');
        let encoded = utf8_percent_encode(folder.to_str().expect("utf8"), &PATH_SET);
        let target = resolve_launch_target(&format!("file://{encoded}"), None).expect("folder uri");
        assert_eq!(target.folder, folder);
        assert_eq!(target.file, None);
    }

    #[test]
    fn non_images_missing_paths_and_remote_uris_are_refused() {
        let (_temp, root) = fixture();
        let code = |argument: &str| {
            resolve_launch_target(argument, None)
                .expect_err("refused")
                .code()
        };

        assert_eq!(
            code(root.join("notes.txt").to_str().expect("utf8")),
            ErrorCode::UnsupportedFormat
        );
        assert_eq!(
            code(root.join("missing.jpg").to_str().expect("utf8")),
            ErrorCode::NotFound
        );
        assert_eq!(code("https://example.com/a.jpg"), ErrorCode::InvalidPath);
        assert_eq!(code("file://otherhost/a.jpg"), ErrorCode::InvalidPath);
    }

    #[test]
    fn picks_the_first_usable_argument_and_skips_the_program_and_flags() {
        let (_temp, root) = fixture();
        let photo = root.join("Trips 2024").join("beach day.jpg");
        let argv = [
            "/usr/bin/kova".to_string(),
            "--some-flag".to_string(),
            root.join("missing.jpg").display().to_string(),
            photo.display().to_string(),
        ];

        let target = launch_target_from_args(argv, None).expect("target");

        assert_eq!(target.file, Some(photo));
        assert_eq!(launch_target_from_args(["/usr/bin/kova"], None), None);
    }
}
