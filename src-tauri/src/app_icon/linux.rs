//! Linux: the launcher icon. Linux only.
//!
//! GNOME Shell, Ubuntu Dock and other shells show a running app with the icon its `.desktop` file
//! names (`Icon=kova`), looked up in the icon theme; on Wayland the window icon is never shown.
//! So Kova changes its icon by rewriting the per-user `kova` icon files in
//! `<XDG_DATA_HOME>/icons/hicolor`, which come before the system's in the lookup and so also
//! override a package's icon. T1 (`docs/proposals/app-icon/t1-results.md`) found that GNOME only
//! notices once the icon cache is rebuilt, so every change ends with [`refresh`]. Even then the
//! Dock keeps the icon it already drew until the Shell reloads Kova's launcher; touching the
//! `.desktop` file does that (checked by the human on 2026-12-22), so [`refresh`] ends with
//! [`nudge_launcher`].

use std::collections::BTreeMap;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::SystemTime;

use super::assets;
use super::choice::Variant;

/// The `.desktop` file names Kova is installed under: `install-local.sh`, Tauri's `.deb`/`.rpm`
/// (named after the product), and the app identifier.
const DESKTOP_NAMES: [&str; 3] = ["kova.desktop", "Kova.desktop", "com.kova.gallery.desktop"];
const ICON_NAME: &str = "kova";

/// The XDG data folders: the user's own first, then the system's.
pub struct DataDirs {
    pub home: PathBuf,
    pub system: Vec<PathBuf>,
}

impl DataDirs {
    pub fn from_env() -> Option<Self> {
        let home = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .or_else(|| dirs::home_dir().map(|home| home.join(".local").join("share")))?;
        let system = std::env::var("XDG_DATA_DIRS")
            .ok()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "/usr/local/share:/usr/share".into())
            .split(':')
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .collect();
        Some(Self { home, system })
    }

    /// The per-user hicolor folder Kova writes to.
    pub fn hicolor(&self) -> PathBuf {
        self.home.join("icons").join("hicolor")
    }

    /// The user's own applications folder, which the Shell watches.
    pub fn applications(&self) -> PathBuf {
        self.home.join("applications")
    }

    /// The installed `.desktop` file for Kova that names the icon `kova`, the user's own first.
    /// Without one, nothing Kova writes would show, so the setting is not offered (an AppImage
    /// integrated by a tool that renames the icon, for example).
    pub fn launcher(&self) -> Option<PathBuf> {
        std::iter::once(&self.home)
            .chain(&self.system)
            .flat_map(|dir| DESKTOP_NAMES.map(|name| dir.join("applications").join(name)))
            .find(|file| {
                std::fs::read_to_string(file)
                    .is_ok_and(|text| desktop_icon(&text) == Some(ICON_NAME))
            })
    }
}

/// The `Icon=` value of a `.desktop` file's `[Desktop Entry]` group.
fn desktop_icon(text: &str) -> Option<&str> {
    let mut in_entry = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            in_entry = line == "[Desktop Entry]";
        } else if in_entry && let Some(value) = line.strip_prefix("Icon=") {
            return Some(value.trim());
        }
    }
    None
}

