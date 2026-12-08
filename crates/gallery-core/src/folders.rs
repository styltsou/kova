//! Explicit folder actions. Names never overwrite, flattening lifts exactly one level, and
//! every completed move is retained in a receipt even if a later step fails.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use crate::error::{CoreError, CoreResult};
use crate::trash::{TrashReceipt, restore, trash_validated};

const MAX_CHILDREN: usize = 100_000;

fn refused(message: &str) -> CoreError {
    CoreError::MoveFailed(message.into())
}

fn failure(error: io::Error) -> CoreError {
    refused(match error.kind() {
        io::ErrorKind::AlreadyExists => {
            "A file or folder with that name already exists. Nothing was overwritten."
        }
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => {
            "Kova does not have permission to change that folder."
        }
        io::ErrorKind::NotFound => "The folder or one of its items no longer exists.",
        io::ErrorKind::CrossesDevices => {
            "An item is on another filesystem and cannot be lifted out of this folder."
        }
        _ => "The folder operation could not be completed safely.",
    })
}

/// A real directory, with its parent resolved, but no final symlink followed.
pub fn validate_folder(path: &Path) -> CoreResult<PathBuf> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(refused(
            "Choose an absolute folder path without parent traversal.",
        ));
    }
    // Remove trailing separators/dots before lstat, which would otherwise follow a final link.
    let path: PathBuf = path.components().collect();
    if !fs::symlink_metadata(&path)?.file_type().is_dir() {
        return Err(refused(
            "Choose a real folder, not a file or symbolic link.",
        ));
    }
    let canonical = path.canonicalize()?;
    Ok(canonical)
}

fn actionable_folder(path: &Path) -> CoreResult<PathBuf> {
    let path = validate_folder(path)?;
    if path.parent().is_none() {
        return Err(refused("The filesystem root cannot be changed."));
    }
    Ok(path)
}

fn name_in(parent: &Path, name: &str) -> CoreResult<PathBuf> {
    let mut parts = Path::new(name).components();
    if name.is_empty()
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
        || !matches!(parts.next(), Some(Component::Normal(_)))
        || parts.next().is_some()
    {
        return Err(refused(
            "Enter a folder name without slashes or control characters.",
        ));
    }
    Ok(parent.join(name))
}

fn require_free(path: &Path) -> CoreResult<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(failure(e)),
        Ok(_) => Err(refused(
            "A file or folder with that name already exists. Nothing was overwritten.",
        )),
    }
}

/// Ensure that a directory in a recorded path has not become a symlink since the operation.
fn unchanged_parent(path: &Path) -> CoreResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| refused("The parent folder is unavailable."))?;
    if parent.canonicalize()? != parent {
        return Err(refused("The parent folder changed. Refresh and try again."));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
    #[cfg(not(unix))]
    created: Option<std::time::SystemTime>,
}

impl Identity {
    fn read(path: &Path) -> CoreResult<Self> {
        let metadata = fs::symlink_metadata(path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Ok(Self {
                device: metadata.dev(),
                inode: metadata.ino(),
            })
        }
        #[cfg(not(unix))]
        {
            Ok(Self {
                created: metadata.created().ok(),
            })
        }
    }

