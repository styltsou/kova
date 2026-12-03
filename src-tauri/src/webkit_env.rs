//! WebKitGTK settings that only exist as environment variables. Linux only.
//!
//! They must be set before the runtime starts any thread or WebKit process, which inherit the
//! environment: `run()` calls [`configure`] first.

use std::ffi::OsStr;

/// WebKitGTK suspends the GStreamer pipeline of a muted video that it thinks is outside the
/// viewport. A re-render right after `play()` (revealing a hover preview, for example) makes it
/// flip to "not visible" and back within milliseconds; the resume then loses the pending PLAYING
/// state and the video freezes while the element still reports that it plays. Seen on every
/// hover preview in WebKitGTK 2.52. Kova does not need this power saving: a preview exists only
/// while the pointer rests on its tile, and the viewer pauses itself when the window is hidden.
const ALLOW_INVISIBLE_VIDEOS: &str = "WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS";

/// The variable to set, unless the user or a launcher already set it.
fn wanted(existing: Option<&OsStr>) -> Option<(&'static str, &'static str)> {
    existing.is_none().then_some((ALLOW_INVISIBLE_VIDEOS, "1"))
}

/// Sets the variables. Call before anything else in `run()`, while the process has one thread.
pub fn configure() {
    if let Some((key, value)) = wanted(std::env::var_os(ALLOW_INVISIBLE_VIDEOS).as_deref()) {
        // SAFETY: called first in `run()`, before Tauri, GTK or WebKit start any thread.
        unsafe { std::env::set_var(key, value) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_invisible_videos_unless_already_set() {
        assert_eq!(wanted(None), Some((ALLOW_INVISIBLE_VIDEOS, "1")));
        assert_eq!(wanted(Some(OsStr::new("0"))), None);
    }
}
