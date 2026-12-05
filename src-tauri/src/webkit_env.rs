//! WebKitGTK settings that only exist as environment variables. Linux only.
//!
//! They must be set before the runtime starts any thread or WebKit process, which inherit the
//! environment: `run()` calls [`configure`] first.

use std::ffi::{OsStr, OsString};
use std::io::{self, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

/// WebKitGTK suspends the GStreamer pipeline of a muted video that it thinks is outside the
/// viewport. A re-render right after `play()` (revealing a hover preview, for example) makes it
/// flip to "not visible" and back within milliseconds; the resume then loses the pending PLAYING
/// state and the video freezes while the element still reports that it plays. Seen on every
/// hover preview in WebKitGTK 2.52. Kova does not need this power saving: a preview exists only
/// while the pointer rests on its tile, and the viewer pauses itself when the window is hidden.
const ALLOW_INVISIBLE_VIDEOS: &str = "WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS";

/// WebKitGTK's switch for drawing video without GStreamer's GL elements. It also stops the leak
/// below, at the price of more processor time for large videos, so it is only the fallback.
const DISABLE_GL_SINK: &str = "WEBKIT_GST_DISABLE_GL_SINK";

/// How many threads WebKitGTK's renderer (Skia) uses to paint with the graphics chip; two by
/// default. With them, WebKitGTK 2.52 on Mesa can deadlock inside the graphics driver, and the
/// interface never responds again. Reproduced by stepping through large photos after browsing a
/// big folder. With none, painting stays off those threads and the deadlock did not occur.
const GPU_PAINTING_THREADS: &str = "WEBKIT_SKIA_GPU_PAINTING_THREADS";

/// Set unless the user or a launcher already chose a value.
const DEFAULTS: [(&str, &str); 2] = [(ALLOW_INVISIBLE_VIDEOS, "1"), (GPU_PAINTING_THREADS, "0")];

const LD_PRELOAD: &str = "LD_PRELOAD";

/// `native/udmabuf_off.c`, built by `build.rs`. GStreamer 1.28.0 to 1.28.2 leak a buffer pool and
/// its thread for every video decoded on the processor (each hover preview, each opened video).
/// Preloaded into the web process, it switches off the upload path that creates those pools.
const UDMABUF_SHIM: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/kova_udmabuf_off.so"));
const SHIM_NAME: &str = "kova-udmabuf-off.so";

/// The defaults still to be set.
fn wanted(is_set: impl Fn(&str) -> bool) -> impl Iterator<Item = (&'static str, &'static str)> {
    DEFAULTS.into_iter().filter(move |(key, _)| !is_set(key))
}

/// Sets the variables. Call before anything else in `run()`, while the process has one thread.
pub fn configure() {
    for (key, value) in wanted(|key| std::env::var_os(key).is_some()) {
        set(key, OsStr::new(value));
    }
    // Someone who turned the GL sink off has no leak to work around.
    if leaks_video_buffer_pools(video_frames::gstreamer_version())
        && std::env::var_os(DISABLE_GL_SINK).is_none()
    {
        let runtime_dir = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
        let existing = std::env::var_os(LD_PRELOAD);
        match preload_with_shim(runtime_dir.as_deref(), existing.as_deref()) {
            Ok(value) => set(LD_PRELOAD, &value),
            Err(error) => {
                eprintln!("video workaround: using {DISABLE_GL_SINK} instead ({error})");
                set(DISABLE_GL_SINK, OsStr::new("1"));
            }
        }
    }
}

fn set(key: &str, value: &OsStr) {
    // SAFETY: only `configure` calls this, first in `run()`, before Tauri, GTK or WebKit start
    // any thread.
    unsafe { std::env::set_var(key, value) };
}

/// The releases with the pool that holds itself alive; fixed in 1.28.3. 1.26 and older do not
/// have the upload path at all.
fn leaks_video_buffer_pools(version: (u32, u32, u32)) -> bool {
    matches!(version, (1, 28, 0..=2))
}

/// Writes the shim into the user's private runtime folder and returns the `LD_PRELOAD` value that
/// adds it to whatever is preloaded already.
fn preload_with_shim(runtime_dir: Option<&Path>, existing: Option<&OsStr>) -> io::Result<OsString> {
    let runtime_dir = runtime_dir
        .filter(|dir| dir.is_absolute())
        .ok_or_else(|| io::Error::other("no runtime folder"))?;
    let shim = runtime_dir.join(SHIM_NAME);
    // `LD_PRELOAD` separates its entries with spaces and colons and has no way to quote them.
    if shim
        .as_os_str()
        .as_bytes()
        .iter()
        .any(|byte| matches!(byte, b' ' | b':'))
    {
        return Err(io::Error::other(
            "the runtime folder cannot be preloaded from",
        ));
    }
    write_shim(&shim)?;
    Ok(preload_value(existing, &shim))
}

/// Puts the library at `target`. An identical file is kept; anything else is replaced by rename,
/// so a running instance never sees a half-written library.
fn write_shim(target: &Path) -> io::Result<()> {
    if std::fs::read(target).is_ok_and(|present| present == UDMABUF_SHIM) {
        return Ok(());
    }
    let temporary = target.with_extension(format!("tmp-{}", std::process::id()));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temporary)
        .and_then(|mut file| file.write_all(UDMABUF_SHIM))
        .and_then(|()| std::fs::rename(&temporary, target));
    if written.is_err() {
        // Our own temporary file in the runtime folder; nothing of the user's.
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

fn preload_value(existing: Option<&OsStr>, shim: &Path) -> OsString {
    let Some(existing) = existing.filter(|value| !value.is_empty()) else {
        return shim.as_os_str().to_owned();
    };
    let listed = existing
        .as_bytes()
        .split(|byte| matches!(byte, b' ' | b':'))
        .any(|entry| entry == shim.as_os_str().as_bytes());
    let mut value = existing.to_owned();
    if !listed {
        value.push(":");
        value.push(shim);
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sets_each_default_unless_already_set() {
        let all: Vec<_> = wanted(|_| false).collect();
        assert_eq!(
            all,
            [(ALLOW_INVISIBLE_VIDEOS, "1"), (GPU_PAINTING_THREADS, "0")]
        );
        let rest: Vec<_> = wanted(|key| key == GPU_PAINTING_THREADS).collect();
        assert_eq!(rest, [(ALLOW_INVISIBLE_VIDEOS, "1")]);
        assert_eq!(wanted(|_| true).count(), 0);
    }

    #[test]
    fn only_the_leaking_gstreamer_releases_get_the_workaround() {
        for micro in 0..=2 {
            assert!(leaks_video_buffer_pools((1, 28, micro)));
        }
        for version in [(1, 26, 2), (1, 28, 3), (1, 28, 9), (1, 30, 0), (2, 28, 0)] {
            assert!(!leaks_video_buffer_pools(version), "{version:?}");
        }
    }

    #[test]
    fn the_shim_is_added_after_what_is_preloaded_already_and_only_once() {
        let shim = Path::new("/run/user/1/kova-udmabuf-off.so");
        assert_eq!(preload_value(None, shim), shim.as_os_str());
        assert_eq!(preload_value(Some(OsStr::new("")), shim), shim.as_os_str());
        let both = preload_value(Some(OsStr::new("/lib/other.so")), shim);
        assert_eq!(both, "/lib/other.so:/run/user/1/kova-udmabuf-off.so");
        assert_eq!(preload_value(Some(&both), shim), both);
    }

    #[test]
    fn writes_the_shim_privately_and_repairs_a_wrong_file() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("temp dir");
        let value = preload_with_shim(Some(dir.path()), None).expect("preload");
        let shim = dir.path().join(SHIM_NAME);
        assert_eq!(value, shim.as_os_str());
        assert_eq!(std::fs::read(&shim).expect("read"), UDMABUF_SHIM);
        let mode = std::fs::metadata(&shim)
            .expect("metadata")
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0, "only the owner may touch it");

        std::fs::write(&shim, b"not the library").expect("damage");
        preload_with_shim(Some(dir.path()), None).expect("preload again");
        assert_eq!(std::fs::read(&shim).expect("read"), UDMABUF_SHIM);
        assert_eq!(std::fs::read_dir(dir.path()).expect("list").count(), 1);
    }

    #[test]
    fn refuses_a_runtime_folder_it_cannot_preload_from() {
        let dir = tempfile::tempdir().expect("temp dir");
        let spaced = dir.path().join("with space");
        std::fs::create_dir(&spaced).expect("create");
        assert!(preload_with_shim(Some(&spaced), None).is_err());
        assert!(preload_with_shim(Some(Path::new("relative")), None).is_err());
        assert!(preload_with_shim(None, None).is_err());
    }
}
