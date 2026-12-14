//! Canonicalizing paths that arrive at a boundary.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, CoreResult};

/// Validate and canonicalize a directory path received from a boundary.
pub fn canonicalize_directory(path: &Path) -> CoreResult<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(CoreError::InvalidPath("empty path".into()));
    }
    let canonical = path.canonicalize()?;
    if !canonical.is_dir() {
        return Err(CoreError::InvalidPath("not a directory".into()));
    }
    Ok(canonical)
}

/// Validate and canonicalize a regular-file path received from a boundary.
pub fn canonicalize_file(path: &Path) -> CoreResult<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(CoreError::InvalidPath("empty path".into()));
    }
    let canonical = path.canonicalize()?;
    let metadata = fs::metadata(&canonical)?;
    if !metadata.is_file() {
        return Err(CoreError::InvalidPath("not a regular file".into()));
    }
    Ok(canonical)
}
