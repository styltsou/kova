//! The app icon the user picks in Settings (`docs/proposals/app-icon-picker.md`).
//!
//! What changes depends on the platform. Linux rewrites Kova's per-user launcher icon
//! (`linux.rs`), which the Dock, the app grid and Alt+Tab show whether Kova runs or not. Every
//! platform also gets the window icon, which Windows shows in Alt+Tab and on an unpinned taskbar
//! button. macOS needs its own code (the Dock icon, a Dock tile plug-in) and does nothing yet.

mod assets;
mod choice;
#[cfg(target_os = "linux")]
mod linux;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use tauri::image::Image;
use tauri::{AppHandle, Manager, Runtime};

use choice::Saved;
pub use choice::Variant;

/// Where the chosen icon shows on this installation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Support {
    /// The launcher icon: Dock, app grid, Alt+Tab, running or not (Linux with a launcher).
    Launcher,
    /// Only the running window's icon (Windows).
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    Window,
    /// Nowhere the user would see it: a Linux install without a `kova` launcher, or macOS until
    /// its port.
    None,
}

impl Support {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Launcher => "launcher",
            Self::Window => "window",
            Self::None => "none",
        }
    }
}

/// What the frontend is told: the picked icon and where it shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Status {
    pub icon: Variant,
    pub support: Support,
}

struct Inner {
    /// `None` when there is no config folder: the choice then lasts until Kova quits.
    file: Option<PathBuf>,
    saved: Saved,
    /// The icon last given to the window and the launcher.
    applied: Option<Variant>,
}

pub struct AppIconState {
    inner: Arc<Mutex<Inner>>,
    support: Support,
    #[cfg(target_os = "linux")]
    linux: Option<Arc<LinuxPaths>>,
}

#[cfg(target_os = "linux")]
struct LinuxPaths {
    /// `<XDG_DATA_HOME>/icons/hicolor`, where Kova writes its icon.
    hicolor: PathBuf,
    /// `<XDG_DATA_HOME>/applications`.
    applications: PathBuf,
    /// Kova's `.desktop` file, if one is installed.
    launcher: Option<PathBuf>,
}

impl AppIconState {
    /// Reads the saved choice. Touches no icon yet: see [`Self::start`].
    pub fn load() -> Self {
        let file = choice::default_path();
        let saved = file.as_deref().map(choice::load).unwrap_or_default();

        #[cfg(target_os = "linux")]
        let (support, linux) = match linux::DataDirs::from_env() {
            Some(dirs) => {
                let launcher = dirs.launcher();
                let support = if launcher.is_some() {
                    Support::Launcher
                } else {
                    Support::None
                };
                // Without a launcher, files written earlier may still need putting back.
                let paths = LinuxPaths {
                    hicolor: dirs.hicolor(),
                    applications: dirs.applications(),
                    launcher,
                };
                (support, Some(Arc::new(paths)))
            }
            None => (Support::None, None),
        };
        #[cfg(target_os = "windows")]
        let support = Support::Window;
        #[cfg(not(any(target_os = "linux", target_os = "windows")))]
        let support = Support::None;

        Self {
            inner: Arc::new(Mutex::new(Inner {
                file,
                saved,
                applied: None,
            })),
            support,
            #[cfg(target_os = "linux")]
            linux,
        }
    }

