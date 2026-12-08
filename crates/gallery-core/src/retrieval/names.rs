//! Finding photos and folders by name, across every searchable folder (palette search).
//!
//! Name search needs no model: it reads the catalog's list of files, which exists as soon as a
//! folder is searchable, before any photo is prepared. The list is kept in memory and rebuilt only
//! when the catalog changes, like the search index. Folders are the ones that hold photos, from
//! the searchable folder itself down.
//!
//! A name matches when it contains the query, ignoring case. Better matches come first: the whole
//! name (with or without its extension), then names that start with the query, then names where
//! a word starts with it (`2019-beach.jpg` for "beach"), then anywhere inside it (`IMG_4031.jpg`
//! for "031"). The first three are strong matches; the palette puts them above photos found by
//! meaning, and the last kind below them.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use super::catalog::{Catalog, db_error};
use super::pathkey;
use crate::error::CoreResult;

/// Longer queries are not names; they are left to search by meaning.
pub const MAX_NAME_QUERY_CHARS: usize = 120;
/// Results per kind (folders, files) per query.
pub const MAX_NAME_RESULTS: usize = 50;

/// How well a name matches, best first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum NameMatch {
    /// The whole name, or the name without its extension.
    Exact,
    /// The name starts with the query.
    Prefix,
    /// A word inside the name starts with the query.
    WordStart,
    /// The query appears somewhere inside the name.
    Contains,
}

impl NameMatch {
    /// Strong matches rank above photos found by meaning.
    pub fn is_strong(self) -> bool {
        self != NameMatch::Contains
    }
}

struct File {
    key: Vec<u8>,
    /// The file name, lower-cased; names that are not UTF-8 are left out.
    lower: String,
    size: u64,
    mtime_ns: i64,
}

struct Folder {
    key: Vec<u8>,
    lower: String,
}

/// The names of every photo and photo folder the catalog knows, in path order.
pub struct NameIndex {
    files: Vec<File>,
    folders: Vec<Folder>,
}

/// One photo or folder found by name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NameHit {
    pub path: PathBuf,
    pub grade: NameMatch,
    /// For files; 0 for folders.
    pub size: u64,
    /// For files; 0 for folders.
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NameResults {
    pub folders: Vec<NameHit>,
    pub files: Vec<NameHit>,
}

fn lower_name(key: &[u8]) -> Option<String> {
    let name = key.rsplit(|b| *b == pathkey::SEPARATOR).next()?;
    std::str::from_utf8(name).ok().map(str::to_lowercase)
}

impl NameIndex {
    pub fn load(catalog: &Catalog) -> CoreResult<Self> {
        let roots: Vec<Vec<u8>> = {
            let mut stmt = catalog
                .conn
                .prepare("SELECT path FROM root")
                .map_err(db_error)?;
            stmt.query_map([], |r| r.get::<_, Vec<u8>>(0))
                .map_err(db_error)?
                .collect::<Result<_, _>>()
                .map_err(db_error)?
        };
        let mut stmt = catalog
            .conn
            .prepare("SELECT path, size, mtime_ns FROM file ORDER BY path")
            .map_err(db_error)?;
        let mut rows = stmt.query([]).map_err(db_error)?;
        let mut files = Vec::new();
        let mut folder_keys: BTreeSet<Vec<u8>> = BTreeSet::new();
        while let Some(row) = rows.next().map_err(db_error)? {
            let key: Vec<u8> = row.get(0).map_err(db_error)?;
            // Every folder from the file's own up to (and including) its searchable folder.
            let mut dir = parent_key(&key);
            while let Some(d) = dir {
                if !folder_keys.insert(d.to_vec()) {
                    break;
                }
                if roots.iter().any(|root| root.as_slice() == d) {
                    break;
                }
                dir = parent_key(d);
            }
            let Some(lower) = lower_name(&key) else {
                continue;
            };
            files.push(File {
                key,
                lower,
                size: row.get::<_, i64>(1).map_err(db_error)? as u64,
                mtime_ns: row.get(2).map_err(db_error)?,
            });
        }
        // Only folders inside a searchable folder: a stray key cannot list "/home".
        let folders = folder_keys
            .into_iter()
            .filter(|key| {
                roots
                    .iter()
                    .any(|root| root == key || pathkey::is_under(&pathkey::dir_prefix(root), key))
            })
            .filter_map(|key| lower_name(&key).map(|lower| Folder { key, lower }))
            .collect();
        Ok(Self { files, folders })
    }