    fn check(&self, path: &Path) -> CoreResult<()> {
        if Self::read(path)? != *self {
            return Err(refused(
                "An item has been replaced since this action. Nothing was overwritten.",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderMove {
    pub from: PathBuf,
    pub to: PathBuf,
    identity: Identity,
}

impl FolderMove {
    fn apply(&self) -> CoreResult<()> {
        unchanged_parent(&self.from)?;
        unchanged_parent(&self.to)?;
        self.identity.check(&self.from)?;
        rename_no_replace(&self.from, &self.to).map_err(failure)?;
        crate::save::sync_directory(&self.from);
        crate::save::sync_directory(&self.to);
        Ok(())
    }

    fn undo(&self) -> CoreResult<()> {
        unchanged_parent(&self.from)?;
        unchanged_parent(&self.to)?;
        self.identity.check(&self.to)?;
        rename_no_replace(&self.to, &self.from).map_err(failure)?;
        crate::save::sync_directory(&self.to);
        crate::save::sync_directory(&self.from);
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub enum FolderReceipt {
    Renamed(FolderMove),
    Flattened {
        folder: PathBuf,
        identity: Identity,
        moves: Vec<FolderMove>,
        trashed: Option<TrashReceipt>,
    },
}

impl FolderReceipt {
    pub fn moves(&self) -> Vec<(PathBuf, PathBuf)> {
        match self {
            Self::Renamed(m) => vec![(m.from.clone(), m.to.clone())],
            Self::Flattened { moves, .. } => moves
                .iter()
                .map(|m| (m.from.clone(), m.to.clone()))
                .collect(),
        }
    }

    pub fn affected_paths(&self) -> Vec<PathBuf> {
        let mut paths: Vec<_> = self.moves().into_iter().flat_map(|(a, b)| [a, b]).collect();
        if let Self::Flattened { folder, .. } = self {
            paths.push(folder.clone());
        }
        paths
    }

    /// Progress is retained on failure, so an undo interrupted by a conflict can be retried.
    pub fn undo(&mut self) -> CoreResult<PathBuf> {
        match self {
            Self::Renamed(m) => {
                m.undo()?;
                Ok(m.from.clone())
            }
            Self::Flattened {
                folder,
                identity,
                moves,
                trashed,
            } => {
                unchanged_parent(folder)?;
                if let Some(receipt) = trashed.as_ref() {
                    restore(receipt)?;
                    *trashed = None;
                    *identity = Identity::read(folder)?;
                }
                identity.check(folder)?;
                // Preflight before moving anything back. The syscall still guards later races.
                for m in moves.iter() {
                    require_free(&m.from)?;
                    m.identity.check(&m.to)?;
                }
                while let Some(m) = moves.last() {
                    m.undo()?;
                    moves.pop();
                }
                Ok(folder.clone())
            }
        }
    }
}

#[derive(Debug)]
pub struct FolderChange {
    pub path: PathBuf,
    pub receipt: FolderReceipt,
    pub warning: Option<String>,
}

pub struct FlattenPlan {
    pub items: usize,
    pub conflicts: usize,
    pub parent: PathBuf,
}

fn children(folder: &Path) -> CoreResult<Vec<FolderMove>> {
    let parent = folder
        .parent()
        .ok_or_else(|| refused("The filesystem root cannot be flattened."))?;
    let mut moves = Vec::new();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if moves.len() == MAX_CHILDREN {
            return Err(refused(
                "This folder has too many direct items to flatten in one action.",
            ));
        }
        moves.push(FolderMove {
            from: entry.path(),
            to: parent.join(entry.file_name()),
            identity: Identity::read(&entry.path())?,
        });
    }
    moves.sort_by(|a, b| a.from.cmp(&b.from));
    Ok(moves)
}

pub fn plan_flatten(path: &Path) -> CoreResult<FlattenPlan> {
    let folder = actionable_folder(path)?;
    let moves = children(&folder)?;
    let mut conflicts = 0;
    for m in &moves {
        match fs::symlink_metadata(&m.to) {
            Ok(_) => conflicts += 1,
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(failure(e)),
        }
    }
    Ok(FlattenPlan {
        items: moves.len(),
        conflicts,
        parent: folder
            .parent()
            .ok_or_else(|| refused("No parent folder."))?
            .to_path_buf(),
    })
}

pub fn create_folder(parent: &Path, name: &str) -> CoreResult<PathBuf> {
    let parent = validate_folder(parent)?;
    let path = name_in(&parent, name)?;
    fs::create_dir(&path).map_err(failure)?;
    Ok(path)
}

pub fn rename_folder(path: &Path, name: &str) -> CoreResult<FolderChange> {
    let from = actionable_folder(path)?;
    let parent = from.parent().ok_or_else(|| refused("No parent folder."))?;
    let to = name_in(parent, name)?;
    require_free(&to)?;
    let moved = FolderMove {
        identity: Identity::read(&from)?,
        from,
        to: to.clone(),
    };
    moved.apply()?;
    Ok(FolderChange {
        path: to,
        receipt: FolderReceipt::Renamed(moved),
        warning: None,
    })
}

/// Rename a supported photo or video in place, keeping its original extension.
pub fn rename_media(path: &Path, name: &str) -> CoreResult<FolderChange> {
    let from = crate::trash::validate(path)?;
    let parent = from.parent().ok_or_else(|| refused("No parent folder."))?;
    let extension = from
        .extension()
        .ok_or_else(|| refused("The file has no extension."))?;
    let mut filename = std::ffi::OsString::from(name);
    filename.push(".");
    filename.push(extension);
    // Validate the stem independently, including path separators and traversal.
    name_in(parent, name)?;
    let to = parent.join(filename);
    require_free(&to)?;
    let moved = FolderMove {
        identity: Identity::read(&from)?,
        from,
        to: to.clone(),
    };
    moved.apply()?;
    Ok(FolderChange {
        path: to,
        receipt: FolderReceipt::Renamed(moved),
        warning: None,
    })
}

pub fn trash_folder(path: &Path) -> CoreResult<TrashReceipt> {
    trash_validated(actionable_folder(path)?)
}

pub fn flatten_folder(path: &Path) -> CoreResult<FolderChange> {
    flatten_with(path, |m| m.apply())
}

fn flatten_with(
    path: &Path,
    mut apply: impl FnMut(&FolderMove) -> CoreResult<()>,
) -> CoreResult<FolderChange> {
    let folder = actionable_folder(path)?;
    let identity = Identity::read(&folder)?;
    let planned = children(&folder)?;
    // Refuse the whole plan on any known collision, including dangling symlinks and empty dirs.
    for m in &planned {
        require_free(&m.to)?;
    }
    let mut moved = Vec::new();
    let mut warning = None;
    for m in planned {
        if let Err(error) = identity.check(&folder).and_then(|()| apply(&m)) {
            if moved.is_empty() {
                return Err(error);
            }
            warning = Some(format!(
                "Flatten stopped before moving every item. {} Use Undo to put the moved items back.",
                error.user_message()
            ));
            break;
        }
        moved.push(m);
    }
    let mut trashed = None;
    if warning.is_none() {
        // Never discard a newly arrived item: a nonempty source stays in place.
        let empty = fs::read_dir(&folder)
            .and_then(|mut entries| entries.next().transpose())
            .map(|entry| entry.is_none());
        match empty {
            Ok(true) => match trash_folder(&folder) {
                Ok(receipt) => trashed = Some(receipt),
                Err(_) => warning = Some("The items were moved, but the original folder could not be moved to Trash. Use Undo to put the items back.".into()),
            },
            _ => warning = Some("The folder changed while flattening. It was kept in place; use Undo to put the moved items back.".into()),
        }
    }
    Ok(FolderChange {
        path: folder.clone(),
        receipt: FolderReceipt::Flattened {
            folder,
            identity,
            moves: moved,
            trashed,
        },
        warning,
    })
}

/// Atomic no-overwrite rename. A check followed by std::fs::rename can overwrite a racing item.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: both paths are live, NUL-terminated strings. NOREPLACE includes directories/links.
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_os = "macos")]
fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::ffi::{CString, c_char, c_int, c_uint};
    use std::os::unix::ffi::OsStrExt;
    unsafe extern "C" {
        fn renamex_np(from: *const c_char, to: *const c_char, flags: c_uint) -> c_int;
    }
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: valid NUL-terminated paths; RENAME_EXCL (0x4) refuses an existing destination.
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), 0x4) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_os = "windows")]
fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    let from: Vec<u16> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: live NUL-terminated UTF-16 paths; flags=0 forbids replacement and cross-volume copy.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(any(
    all(target_os = "linux", target_env = "gnu"),
    target_os = "macos",
    target_os = "windows"
)))]
fn rename_no_replace(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "atomic no-overwrite rename is unavailable",
    ))
}

#[cfg(test)]
mod tests;