    /// Shows the saved icon, on a worker thread. Called once the window exists.
    pub fn start<R: Runtime>(&self, app: &AppHandle<R>) {
        let state = Self {
            inner: Arc::clone(&self.inner),
            support: self.support,
            #[cfg(target_os = "linux")]
            linux: self.linux.clone(),
        };
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = state.sync_now(&app) {
                eprintln!("app icon: {error}");
            }
        });
    }

    pub fn status(&self) -> Status {
        Status {
            icon: self.lock().saved.icon,
            support: self.support,
        }
    }

    /// Saves a new choice and shows it.
    pub fn set<R: Runtime>(&self, app: &AppHandle<R>, icon: Variant) -> Result<Status, String> {
        {
            let mut inner = self.lock();
            inner.saved.icon = icon;
            if let Some(file) = inner.file.clone() {
                choice::save(&file, &inner.saved).map_err(|error| {
                    format!("could not save the icon setting ({})", error.kind())
                })?;
            }
        }
        self.sync_now(app)?;
        Ok(self.status())
    }

    /// Brings the window icon and, on Linux, the launcher icon in line with the choice.
    fn sync_now<R: Runtime>(&self, app: &AppHandle<R>) -> Result<(), String> {
        let mut inner = self.lock();
        let variant = inner.saved.icon;
        if inner.applied != Some(variant) {
            // The bundle's own icon is the default, so the window needs no change at startup.
            if inner.applied.is_some() || variant != Variant::default() {
                set_window_icon(app, variant);
            }
            inner.applied = Some(variant);
        }
        #[cfg(target_os = "linux")]
        self.sync_launcher(app, &mut inner)?;
        Ok(())
    }

    #[cfg(target_os = "linux")]
    fn sync_launcher<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        inner: &mut Inner,
    ) -> Result<(), String> {
        let Some(paths) = self.linux.as_deref() else {
            return Ok(());
        };
        let hicolor = paths.hicolor.as_path();
        let icon = inner.saved.icon;
        let mut record = std::mem::take(&mut inner.saved.linux_files);
        let before = record.clone();
        let result = if icon == Variant::default() || self.support != Support::Launcher {
            // The default icon, or no launcher to show anything: put back what was there.
            linux::restore_default(hicolor, &mut record)
        } else {
            linux::apply(hicolor, icon, &mut record)
        };
        inner.saved.linux_files = record;
        if inner.saved.linux_files != before
            && let Some(file) = inner.file.as_deref()
            && let Err(error) = choice::save(file, &inner.saved)
        {
            eprintln!(
                "app icon: could not save the icon record ({})",
                error.kind()
            );
        }
        match result {
            Ok(false) => Ok(()),
            Ok(true) => {
                let refresh = linux::refresh(hicolor);
                if refresh != linux::Refresh::CacheRebuilt {
                    eprintln!("app icon: icon cache not rebuilt ({refresh:?})");
                }
                // The Dock redraws Kova's icon only once the Shell reloads its launcher.
                if let Some(launcher) = paths.launcher.as_deref() {
                    if !linux::nudge_launcher(launcher, &paths.applications) {
                        eprintln!("app icon: could not ask the shell to reload the launcher");
                    }
                    after_change(app, launcher.to_owned(), paths.applications.clone());
                }
                Ok(())
            }
            Err(error) => Err(format!(
                "could not write the launcher icon ({})",
                error.kind()
            )),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Gets the new icon into the Dock without the user doing anything. Linux only.
///
/// Two things in GNOME Shell hold it back (found in the T4 checks, 2026-12-22):
/// - The Shell applies the reloaded launcher just before it next repaints the screen, and an idle
///   screen does not repaint: the Dock waited until the Settings dialog closed. So Kova redraws
///   its own window, which repaints the screen without changing anything on it.
/// - The Shell checks the icon folders for changes at most every 5 seconds or so, so the reload
///   right after the change can still find the old icon. So the launcher is touched once more
///   after that, and the window redrawn again: the Dock is up to date within about 6 seconds.
#[cfg(target_os = "linux")]
fn after_change<R: Runtime>(app: &AppHandle<R>, launcher: PathBuf, applications: PathBuf) {
    use gtk::prelude::WidgetExt;
    use std::time::{Duration, Instant};

    /// Milliseconds after the change, and whether to touch the launcher first.
    const STEPS: [(u64, bool); 6] = [
        (150, false),
        (500, false),
        (1500, false),
        (5500, true),
        (5700, false),
        (6200, false),
    ];

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    std::thread::spawn(move || {
        let start = Instant::now();
        for (at, nudge) in STEPS {
            let due = start + Duration::from_millis(at);
            std::thread::sleep(due.saturating_duration_since(Instant::now()));
            if nudge {
                linux::nudge_launcher(&launcher, &applications);
            }
            let redraw = window.with_webview(|webview| {
                let widget = webview.inner();
                match widget.toplevel() {
                    Some(toplevel) => toplevel.queue_draw(),
                    None => widget.queue_draw(),
                }
            });
            if redraw.is_err() {
                return;
            }
        }
    });
}

fn set_window_icon<R: Runtime>(app: &AppHandle<R>, variant: Variant) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(bytes) = assets::png(variant, assets::WINDOW_SIZE) else {
        return;
    };
    match Image::from_bytes(bytes) {
        Ok(image) => {
            if let Err(error) = window.set_icon(image) {
                eprintln!("app icon: could not set the window icon ({error})");
            }
        }
        Err(error) => eprintln!("app icon: could not decode the window icon ({error})"),
    }
}
