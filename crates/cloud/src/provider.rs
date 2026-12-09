//! What a sign-in needs from a provider. Dropbox implements it over HTTPS; tests use a fake.

use crate::accounts::ProviderKind;
use crate::error::CloudResult;

/// Tokens from a finished sign-in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tokens {
    pub access: AccessToken,
    pub refresh: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessToken {
    pub token: String,
    /// Seconds the token is valid for, as the provider said.
    pub expires_in: u64,
}

/// The account as the provider describes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderAccount {
    pub account_id: String,
    pub display_name: String,
    pub email: String,
}

pub trait OAuthProvider: Send + Sync {
    fn kind(&self) -> ProviderKind;
    /// Loopback ports registered with the provider, tried in order.
    fn redirect_ports(&self) -> &[u16];
    /// The path of the registered redirect URI.
    fn redirect_path(&self) -> &'static str;
    fn authorize_url(&self, redirect_uri: &str, challenge: &str, state: &str) -> String;
    fn exchange(&self, code: &str, verifier: &str, redirect_uri: &str) -> CloudResult<Tokens>;
    /// `SignedOut` when the provider no longer accepts the refresh token.
    fn refresh(&self, refresh: &str) -> CloudResult<AccessToken>;
    fn account(&self, access: &str) -> CloudResult<ProviderAccount>;
    /// End the sign-in at the provider, so the token stops working everywhere.
    fn revoke(&self, access: &str) -> CloudResult<()>;
}
