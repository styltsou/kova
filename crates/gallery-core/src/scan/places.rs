//! The platform's places: XDG special directories and the folder a first launch opens.

use std::path::PathBuf;

use crate::error::{CoreError, CoreResult};
use crate::model::SpecialDirs;

/// Resolve platform-specific places. Missing places are omitted rather than created.
pub fn special_dirs() -> SpecialDirs {
    let home = dirs::home_dir().filter(|path| path.is_dir());
    let pictures = dirs::picture_dir()
        .filter(|path| path.is_dir())
        .or_else(|| {
            home.as_ref()
                .map(|home| home.join("Pictures"))
                .filter(|path| path.is_dir())
        });
    let screenshots = pictures
        .as_ref()
        .map(|pictures| pictures.join("Screenshots"))
        .filter(|path| path.is_dir());

    SpecialDirs {
        pictures,
        screenshots,
        home,
        desktop: dirs::desktop_dir().filter(|path| path.is_dir()),
        downloads: dirs::download_dir().filter(|path| path.is_dir()),
        documents: dirs::document_dir().filter(|path| path.is_dir()),
    }
}

/// First-launch folder: Pictures, then home, then the current working directory.
pub fn initial_folder() -> CoreResult<PathBuf> {
    if let Some(pictures) = special_dirs().pictures {
        return Ok(pictures);
    }
    if let Some(home) = dirs::home_dir().filter(|path| path.is_dir()) {
        return Ok(home);
    }
    std::env::current_dir().map_err(CoreError::from)
}