/// Every icon file of `variant`, relative to the hicolor folder.
fn files(variant: Variant) -> Vec<(String, &'static [u8])> {
    let mut files: Vec<(String, &'static [u8])> = assets::SIZES
        .iter()
        .filter_map(|&size| {
            let bytes = assets::png(variant, size)?;
            Some((format!("{size}x{size}/apps/{ICON_NAME}.png"), bytes))
        })
        .collect();
    files.push((
        format!("scalable/apps/{ICON_NAME}.svg"),
        assets::svg(variant),
    ));
    files
}

/// Make the `kova` icon files in `hicolor` show `variant`. A file that already holds the right
/// image is left alone. `record` gains each file Kova touches the first time, with whether it
/// was already there. Returns whether any file changed.
pub fn apply(
    hicolor: &Path,
    variant: Variant,
    record: &mut BTreeMap<String, bool>,
) -> io::Result<bool> {
    let mut changed = false;
    for (relative, bytes) in files(variant) {
        let path = hicolor.join(&relative);
        record
            .entry(relative)
            .or_insert_with(|| path.symlink_metadata().is_ok());
        if std::fs::read(&path).is_ok_and(|current| current == bytes) {
            continue;
        }
        write_atomic(&path, bytes)?;
        changed = true;
    }
    Ok(changed)
}

/// Undo [`apply`]: files that were there before Kova wrote them get the default icon back, and
/// files Kova created are removed, but only while they still hold one of Kova's non-default
/// icons (a later `install-local.sh` may have taken them over). Empties `record` on success.
pub fn restore_default(hicolor: &Path, record: &mut BTreeMap<String, bool>) -> io::Result<bool> {
    let defaults: BTreeMap<String, &'static [u8]> = files(Variant::Light).into_iter().collect();
    let mut changed = false;
    for (relative, existed) in record.iter() {
        let Some(&default) = defaults.get(relative) else {
            continue;
        };
        let path = hicolor.join(relative);
        let current = std::fs::read(&path).ok();
        if *existed {
            if current.as_deref() != Some(default) {
                write_atomic(&path, default)?;
                changed = true;
            }
        } else if current.is_some_and(|bytes| is_kova_variant_file(relative, &bytes)) {
            match std::fs::remove_file(&path) {
                Ok(()) => changed = true,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
    }
    record.clear();
    Ok(changed)
}

/// Whether `bytes` is what Kova writes at `relative` for one of the non-default icons.
fn is_kova_variant_file(relative: &str, bytes: &[u8]) -> bool {
    [Variant::Dark, Variant::AccentLight, Variant::AccentDark]
        .into_iter()
        .flat_map(files)
        .any(|(path, expected)| path == relative && expected == bytes)
}

/// Replace `path` with `bytes` in one step: written beside it, then renamed over it, so the
/// shell never reads half an icon. A symlink at `path` is replaced, not followed.
fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no parent folder"))?;
    std::fs::create_dir_all(dir)?;
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no file name"))?;
    let mut temporary_name = std::ffi::OsString::from(".");
    temporary_name.push(name);
    temporary_name.push(".new");
    let temporary = dir.join(temporary_name);
    {
        let mut file = std::fs::File::create(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    std::fs::rename(&temporary, path)
}

/// How the icon theme was told about the change.
#[derive(Debug, PartialEq, Eq)]
pub enum Refresh {
    /// `gtk-update-icon-cache` rebuilt the cache.
    CacheRebuilt,
    /// The tool is not installed. The folder's time was updated, which T1 found is not enough
    /// for GNOME when a cache exists.
    ToolMissing,
    /// The tool ran and failed.
    ToolFailed,
}

/// Tell the icon theme that `hicolor` changed: update the folder's modification time and rebuild
/// its icon cache, as `install-local.sh` does.
pub fn refresh(hicolor: &Path) -> Refresh {
    if let Ok(folder) = std::fs::File::open(hicolor) {
        let _ = folder.set_modified(SystemTime::now());
    }
    let status = Command::new("gtk-update-icon-cache")
        .arg("-f")
        .arg("-t")
        .arg(hicolor)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    match status {
        Ok(status) if status.success() => Refresh::CacheRebuilt,
        Ok(_) => Refresh::ToolFailed,
        Err(_) => Refresh::ToolMissing,
    }
}

/// Make the Shell reload Kova's launcher, and with it the Dock's icon, by updating the time of
/// its `.desktop` file. Its contents are not touched. A package's file in `/usr/share` is not the
/// user's to change, so then the user's applications folder gets the new time instead, which
/// the Shell watches too (not yet checked on a package install). Returns whether either worked.
pub fn nudge_launcher(launcher: &Path, applications: &Path) -> bool {
    let touch = |path: &Path| {
        std::fs::File::options()
            .write(true)
            .open(path)
            .or_else(|_| std::fs::File::open(path))
            .and_then(|file| file.set_modified(SystemTime::now()))
            .is_ok()
    };
    touch(launcher) || touch(applications)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(hicolor: &Path, relative: &str) -> Option<Vec<u8>> {
        std::fs::read(hicolor.join(relative)).ok()
    }

    /// What `install-local.sh` leaves: the default icon at every size.
    fn install_default(hicolor: &Path) {
        for (relative, bytes) in files(Variant::Light) {
            write_atomic(&hicolor.join(relative), bytes).unwrap();
        }
    }

    const PNG_256: &str = "256x256/apps/kova.png";
    const SVG: &str = "scalable/apps/kova.svg";

    #[test]
    fn reads_the_icon_name_from_the_desktop_entry_group_only() {
        let text =
            "[Desktop Entry]\nType=Application\nIcon= kova \n\n[Desktop Action New]\nIcon=other\n";
        assert_eq!(desktop_icon(text), Some("kova"));
        let text = "[Desktop Action New]\nIcon=kova\n[Desktop Entry]\nName=Kova\n";
        assert_eq!(desktop_icon(text), None);
    }

    #[test]
    fn finds_a_launcher_in_the_users_or_the_systems_applications() {
        let root = tempfile::tempdir().unwrap();
        let dirs = DataDirs {
            home: root.path().join("home"),
            system: vec![root.path().join("usr")],
        };
        assert_eq!(dirs.launcher(), None);

        let system_apps = root.path().join("usr").join("applications");
        std::fs::create_dir_all(&system_apps).unwrap();
        std::fs::write(
            system_apps.join("Kova.desktop"),
            "[Desktop Entry]\nIcon=kova\n",
        )
        .unwrap();
        assert_eq!(dirs.launcher(), Some(system_apps.join("Kova.desktop")));

        // The user's own file comes first.
        let home_apps = root.path().join("home").join("applications");
        std::fs::create_dir_all(&home_apps).unwrap();
        std::fs::write(
            home_apps.join("kova.desktop"),
            "[Desktop Entry]\nIcon=kova\n",
        )
        .unwrap();
        assert_eq!(dirs.launcher(), Some(home_apps.join("kova.desktop")));
    }

    #[test]
    fn a_launcher_with_another_icon_name_does_not_count() {
        let root = tempfile::tempdir().unwrap();
        let apps = root.path().join("applications");
        std::fs::create_dir_all(&apps).unwrap();
        std::fs::write(
            apps.join("kova.desktop"),
            "[Desktop Entry]\nIcon=appimagekit_0123_kova\n",
        )
        .unwrap();
        let dirs = DataDirs {
            home: root.path().to_owned(),
            system: Vec::new(),
        };
        assert_eq!(dirs.launcher(), None);
    }

    #[test]
    fn nudging_the_launcher_updates_its_time_and_keeps_its_contents() {
        let root = tempfile::tempdir().unwrap();
        let launcher = root.path().join("kova.desktop");
        std::fs::write(&launcher, "[Desktop Entry]\nIcon=kova\n").unwrap();
        let old = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
        std::fs::File::options()
            .write(true)
            .open(&launcher)
            .unwrap()
            .set_modified(old)
            .unwrap();

        assert!(nudge_launcher(&launcher, root.path()));

        let modified = std::fs::metadata(&launcher).unwrap().modified().unwrap();
        assert!(modified > old);
        assert_eq!(
            std::fs::read_to_string(&launcher).unwrap(),
            "[Desktop Entry]\nIcon=kova\n"
        );
    }

    #[test]
    fn without_a_writable_launcher_the_applications_folder_is_nudged() {
        let root = tempfile::tempdir().unwrap();
        let applications = root.path().join("applications");
        std::fs::create_dir_all(&applications).unwrap();
        let old = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
        std::fs::File::open(&applications)
            .unwrap()
            .set_modified(old)
            .unwrap();

        assert!(nudge_launcher(
            &root.path().join("missing.desktop"),
            &applications
        ));

        let modified = std::fs::metadata(&applications)
            .unwrap()
            .modified()
            .unwrap();
        assert!(modified > old);
    }

    #[test]
    fn writes_every_size_and_the_scalable_icon() {
        let root = tempfile::tempdir().unwrap();
        let hicolor = root.path().join("hicolor");
        let mut record = BTreeMap::new();
        assert!(apply(&hicolor, Variant::Dark, &mut record).unwrap());
        for size in assets::SIZES {
            let relative = format!("{size}x{size}/apps/kova.png");
            assert_eq!(
                read(&hicolor, &relative).as_deref(),
                assets::png(Variant::Dark, size)
            );
            assert_eq!(record.get(&relative), Some(&false));
        }
        assert_eq!(
            read(&hicolor, SVG).as_deref(),
            Some(assets::svg(Variant::Dark))
        );
        // No temporary files left behind.
        let leftovers = std::fs::read_dir(hicolor.join("256x256").join("apps"))
            .unwrap()
            .count();
        assert_eq!(leftovers, 1);
    }

    #[test]
    fn writing_the_same_icon_again_changes_nothing() {
        let root = tempfile::tempdir().unwrap();
        let mut record = BTreeMap::new();
        assert!(apply(root.path(), Variant::AccentDark, &mut record).unwrap());
        assert!(!apply(root.path(), Variant::AccentDark, &mut record).unwrap());
        assert!(apply(root.path(), Variant::AccentLight, &mut record).unwrap());
    }

    #[test]
    fn remembers_which_files_were_there_before_kova_wrote_them() {
        let root = tempfile::tempdir().unwrap();
        let hicolor = root.path();
        write_atomic(&hicolor.join(PNG_256), b"installed").unwrap();
        let mut record = BTreeMap::new();
        apply(hicolor, Variant::Dark, &mut record).unwrap();
        assert_eq!(record.get(PNG_256), Some(&true));
        assert_eq!(record.get(SVG), Some(&false));
        // A later change keeps the first answer, though the file now exists.
        apply(hicolor, Variant::AccentDark, &mut record).unwrap();
        assert_eq!(record.get(SVG), Some(&false));
    }

    #[test]
    fn going_back_to_the_default_restores_an_install_local_setup() {
        let root = tempfile::tempdir().unwrap();
        let hicolor = root.path();
        install_default(hicolor);
        let mut record = BTreeMap::new();
        apply(hicolor, Variant::AccentDark, &mut record).unwrap();
        assert!(restore_default(hicolor, &mut record).unwrap());
        for (relative, bytes) in files(Variant::Light) {
            assert_eq!(
                read(hicolor, &relative).as_deref(),
                Some(bytes),
                "{relative}"
            );
        }
        assert!(record.is_empty());
    }

    #[test]
    fn going_back_to_the_default_removes_only_the_files_kova_created() {
        let root = tempfile::tempdir().unwrap();
        let hicolor = root.path();
        // A package install: nothing per user yet, except one unrelated icon.
        write_atomic(&hicolor.join("256x256/apps/other.png"), b"other").unwrap();
        let mut record = BTreeMap::new();
        apply(hicolor, Variant::Dark, &mut record).unwrap();
        restore_default(hicolor, &mut record).unwrap();
        for (relative, _) in files(Variant::Light) {
            assert_eq!(read(hicolor, &relative), None, "{relative}");
        }
        assert_eq!(
            read(hicolor, "256x256/apps/other.png").as_deref(),
            Some(&b"other"[..])
        );
    }

    #[test]
    fn a_created_file_that_someone_else_rewrote_is_kept() {
        let root = tempfile::tempdir().unwrap();
        let hicolor = root.path();
        let mut record = BTreeMap::new();
        apply(hicolor, Variant::Dark, &mut record).unwrap();
        // install-local.sh run after the choice: the default art, now the script's file.
        install_default(hicolor);
        write_atomic(&hicolor.join(SVG), b"someone else's svg").unwrap();
        restore_default(hicolor, &mut record).unwrap();
        assert_eq!(
            read(hicolor, PNG_256).as_deref(),
            assets::png(Variant::Light, 256)
        );
        assert_eq!(
            read(hicolor, SVG).as_deref(),
            Some(&b"someone else's svg"[..])
        );
    }

    #[test]
    fn restoring_with_nothing_written_changes_nothing() {
        let root = tempfile::tempdir().unwrap();
        let mut record = BTreeMap::new();
        assert!(!restore_default(root.path(), &mut record).unwrap());
    }
}
