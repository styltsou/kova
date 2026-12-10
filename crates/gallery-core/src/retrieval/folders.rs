//! Searchable folders: the user's consent, kept outside the disposable catalog.
//!
//! A small file in the config directory (`<config>/kova/search-folders`), so clearing the cache can
//! never re-enable or forget a folder. Paths are stored as native bytes:
//!
//! ```text
//! kova-search-folders 1\n
//! <flag><path bytes>\0      flag: b'E'
//! ```
//!
//! Folders could once be paused one by one (flag b'P'). That was dropped on 2026-12-10 in favour of
//! the single pause for all preparation; an old `P` record loads as an active folder.
//!
//! Folders may nest. A folder inside another one is recorded, and reported as already covered, so
//! removing the outer folder keeps the inner one searchable (local-retrieval.md §4).

use std::io::Write;
use std::path::{Path, PathBuf};

use super::pathkey;
use crate::error::{CoreError, CoreResult};

const HEADER: &[u8] = b"kova-search-folders 1\n";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchFolder {
    pub path: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AddOutcome {
    /// Newly searchable. `covers` are already-listed folders inside it.
    Added { path: PathBuf, covers: Vec<PathBuf> },
    /// Recorded, but an enabled folder already covers it.
    AddedCovered { path: PathBuf, covered_by: PathBuf },
    /// Already in the list.
    AlreadyListed { path: PathBuf },
}

#[derive(Debug, Clone)]
pub struct SearchFolders {
    file: PathBuf,
    folders: Vec<SearchFolder>,
}

impl SearchFolders {
    /// `<config>/kova/search-folders`.
    pub fn default_path() -> CoreResult<PathBuf> {
        Ok(dirs::config_dir()
            .ok_or_else(|| CoreError::Internal("no config directory".into()))?
            .join("kova")
            .join("search-folders"))
    }

    /// Read the list; a missing file is an empty list. A damaged file is an error, never silently
    /// replaced, because it records consent.
    pub fn load(file: &Path) -> CoreResult<Self> {
        let bytes = match std::fs::read(file) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        let folders = if bytes.is_empty() {
            Vec::new()
        } else {
            parse(&bytes)?
        };
        Ok(Self {
            file: file.to_owned(),
            folders,
        })
    }

    pub fn list(&self) -> &[SearchFolder] {
        &self.folders
    }

    /// Make a folder searchable. The path is canonicalized and must be a readable directory.
    pub fn add(&mut self, dir: &Path) -> CoreResult<AddOutcome> {
        let path = canonical_dir(dir)?;
        if self.folders.iter().any(|f| f.path == path) {
            return Ok(AddOutcome::AlreadyListed { path });
        }
        let outcome = if let Some(parent) = self.enabled_cover(&path) {
            AddOutcome::AddedCovered {
                covered_by: parent.to_owned(),
                path: path.clone(),
            }
        } else {
            let key = key_of(&path)?;
            let covers = self
                .folders
                .iter()
                .filter(|f| key_of(&f.path).is_ok_and(|k| is_inside(&key, &k)))
                .map(|f| f.path.clone())
                .collect();
            AddOutcome::Added {
                path: path.clone(),
                covers,
            }
        };
        self.folders.push(SearchFolder { path });
        self.save()?;
        Ok(outcome)
    }

    /// Stop searching a folder. Returns false when it was not listed. The caller removes its
    /// catalog rows with `Catalog::remove_root`, keeping whatever another folder still covers.
    pub fn remove(&mut self, dir: &Path) -> CoreResult<bool> {
        let before = self.folders.len();
        self.folders.retain(|f| f.path != dir);
        if self.folders.len() == before {
            return Ok(false);
        }
        self.save()?;
        Ok(true)
    }

    /// The folders to walk: those not inside another listed one, so overlapping folders are
    /// scanned once.
    pub fn active_roots(&self) -> Vec<PathBuf> {
        self.folders
            .iter()
            .filter(|f| self.enabled_cover(&f.path).is_none())
            .map(|f| f.path.clone())
            .collect()
    }

    /// Every listed folder's path: what keeps catalog rows alive.
    pub fn all_paths(&self) -> Vec<PathBuf> {
        self.folders.iter().map(|f| f.path.clone()).collect()
    }

    /// The listed folder strictly containing `path`, if any (the outermost one).
    pub fn enabled_cover(&self, path: &Path) -> Option<&Path> {
        let key = pathkey::key(path)?;
        self.folders
            .iter()
            .filter(|f| key_of(&f.path).is_ok_and(|k| is_inside(&k, &key)))
            .min_by_key(|f| f.path.as_os_str().len())
            .map(|f| f.path.as_path())
    }

    fn save(&self) -> CoreResult<()> {
        let mut bytes = HEADER.to_vec();
        for folder in &self.folders {
            bytes.push(b'E');
            bytes.extend_from_slice(&key_of(&folder.path)?);
            bytes.push(0);
        }
        let parent = self
            .file
            .parent()
            .ok_or_else(|| CoreError::InvalidPath("preferences file has no folder".into()))?;
        std::fs::create_dir_all(parent)?;
        // Write beside the file, then rename over it, so a crash leaves the old or the new list.
        let mut temp_name = self.file.file_name().unwrap_or_default().to_owned();
        temp_name.push(format!(".{}.tmp", std::process::id()));
        let temp = parent.join(temp_name);
        let written = (|| {
            let mut out = std::fs::File::create(&temp)?;
            out.write_all(&bytes)?;
            out.sync_all()?;
            std::fs::rename(&temp, &self.file)
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        Ok(written?)
    }
}

fn parse(bytes: &[u8]) -> CoreResult<Vec<SearchFolder>> {
    let damaged = || CoreError::Internal("search folder list is damaged".into());
    let body = bytes.strip_prefix(HEADER).ok_or_else(damaged)?;
    let mut folders = Vec::new();
    if body.is_empty() {
        return Ok(folders);
    }
    let body = body.strip_suffix(&[0]).ok_or_else(damaged)?;
    for record in body.split(|&b| b == 0) {
        let (&flag, path) = record.split_first().ok_or_else(damaged)?;
        // `P` is a folder paused before per-folder pausing was dropped: it is active now.
        if flag != b'E' && flag != b'P' {
            return Err(damaged());
        }
        if path.is_empty() {
            return Err(damaged());
        }
        folders.push(SearchFolder {
            path: pathkey::path(path),
        });
    }
    Ok(folders)
}

fn canonical_dir(dir: &Path) -> CoreResult<PathBuf> {
    let path = std::fs::canonicalize(dir)
        .map_err(|_| CoreError::NotFound("folder is not available".into()))?;
    if !path.is_dir() {
        return Err(CoreError::InvalidPath("not a folder".into()));
    }
    std::fs::read_dir(&path)
        .map_err(|_| CoreError::PermissionDenied("folder cannot be read".into()))?;
    Ok(path)
}

fn key_of(path: &Path) -> CoreResult<Vec<u8>> {
    pathkey::key(path).ok_or_else(|| CoreError::InvalidPath("path is not representable".into()))
}

/// True when `inner` lies strictly inside folder `outer`.
fn is_inside(outer: &[u8], inner: &[u8]) -> bool {
    pathkey::is_under(&pathkey::dir_prefix(outer), inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_folders_are_recorded_and_reported_as_covered() {
        let home = tempfile::tempdir().unwrap();
        let pictures = home.path().join("Pictures");
        let trips = pictures.join("Trips");
        let sibling = home.path().join("Pictures-old");
        for d in [&trips, &sibling] {
            std::fs::create_dir_all(d).unwrap();
        }
        let file = home.path().join("config/search-folders");
        let mut folders = SearchFolders::load(&file).unwrap();
        assert!(folders.list().is_empty());

        let trips = trips.canonicalize().unwrap();
        let pictures = pictures.canonicalize().unwrap();
        let sibling = sibling.canonicalize().unwrap();
        assert!(
            matches!(folders.add(&trips).unwrap(), AddOutcome::Added { covers, .. } if covers.is_empty())
        );
        assert_eq!(
            folders.add(&pictures).unwrap(),
            AddOutcome::Added {
                path: pictures.clone(),
                covers: vec![trips.clone()]
            }
        );
        assert_eq!(
            folders.add(&trips.join(".")).unwrap(),
            AddOutcome::AlreadyListed {
                path: trips.clone()
            }
        );
        folders.add(&sibling).unwrap();
        assert_eq!(
            folders.active_roots(),
            vec![pictures.clone(), sibling.clone()]
        );

        assert_eq!(folders.all_paths().len(), 3);

        // Survives a reload exactly.
        let reloaded = SearchFolders::load(&file).unwrap();
        assert_eq!(reloaded.list(), folders.list());

        assert!(folders.remove(&pictures).unwrap());
        assert!(!folders.remove(&pictures).unwrap());
        assert_eq!(folders.active_roots(), vec![trips, sibling]);
    }

    #[test]
    fn adding_inside_an_enabled_folder_says_so() {
        let home = tempfile::tempdir().unwrap();
        let inner = home.path().join("a/b");
        std::fs::create_dir_all(&inner).unwrap();
        let mut folders = SearchFolders::load(&home.path().join("prefs")).unwrap();
        let outer = home.path().join("a").canonicalize().unwrap();
        folders.add(&outer).unwrap();
        assert_eq!(
            folders.add(&inner).unwrap(),
            AddOutcome::AddedCovered {
                path: inner.canonicalize().unwrap(),
                covered_by: outer
            }
        );
    }

    #[test]
    fn missing_and_plain_files_are_refused_and_damage_is_reported() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join("prefs");
        let mut folders = SearchFolders::load(&file).unwrap();
        assert!(folders.add(&home.path().join("missing")).is_err());
        std::fs::write(home.path().join("photo.jpg"), b"x").unwrap();
        assert!(folders.add(&home.path().join("photo.jpg")).is_err());
        std::fs::write(&file, b"something else").unwrap();
        assert!(SearchFolders::load(&file).is_err());
    }

    #[test]
    fn a_folder_paused_by_an_older_version_loads_as_active() {
        let home = tempfile::tempdir().unwrap();
        let photos = home.path().join("Photos");
        std::fs::create_dir(&photos).unwrap();
        let photos = photos.canonicalize().unwrap();
        let file = home.path().join("prefs");
        let mut bytes = HEADER.to_vec();
        bytes.push(b'P');
        bytes.extend_from_slice(&key_of(&photos).unwrap());
        bytes.push(0);
        std::fs::write(&file, bytes).unwrap();
        let folders = SearchFolders::load(&file).unwrap();
        assert_eq!(folders.active_roots(), vec![photos]);
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_folder_names_round_trip() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;
        let home = tempfile::tempdir().unwrap();
        let odd = home.path().join(OsStr::from_bytes(b"caf\xe9"));
        if std::fs::create_dir(&odd).is_err() {
            return; // filesystem refuses non-UTF-8 names
        }
        let file = home.path().join("prefs");
        let mut folders = SearchFolders::load(&file).unwrap();
        folders.add(&odd).unwrap();
        let reloaded = SearchFolders::load(&file).unwrap();
        assert_eq!(reloaded.list()[0].path, odd.canonicalize().unwrap());
    }
}
