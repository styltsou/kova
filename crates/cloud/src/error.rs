//! Errors from cloud accounts. Messages are written for the user: they never contain tokens,
//! codes or full URLs.

use std::fmt;

pub type CloudResult<T> = Result<T, CloudError>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloudError {
    /// The user cancelled the sign-in in Kova.
    Cancelled,
    /// The browser never came back within the sign-in time limit.
    TimedOut,
    /// The user declined access on the provider's page.
    Denied,
    /// This build has no app key for the provider.
    NotConfigured,
    /// Every redirect port Kova registered with the provider is in use.
    PortsBusy,
    /// The browser could not be opened.
    Browser,
    /// The callback did not match this sign-in (wrong `state`, missing code).
    InvalidCallback,
    /// No system keyring is available, or it refused the request.
    Keyring(String),
    /// The network or the provider could not be reached.
    Network(String),
    /// The provider no longer accepts the saved sign-in: the user must connect again.
    SignedOut,
    /// The provider answered with something Kova did not expect.
    Provider(String),
    /// No account with this id.
    UnknownAccount,
    /// Reading or writing Kova's own account list failed.
    Storage(String),
}

impl CloudError {
    /// A stable code for the UI.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::TimedOut => "timed_out",
            Self::Denied => "denied",
            Self::NotConfigured => "not_configured",
            Self::PortsBusy => "ports_busy",
            Self::Browser => "browser",
            Self::InvalidCallback => "invalid_callback",
            Self::Keyring(_) => "keyring",
            Self::Network(_) => "network",
            Self::SignedOut => "signed_out",
            Self::Provider(_) => "provider",
            Self::UnknownAccount => "not_found",
            Self::Storage(_) => "io",
        }
    }

    pub fn user_message(&self) -> String {
        match self {
            Self::Cancelled => "Sign-in was cancelled.".into(),
            Self::TimedOut => "Sign-in took too long. Try again.".into(),
            Self::Denied => "Access wasn't allowed.".into(),
            Self::NotConfigured => "This build of Kova has no Dropbox app key.".into(),
            Self::PortsBusy => {
                "Kova couldn't receive the sign-in: its ports are in use by another app.".into()
            }
            Self::Browser => "Kova couldn't open your web browser.".into(),
            Self::InvalidCallback => "The sign-in reply didn't match. Try again.".into(),
            Self::Keyring(detail) => format!("The system keyring isn't available ({detail})."),
            Self::Network(detail) => format!("Couldn't reach the service ({detail})."),
            Self::SignedOut => "The sign-in has expired or was revoked. Connect again.".into(),
            Self::Provider(detail) => format!("The service answered unexpectedly ({detail})."),
            Self::UnknownAccount => "That account isn't connected.".into(),
            Self::Storage(detail) => format!("Couldn't save the account list ({detail})."),
        }
    }
}

impl fmt::Display for CloudError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.user_message())
    }
}

impl std::error::Error for CloudError {}
