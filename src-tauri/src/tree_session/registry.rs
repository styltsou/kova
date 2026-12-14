//! The one session slot, its id reservation, and resolving a root path.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use gallery_core::CoreError;

use super::TreeSession;

pub fn non_utf8_root() -> CoreError {
    CoreError::InvalidPath("folder path is not UTF-8".into())
}

/// Canonicalize a requested root and check that it can be named to the frontend.
pub fn resolve_root(path: &Path) -> Result<(PathBuf, String), CoreError> {
    let root = gallery_core::scan::canonicalize_directory(path)?;
    let name = root.to_str().ok_or_else(non_utf8_root)?.to_owned();
    Ok((root, name))
}

#[derive(Default)]
struct Slot {
    current: Option<TreeSession>,
    /// Session ids up to this one were closed and must not be installed any more.
    closed_up_to: u64,
}

/// Holds the only tree session. Ids are reserved when `open_tree` begins, so a slow open that
/// was overtaken by a newer open or a close is discarded.
#[derive(Default)]
pub struct TreeSessions {
    slot: Mutex<Slot>,
    reserved: AtomicU64,
}

impl TreeSessions {
    pub fn reserve(&self) -> u64 {
        self.reserved.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// The newest id handed out; unchanged means no tree was opened in the meantime.
    pub fn newest(&self) -> u64 {
        self.reserved.load(Ordering::SeqCst)
    }

    /// Make `session` current, cancelling the previous one. A superseded session is cancelled
    /// instead and `false` returned.
    pub fn install(&self, session: TreeSession) -> bool {
        let Ok(mut slot) = self.slot.lock() else {
            session.cancel();
            return false;
        };
        let current = slot.current.as_ref().map_or(0, |current| current.id);
        if session.id <= slot.closed_up_to.max(current) {
            session.cancel();
            return false;
        }
        if let Some(old) = slot.current.replace(session) {
            old.cancel();
        }
        true
    }

    pub fn get(&self, id: u64) -> Option<TreeSession> {
        let slot = self.slot.lock().ok()?;
        slot.current.clone().filter(|current| current.id == id)
    }

    /// Cancel and drop session `id`. Unknown ids are ignored.
    pub fn close(&self, id: u64) {
        if let Ok(mut slot) = self.slot.lock()
            && slot
                .current
                .as_ref()
                .is_some_and(|current| current.id == id)
            && let Some(old) = slot.current.take()
        {
            old.cancel();
        }
    }

    /// Close the current session and discard any open still in flight.
    pub fn close_all(&self) {
        if let Ok(mut slot) = self.slot.lock() {
            slot.closed_up_to = self.newest();
            if let Some(old) = slot.current.take() {
                old.cancel();
            }
        }
    }
}
