//! Paths as catalog keys: the platform's native bytes, so nothing is lost.
//!
//! BLOBs compare byte by byte in SQLite and in Rust, so everything under a folder whose key ends
//! with the separator is the half-open range `[prefix, prefix with its last byte + 1)`. With `/`
//! (0x2F) that upper bound ends in `0` (0x30), which no sibling such as `/a/b-old` reaches.
//!
//! Linux and other Unix systems use the raw `OsStr` bytes. Porting gap: other platforms
//! currently accept only UTF-8 paths; Windows needs WTF-8 here before release.

use std::path::{Path, PathBuf};

pub const SEPARATOR: u8 = b'/';

#[cfg(unix)]
pub fn key(path: &Path) -> Option<Vec<u8>> {
    use std::os::unix::ffi::OsStrExt;
    Some(path.as_os_str().as_bytes().to_vec())
}

#[cfg(not(unix))]
pub fn key(path: &Path) -> Option<Vec<u8>> {
    path.to_str().map(|s| s.replace('\\', "/").into_bytes())
}

#[cfg(unix)]
pub fn path(key: &[u8]) -> PathBuf {
    use std::os::unix::ffi::OsStrExt;
    PathBuf::from(std::ffi::OsStr::from_bytes(key))
}

#[cfg(not(unix))]
pub fn path(key: &[u8]) -> PathBuf {
    PathBuf::from(String::from_utf8_lossy(key).into_owned())
}

/// The key prefix for everything under directory `key` (adds the trailing separator).
pub fn dir_prefix(dir_key: &[u8]) -> Vec<u8> {
    let mut prefix = dir_key.to_vec();
    if prefix.last() != Some(&SEPARATOR) {
        prefix.push(SEPARATOR);
    }
    prefix
}

/// Exclusive upper bound of the subtree range for `prefix` (which ends with the separator).
pub fn subtree_end(prefix: &[u8]) -> Vec<u8> {
    debug_assert_eq!(prefix.last(), Some(&SEPARATOR));
    let mut end = prefix.to_vec();
    if let Some(last) = end.last_mut() {
        *last = SEPARATOR + 1;
    }
    end
}

/// True when `key` lies strictly inside the folder `prefix` (ends with the separator).
pub fn is_under(prefix: &[u8], key: &[u8]) -> bool {
    key.len() > prefix.len() && key.starts_with(prefix)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subtree_range_excludes_siblings_with_a_shared_prefix() {
        let prefix = dir_prefix(b"/a/b");
        let end = subtree_end(&prefix);
        for (candidate, inside) in [
            (&b"/a/b/x.jpg"[..], true),
            (b"/a/b/c/y.jpg", true),
            (b"/a/b-old/x.jpg", false),
            (b"/a/b0/x.jpg", false),
            (b"/a/bz/x.jpg", false),
            (b"/a/b", false),
        ] {
            let in_range = candidate >= prefix.as_slice() && candidate < end.as_slice();
            assert_eq!(in_range, inside, "{}", String::from_utf8_lossy(candidate));
            assert_eq!(is_under(&prefix, candidate), inside);
        }
    }

    #[test]
    fn dir_prefix_adds_one_separator() {
        assert_eq!(dir_prefix(b"/a"), b"/a/");
        assert_eq!(dir_prefix(b"/a/"), b"/a/");
        assert_eq!(dir_prefix(b"/"), b"/");
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_paths_round_trip_exactly() {
        use std::os::unix::ffi::OsStrExt;
        let raw = b"/photos/caf\xe9.jpg";
        let p = Path::new(std::ffi::OsStr::from_bytes(raw));
        let k = key(p).unwrap();
        assert_eq!(k, raw);
        assert_eq!(path(&k), p);
    }
}