    /// The best name matches for `query` under `prefixes` (directory key prefixes), best first:
    /// by how well they match, then shorter names, then path. Files that are gone are skipped.
    pub fn find(&self, query: &str, prefixes: &[Vec<u8>], limit: usize) -> NameResults {
        let query = query.trim().to_lowercase();
        if query.is_empty() || query.chars().count() > MAX_NAME_QUERY_CHARS {
            return NameResults::default();
        }
        let limit = limit.clamp(1, MAX_NAME_RESULTS);
        let in_scope = |key: &[u8]| prefixes.iter().any(|p| pathkey::is_under(p, key));
        let in_scope_folder = |key: &[u8]| {
            let prefix = pathkey::dir_prefix(key);
            prefixes
                .iter()
                .any(|p| *p == prefix || pathkey::is_under(p, key))
        };

        let mut folders: Vec<(NameMatch, usize, &Folder)> = self
            .folders
            .iter()
            .filter(|f| in_scope_folder(&f.key))
            .filter_map(|f| grade(&f.lower, &query).map(|g| (g, f.lower.len(), f)))
            .collect();
        folders.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then(a.1.cmp(&b.1))
                .then(a.2.key.cmp(&b.2.key))
        });

        let mut files: Vec<(NameMatch, usize, &File)> = self
            .files
            .iter()
            .filter(|f| in_scope(&f.key))
            .filter_map(|f| grade(&f.lower, &query).map(|g| (g, f.lower.len(), f)))
            .collect();
        files.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then(a.1.cmp(&b.1))
                .then(a.2.key.cmp(&b.2.key))
        });

        NameResults {
            folders: folders
                .into_iter()
                .map(|(grade, _, f)| (grade, pathkey::path(&f.key)))
                .filter(|(_, path)| path.is_dir())
                .take(limit)
                .map(|(grade, path)| NameHit {
                    path,
                    grade,
                    size: 0,
                    modified_ms: 0,
                })
                .collect(),
            files: files
                .into_iter()
                .map(|(grade, _, f)| (grade, pathkey::path(&f.key), f))
                .filter(|(_, path, _)| is_file(path))
                .take(limit)
                .map(|(grade, path, f)| NameHit {
                    path,
                    grade,
                    size: f.size,
                    modified_ms: (f.mtime_ns.max(0) / 1_000_000) as u64,
                })
                .collect(),
        }
    }
}

fn is_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
}

fn parent_key(key: &[u8]) -> Option<&[u8]> {
    let at = key.iter().rposition(|b| *b == pathkey::SEPARATOR)?;
    (at > 0).then(|| &key[..at])
}

/// How `name` (lower-cased) matches `query` (lower-cased, not empty), if it does.
pub fn grade(name: &str, query: &str) -> Option<NameMatch> {
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    if name == query || (!stem.is_empty() && stem == query) {
        return Some(NameMatch::Exact);
    }
    if name.starts_with(query) {
        return Some(NameMatch::Prefix);
    }
    let mut found = None;
    for (at, _) in name.match_indices(query) {
        let before = name[..at].chars().next_back();
        if before.is_some_and(|c| !c.is_alphanumeric()) {
            return Some(NameMatch::WordStart);
        }
        found = Some(NameMatch::Contains);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grades_from_whole_name_to_anywhere_inside() {
        assert_eq!(grade("beach.jpg", "beach"), Some(NameMatch::Exact));
        assert_eq!(grade("beach.jpg", "beach.jpg"), Some(NameMatch::Exact));
        assert_eq!(grade("beach-2019.jpg", "beach"), Some(NameMatch::Prefix));
        assert_eq!(grade("2019-beach.jpg", "beach"), Some(NameMatch::WordStart));
        assert_eq!(grade("my beach.png", "beach"), Some(NameMatch::WordStart));
        assert_eq!(grade("img_4031.jpg", "403"), Some(NameMatch::WordStart));
        assert_eq!(grade("img4031.jpg", "403"), Some(NameMatch::Contains));
        assert_eq!(grade("seabeach.jpg", "beach"), Some(NameMatch::Contains));
        // A later word start beats an earlier match inside a word.
        assert_eq!(
            grade("seabeach_beach.jpg", "beach"),
            Some(NameMatch::WordStart)
        );
        assert_eq!(grade("dog.jpg", "cat"), None);
        assert!(NameMatch::WordStart.is_strong() && !NameMatch::Contains.is_strong());
    }

    #[test]
    fn parent_keys_stop_at_the_filesystem_root() {
        assert_eq!(parent_key(b"/a/b/c.jpg"), Some(&b"/a/b"[..]));
        assert_eq!(parent_key(b"/a"), None);
    }
}
