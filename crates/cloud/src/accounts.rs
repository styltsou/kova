//! Kova's list of connected accounts. Only non-secret data: the tokens are in the keyring.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{CloudError, CloudResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderKind {
    Dropbox,
}

impl ProviderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dropbox => "dropbox",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRecord {
    /// `<provider>:<provider account id>`. Also the keyring key.
    pub id: String,
    pub provider: ProviderKind,
    pub display_name: String,
    pub email: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct AccountsFile {
    version: u32,
    accounts: Vec<AccountRecord>,
}

const FILE_NAME: &str = "accounts.json";
const VERSION: u32 = 1;

/// `accounts.json` in Kova's cloud config folder.
pub struct AccountList {
    path: PathBuf,
}

impl AccountList {
    pub fn new(dir: &Path) -> Self {
        Self {
            path: dir.join(FILE_NAME),
        }
    }

    /// A missing file is an empty list. A damaged one is too: it holds nothing that cannot be
    /// rebuilt by connecting again, and the tokens are not in it.
    pub fn load(&self) -> Vec<AccountRecord> {
        fs::read(&self.path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<AccountsFile>(&bytes).ok())
            .filter(|file| file.version == VERSION)
            .map(|file| file.accounts)
            .unwrap_or_default()
    }

    /// Write through a temporary file and a rename, so a crash never leaves half a file.
    pub fn save(&self, accounts: &[AccountRecord]) -> CloudResult<()> {
        let dir = self
            .path
            .parent()
            .ok_or_else(|| CloudError::Storage("no folder".into()))?;
        fs::create_dir_all(dir).map_err(storage)?;
        let file = AccountsFile {
            version: VERSION,
            accounts: accounts.to_vec(),
        };
        let bytes = serde_json::to_vec_pretty(&file).map_err(storage)?;
        let temp = self.path.with_extension("json.tmp");
        let mut out = fs::File::create(&temp).map_err(storage)?;
        out.write_all(&bytes).map_err(storage)?;
        out.sync_all().map_err(storage)?;
        fs::rename(&temp, &self.path).map_err(storage)
    }

    /// Add or replace the account with the same id.
    pub fn upsert(&self, record: AccountRecord) -> CloudResult<()> {
        let mut accounts = self.load();
        match accounts
            .iter_mut()
            .find(|existing| existing.id == record.id)
        {
            Some(existing) => *existing = record,
            None => accounts.push(record),
        }
        self.save(&accounts)
    }

    pub fn remove(&self, id: &str) -> CloudResult<()> {
        let mut accounts = self.load();
        accounts.retain(|account| account.id != id);
        self.save(&accounts)
    }
}

fn storage(error: impl std::fmt::Display) -> CloudError {
    CloudError::Storage(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str, name: &str) -> AccountRecord {
        AccountRecord {
            id: id.into(),
            provider: ProviderKind::Dropbox,
            display_name: name.into(),
            email: format!("{name}@example.test"),
        }
    }

    #[test]
    fn missing_or_damaged_files_are_empty() {
        let dir = tempfile::tempdir().unwrap();
        let list = AccountList::new(dir.path());
        assert!(list.load().is_empty());
        fs::write(dir.path().join(FILE_NAME), b"{not json").unwrap();
        assert!(list.load().is_empty());
    }

    #[test]
    fn upsert_replaces_by_id_and_remove_deletes() {
        let dir = tempfile::tempdir().unwrap();
        let list = AccountList::new(&dir.path().join("cloud"));
        list.upsert(record("dropbox:a", "ann")).unwrap();
        list.upsert(record("dropbox:b", "bo")).unwrap();
        list.upsert(record("dropbox:a", "anna")).unwrap();
        let accounts = list.load();
        assert_eq!(accounts.len(), 2);
        assert_eq!(accounts[0].display_name, "anna");
        list.remove("dropbox:a").unwrap();
        assert_eq!(list.load(), vec![record("dropbox:b", "bo")]);
        assert!(!dir.path().join("cloud/accounts.json.tmp").exists());
    }

    #[test]
    fn the_file_holds_no_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let list = AccountList::new(dir.path());
        list.upsert(record("dropbox:a", "ann")).unwrap();
        let text = fs::read_to_string(dir.path().join(FILE_NAME)).unwrap();
        assert!(!text.to_lowercase().contains("token"));
    }
}
