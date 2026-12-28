//! WebKitGTK settings that only exist as environment variables. Linux only.
//!
//! They must be set before the runtime starts any thread or WebKit process, which inherit the
//! environment: `run()` calls [`configure`] first. The ones only video needs are in `video.rs`,
//! which is left out of a build without the `video` feature.

#[cfg(feature = "video")]
mod video;

use std::ffi::OsStr;

/// How many threads WebKitGTK's renderer (Skia) uses to paint with the graphics chip; two by
/// default. With them, WebKitGTK 2.52 on Mesa can deadlock inside the graphics driver, and the
/// interface never responds again. Reproduced by stepping through large photos after browsing a
/// big folder. With none, painting stays off those threads and the deadlock did not occur.
const GPU_PAINTING_THREADS: &str = "WEBKIT_SKIA_GPU_PAINTING_THREADS";

/// Set unless the user or a launcher already chose a value.
const DEFAULTS: &[(&str, &str)] = &[
    (GPU_PAINTING_THREADS, "0"),
    #[cfg(feature = "video")]
    (video::ALLOW_INVISIBLE_VIDEOS, "1"),
];

/// The defaults still to be set.
fn wanted(is_set: impl Fn(&str) -> bool) -> impl Iterator<Item = (&'static str, &'static str)> {
    DEFAULTS
        .iter()
        .copied()
        .filter(move |(key, _)| !is_set(key))
}

/// Sets the variables. Call before anything else in `run()`, while the process has one thread.
pub fn configure() {
    for (key, value) in wanted(|key| std::env::var_os(key).is_some()) {
        set(key, OsStr::new(value));
    }
    #[cfg(feature = "video")]
    video::configure();
}

fn set(key: &str, value: &OsStr) {
    // SAFETY: only `configure` calls this, first in `run()`, before Tauri, GTK or WebKit start
    // any thread.
    unsafe { std::env::set_var(key, value) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sets_each_default_unless_already_set() {
        let all: Vec<_> = wanted(|_| false).collect();
        assert_eq!(all, DEFAULTS);
        // Not a video setting: without it, stepping through large photos can freeze Kova.
        assert!(all.contains(&(GPU_PAINTING_THREADS, "0")));
        let rest: Vec<_> = wanted(|key| key == GPU_PAINTING_THREADS).collect();
        assert_eq!(rest, DEFAULTS[1..]);
        assert_eq!(wanted(|_| true).count(), 0);
    }
}
