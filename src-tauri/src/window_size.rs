//! The main window's size between runs: `<config>/kova/window`.
//!
//! Linux desktops do not restore an app's window size; the app has to keep it. Kova keeps the
//! size the window had when it was last neither maximized nor fullscreen, and whether it was
//! maximized. Not the position: on Wayland an app cannot place its own window, the compositor
//! does.
//!
//! Porting: Windows and macOS do not restore window sizes for apps either, so this applies
//! everywhere. Saving the position could be added there, with a check that it is still on a
//! connected monitor.

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{LogicalSize, Manager, Runtime, WebviewWindow, Window, WindowEvent};

/// The smallest window, as in `tauri.conf.json`. A saved size is never restored below it.
const MIN_WIDTH: f64 = 900.0;
const MIN_HEIGHT: f64 = 600.0;

/// The whole file. Sizes are logical pixels, so a change of display scale keeps the same look.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
}

impl Saved {
    fn usable(self) -> Option<Self> {
        let ok = |value: f64| value.is_finite() && value > 0.0;
        (ok(self.width) && ok(self.height)).then_some(self)
    }

    /// At least the minimum window, and no larger than the monitor when its size is known.
    fn fitted(self, monitor: Option<(f64, f64)>) -> (f64, f64) {
        let (max_width, max_height) = monitor.unwrap_or((f64::INFINITY, f64::INFINITY));
        (
            self.width.min(max_width).max(MIN_WIDTH),
            self.height.min(max_height).max(MIN_HEIGHT),
        )
    }
}

/// Managed state: the file's path and what will be written to it on close.
pub struct WindowSizeState {
    path: Option<PathBuf>,
    current: Mutex<Option<Saved>>,
}

impl WindowSizeState {
    /// Read the saved size and apply it to the window before it first draws.
    pub fn restore<R: Runtime>(window: &WebviewWindow<R>) -> Self {
        let path = default_path();
        let saved = path.as_deref().and_then(load);
        if let Some(saved) = saved {
            let monitor = window.current_monitor().ok().flatten().map(|monitor| {
                let size = monitor.size().to_logical::<f64>(monitor.scale_factor());
                (size.width, size.height)
            });
            let (width, height) = saved.fitted(monitor);
            let _ = window.set_size(LogicalSize::new(width, height));
            let _ = window.center();
            if saved.maximized {
                let _ = window.maximize();
            }
        }
        Self {
            path,
            current: Mutex::new(saved),
        }
    }

    /// Follow the main window's size, and write it when the window is about to close.
    pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
        if window.label() != "main" {
            return;
        }
        let Some(state) = window.try_state::<Self>() else {
            return;
        };
        match event {
            WindowEvent::Resized(_) => state.record(window),
            WindowEvent::CloseRequested { .. } => {
                state.record(window);
                state.save();
            }
            _ => {}
        }
    }

    /// Note the window's state now. A maximized, fullscreen or minimized window keeps the last
    /// normal size, so un-maximizing after the next launch goes back to it.
    fn record<R: Runtime>(&self, window: &Window<R>) {
        if window.is_minimized().unwrap_or(false) {
            return;
        }
        let maximized = window.is_maximized().unwrap_or(false);
        let fullscreen = window.is_fullscreen().unwrap_or(false);
        let Ok(mut current) = self.current.lock() else {
            return;
        };
        if !maximized
            && !fullscreen
            && let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor())
            && size.width > 0
            && size.height > 0
        {
            let size = size.to_logical::<f64>(scale);
            *current = Some(Saved {
                width: size.width,
                height: size.height,
                maximized: false,
            });
        }
        if let Some(saved) = current.as_mut()
            && !fullscreen
        {
            saved.maximized = maximized;
        }
    }

    /// Write the file. Also called at exit, for a quit that does not go through closing the
    /// window; writing the same size twice does no harm.
    pub fn save(&self) {
        let (Some(path), Ok(current)) = (self.path.as_deref(), self.current.lock()) else {
            return;
        };
        if let Some(saved) = *current
            && let Err(error) = save(path, &saved)
        {
            eprintln!("window size: could not save ({})", error.kind());
        }
    }
}

/// `<config>/kova/window`, next to the app icon setting.
fn default_path() -> Option<PathBuf> {
    Some(dirs::config_dir()?.join("kova").join("window"))
}

/// Read the file. Missing or damaged means no saved size: the window opens at its default.
fn load(path: &Path) -> Option<Saved> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return None,
        Err(error) => {
            eprintln!("window size: could not read the file ({})", error.kind());
            return None;
        }
    };
    match serde_json::from_slice::<Saved>(&bytes) {
        Ok(saved) => saved.usable(),
        Err(error) => {
            eprintln!("window size: ignoring an unreadable file ({error})");
            None
        }
    }
}

/// Write the file atomically: beside it first, then renamed over it.
fn save(path: &Path, saved: &Saved) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no parent folder"))?;
    std::fs::create_dir_all(dir)?;
    let bytes = serde_json::to_vec_pretty(saved).map_err(io::Error::other)?;
    let temporary = dir.join(".window.new");
    {
        let mut file = std::fs::File::create(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    std::fs::rename(&temporary, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_size_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kova").join("window");
        let saved = Saved {
            width: 1500.0,
            height: 950.5,
            maximized: true,
        };
        save(&path, &saved).unwrap();
        assert_eq!(load(&path), Some(saved));
        assert!(!dir.path().join("kova").join(".window.new").exists());

        let json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"width": 1500.0, "height": 950.5, "maximized": true})
        );
    }

    #[test]
    fn a_missing_or_damaged_file_means_the_default_size() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("window");
        assert_eq!(load(&path), None);
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(load(&path), None);
        std::fs::write(&path, br#"{"width":-5,"height":800}"#).unwrap();
        assert_eq!(load(&path), None);
        std::fs::write(&path, br#"{"width":0,"height":0}"#).unwrap();
        assert_eq!(load(&path), None);
    }

    #[test]
    fn maximized_may_be_left_out() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("window");
        std::fs::write(&path, br#"{"width":1000,"height":700}"#).unwrap();
        assert_eq!(load(&path).map(|saved| saved.maximized), Some(false));
    }

    #[test]
    fn a_restored_size_stays_between_the_minimum_and_the_monitor() {
        let saved = |width, height| Saved {
            width,
            height,
            maximized: false,
        };
        assert_eq!(saved(1400.0, 900.0).fitted(None), (1400.0, 900.0));
        assert_eq!(saved(400.0, 300.0).fitted(None), (MIN_WIDTH, MIN_HEIGHT));
        assert_eq!(
            saved(3000.0, 2000.0).fitted(Some((1920.0, 1080.0))),
            (1920.0, 1080.0)
        );
    }
}
