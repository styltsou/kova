//! The `thumb://` and `media://` keys: URL-safe base64 for an absolute path.

use std::path::PathBuf;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

use crate::error::{CoreError, CoreResult};

/// Decode a URL-safe base64 key into an absolute path. Shared by `thumb://` and `media://`.
pub fn decode_key(encoded: &str) -> CoreResult<PathBuf> {
    let bytes = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| CoreError::InvalidPath("invalid media key".into()))?;
    let path = String::from_utf8(bytes)
        .map_err(|_| CoreError::InvalidPath("media key is not UTF-8".into()))?;
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err(CoreError::InvalidPath("media path is not absolute".into()));
    }
    Ok(path)
}
