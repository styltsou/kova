//! The user's icon choice and the small file that keeps it: `<config>/kova/app-icon`.
//!
//! Kept by Rust rather than in the webview's storage because Rust needs it before the webview
//! exists (the window icon, the Linux launcher icon at startup).

use std::collections::BTreeMap;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// One of the four icons in `assets/icon/variants/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Variant {
    /// Black letters on a white tile: the default icon.
    #[default]
    Light,
    /// White letters on a black tile.
    Dark,
    /// Violet letters on a white tile.
    AccentLight,
    /// Violet letters on a black tile.
    AccentDark,
}

impl Variant {
    #[cfg(test)]
    pub const ALL: [Self; 4] = [Self::Light, Self::Dark, Self::AccentLight, Self::AccentDark];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
            Self::AccentLight => "accent-light",
            Self::AccentDark => "accent-dark",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            "accent-light" => Some(Self::AccentLight),
            "accent-dark" => Some(Self::AccentDark),
            _ => None,
        }
    }
}

/// The whole file: the picked icon and, on Linux, which icon files Kova has written.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    #[serde(default)]
    pub icon: Variant,
    /// Icon files Kova has written, relative to the hicolor folder, each mapped to whether a file
    /// was already there before Kova first wrote it. Going back to the default icon rewrites the
    /// ones that were there and removes the ones Kova created: Kova never deletes a file it did
    /// not create.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub linux_files: BTreeMap<String, bool>,
}

/// `<config>/kova/app-icon`, next to AI Search's folder list.
pub fn default_path() -> Option<PathBuf> {
    Some(dirs::config_dir()?.join("kova").join("app-icon"))
}

/// Read the file. A missing file is the default. A damaged one is the default too, reported once
/// and replaced at the next change: nothing depends on it but the look of an icon.
pub fn load(path: &Path) -> Saved {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            eprintln!("app icon: ignoring an unreadable settings file ({error})");
            Saved::default()
        }),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Saved::default(),
        Err(error) => {
            eprintln!(
                "app icon: could not read the settings file ({})",
                error.kind()
            );
            Saved::default()
        }
    }
}

/// Write the file atomically: beside it first, then renamed over it.
pub fn save(path: &Path, saved: &Saved) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no parent folder"))?;
    std::fs::create_dir_all(dir)?;
    let bytes = serde_json::to_vec_pretty(saved).map_err(io::Error::other)?;
    let temporary = dir.join(".app-icon.new");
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
    fn variants_round_trip_through_their_names() {
        for variant in Variant::ALL {
            assert_eq!(Variant::parse(variant.as_str()), Some(variant));
        }
        assert_eq!(Variant::parse("violet"), None);
        assert_eq!(Variant::parse(""), None);
    }

    #[test]
    fn the_default_is_todays_icon() {
        assert_eq!(Saved::default().icon, Variant::Light);
    }

    #[test]
    fn a_file_from_before_match_appearance_was_removed_still_reads() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-icon");
        std::fs::write(&path, br#"{"icon":"dark","matchAppearance":true}"#).unwrap();
        assert_eq!(load(&path).icon, Variant::Dark);
    }

    #[test]
    fn a_missing_file_is_the_default() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(&dir.path().join("app-icon")), Saved::default());
    }

    #[test]
    fn a_damaged_file_is_the_default() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-icon");
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(load(&path), Saved::default());
        std::fs::write(&path, br#"{"icon":"rainbow"}"#).unwrap();
        assert_eq!(load(&path), Saved::default());
    }

    #[test]
    fn saved_settings_read_back_and_keep_their_documented_shape() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kova").join("app-icon");
        let mut saved = Saved {
            icon: Variant::AccentDark,
            linux_files: BTreeMap::new(),
        };
        saved.linux_files.insert("16x16/apps/kova.png".into(), true);
        save(&path, &saved).unwrap();
        assert_eq!(load(&path), saved);

        let json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(json["icon"], "accent-dark");
        assert_eq!(json["linuxFiles"]["16x16/apps/kova.png"], true);
        assert!(!dir.path().join("kova").join(".app-icon.new").exists());
    }

    #[test]
    fn a_choice_without_written_files_leaves_the_record_out() {
        let json = serde_json::to_value(Saved::default()).unwrap();
        assert_eq!(json, serde_json::json!({"icon": "light"}));
    }
}
