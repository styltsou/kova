//! Where refresh tokens are kept: the system keyring, never a plain file.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::error::{CloudError, CloudResult};

/// Secrets by key. The key is the account id (`dropbox:dbid:…`); the value is a refresh token.
pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> CloudResult<Option<String>>;
    fn set(&self, key: &str, secret: &str) -> CloudResult<()>;
    /// Deleting a missing secret is not an error.
    fn delete(&self, key: &str) -> CloudResult<()>;
}

/// The system keyring: Secret Service (GNOME Keyring, KWallet) on Linux, Credential Manager on
/// Windows, Keychain on macOS.
pub struct KeyringStore {
    service: String,
}

impl KeyringStore {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    fn entry(&self, key: &str) -> CloudResult<keyring::Entry> {
        keyring::Entry::new(&self.service, key).map_err(keyring_error)
    }
}

fn keyring_error(error: keyring::Error) -> CloudError {
    let detail = match error {
        keyring::Error::NoDefaultStore | keyring::Error::NoStorageAccess(_) => {
            "no keyring service is running"
        }
        keyring::Error::PlatformFailure(_) => "the keyring refused the request",
        _ => "keyring error",
    };
    CloudError::Keyring(detail.into())
}

impl SecretStore for KeyringStore {
    fn get(&self, key: &str) -> CloudResult<Option<String>> {
        match self.entry(key)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(keyring_error(error)),
        }
    }

    fn set(&self, key: &str, secret: &str) -> CloudResult<()> {
        self.entry(key)?.set_password(secret).map_err(keyring_error)
    }

    fn delete(&self, key: &str) -> CloudResult<()> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(keyring_error(error)),
        }
    }
}

/// In memory, for tests.
#[derive(Default)]
pub struct MemoryStore {
    secrets: Mutex<HashMap<String, String>>,
}

impl SecretStore for MemoryStore {
    fn get(&self, key: &str) -> CloudResult<Option<String>> {
        Ok(self.secrets.lock().unwrap().get(key).cloned())
    }

    fn set(&self, key: &str, secret: &str) -> CloudResult<()> {
        self.secrets
            .lock()
            .unwrap()
            .insert(key.to_owned(), secret.to_owned());
        Ok(())
    }

    fn delete(&self, key: &str) -> CloudResult<()> {
        self.secrets.lock().unwrap().remove(key);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Uses the real system keyring, so it needs a desktop session:
    /// `cargo test -p cloud -- --ignored system_keyring`.
    #[test]
    #[ignore = "needs a desktop session with a keyring"]
    fn system_keyring_round_trip() {
        let store = KeyringStore::new("Kova test");
        let key = "cloud-test:round-trip";
        store.delete(key).unwrap();
        assert_eq!(store.get(key).unwrap(), None);
        store.set(key, "secret-1").unwrap();
        assert_eq!(store.get(key).unwrap().as_deref(), Some("secret-1"));
        store.set(key, "secret-2").unwrap();
        assert_eq!(store.get(key).unwrap().as_deref(), Some("secret-2"));
        store.delete(key).unwrap();
        assert_eq!(store.get(key).unwrap(), None);
        store.delete(key).unwrap();
    }
}
