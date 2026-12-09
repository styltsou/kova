//! A record of file operations that can be undone, addressed by opaque tokens.
//!
//! The frontend never names a file to restore. It is handed a token when something is trashed or
//! replaced, and can only ask Rust to undo *that* token. A token Rust did not issue, or one that
//! was already used, does nothing. This is what keeps a compromised or buggy caller from using
//! "restore" to move arbitrary Trash entries or overwrite files.

use std::collections::{HashMap, VecDeque};
use std::hash::{BuildHasher, Hasher, RandomState};
use std::path::PathBuf;
use std::sync::Mutex;

use crate::copy::{CopyReceipt, revert_copy};
use crate::error::{CoreError, CoreResult};
use crate::folders::FolderReceipt;
use crate::relocate::{MoveReceipt, revert_move};
use crate::save::revert_replace;
use crate::trash::{TrashReceipt, restore};

/// Oldest entries are forgotten beyond this many.
const MAX_ENTRIES: usize = 200;

#[derive(Debug, Clone)]
enum Entry {
    Trashed(TrashReceipt),
    Replaced {
        edited: PathBuf,
        original: TrashReceipt,
    },
    Moved(MoveReceipt),
    /// A copy made by paste or duplicate: undoing it moves the copy to the Trash.
    Copied(CopyReceipt),
    Folder(FolderReceipt),
}

#[derive(Default)]
struct Inner {
    entries: HashMap<String, Entry>,
    order: VecDeque<String>,
    counter: u64,
}

pub struct RecoveryLedger {
    inner: Mutex<Inner>,
    random: RandomState,
}

impl Default for RecoveryLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl RecoveryLedger {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
            random: RandomState::new(),
        }
    }

    fn insert(&self, entry: Entry) -> String {
        let mut inner = self.inner.lock().expect("ledger lock");
        inner.counter += 1;
        let mut hasher = self.random.build_hasher();
        hasher.write_u64(inner.counter);
        let token = format!("{:016x}{:016x}", inner.counter, hasher.finish());

        inner.entries.insert(token.clone(), entry);
        inner.order.push_back(token.clone());
        while inner.order.len() > MAX_ENTRIES {
            if let Some(oldest) = inner.order.pop_front() {
                inner.entries.remove(&oldest);
            }
        }
        token
    }

    /// Record a trashed file and return the token that can undo it.
    pub fn record_trash(&self, receipt: TrashReceipt) -> String {
        self.insert(Entry::Trashed(receipt))
    }

    /// Record a replaced file (`edited` is now at the original path; `original` is in the Trash).
    pub fn record_replace(&self, edited: PathBuf, original: TrashReceipt) -> String {
        self.insert(Entry::Replaced { edited, original })
    }

    /// Record a file moved to another folder.
    pub fn record_move(&self, receipt: MoveReceipt) -> String {
        self.insert(Entry::Moved(receipt))
    }

    /// Record a copy that was made.
    pub fn record_copy(&self, receipt: CopyReceipt) -> String {
        self.insert(Entry::Copied(receipt))
    }

    pub fn record_folder(&self, receipt: FolderReceipt) -> String {
        self.insert(Entry::Folder(receipt))
    }

    pub fn folder_moves(&self, token: &str) -> Vec<(PathBuf, PathBuf)> {
        match self.inner.lock().expect("ledger lock").entries.get(token) {
            Some(Entry::Folder(receipt)) => receipt.moves(),
            _ => Vec::new(),
        }
    }

    pub fn affected_paths(&self, token: &str) -> Vec<PathBuf> {
        match self.inner.lock().expect("ledger lock").entries.get(token) {
            Some(Entry::Folder(receipt)) => receipt.affected_paths(),
            Some(Entry::Trashed(receipt)) => vec![receipt.original_path.clone()],
            Some(Entry::Copied(receipt)) => vec![receipt.to.clone()],
            _ => Vec::new(),
        }
    }

    /// Where `token`'s file is now, when the token undoes a move. Undoing empties that path.
    pub fn moved_to(&self, token: &str) -> Option<PathBuf> {
        match self.inner.lock().ok()?.entries.get(token) {
            Some(Entry::Moved(receipt)) => Some(receipt.to.clone()),
            _ => None,
        }
    }

    /// Whether `token` is known (issued by this ledger and not yet used).
    pub fn contains(&self, token: &str) -> bool {
        self.inner
            .lock()
            .is_ok_and(|inner| inner.entries.contains_key(token))
    }

    /// Undo one operation. Returns the path that was restored. The entry is consumed only on
    /// success, so a failure (for example a name collision) can be retried.
    pub fn undo(&self, token: &str) -> CoreResult<PathBuf> {
        // Serialize undo operations. Folder receipts retain progress if a later move fails.
        let mut inner = self.inner.lock().expect("ledger lock");
        let entry = inner.entries.get_mut(token).ok_or_else(|| {
            CoreError::RestoreFailed("That action can no longer be undone.".into())
        })?;

        let restored = match entry {
            Entry::Trashed(receipt) => restore(receipt).map(|()| receipt.original_path.clone()),
            Entry::Replaced { edited, original } => {
                revert_replace(edited, original).map(|()| original.original_path.clone())
            }
            Entry::Moved(receipt) => revert_move(receipt).map(|()| receipt.from.clone()),
            // The path that was taken away; nothing is restored.
            Entry::Copied(receipt) => revert_copy(receipt).map(|()| receipt.to.clone()),
            Entry::Folder(receipt) => receipt.undo(),
        }?;

        inner.entries.remove(token);
        inner.order.retain(|known| known != token);
        Ok(restored)
    }
}
