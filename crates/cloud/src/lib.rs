//! Kova's connection to the user's own cloud storage accounts.
//!
//! T1 of `docs/proposals/cloud/cloud-storage.md`: signing in to Dropbox through the browser
//! (OAuth 2 with PKCE and a loopback redirect), keeping the refresh token in the system keyring,
//! and disconnecting. Browsing comes in later tasks.
//!
//! Tauri-independent. Tokens never leave this crate except as the `Authorization` header of a
//! request to the provider.

mod accounts;
pub mod dropbox;
mod error;
mod loopback;
mod pkce;
mod provider;
mod secrets;
mod service;

pub use accounts::{AccountRecord, ProviderKind};
pub use error::{CloudError, CloudResult};
pub use provider::OAuthProvider;
pub use secrets::{KeyringStore, MemoryStore, SecretStore};
pub use service::{CloudService, DisconnectOutcome, SIGN_IN_TIMEOUT};

/// The keyring service name every Kova secret is stored under.
pub const KEYRING_SERVICE: &str = "Kova";
