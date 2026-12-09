//! Dropbox sign-in over HTTPS: OAuth 2 code flow with PKCE, no client secret.
//!
//! Endpoints: <https://www.dropbox.com/developers/documentation/http/documentation>.

use std::time::Duration;

use serde::Deserialize;
use url::Url;

use crate::accounts::ProviderKind;
use crate::error::{CloudError, CloudResult};
use crate::provider::{AccessToken, OAuthProvider, ProviderAccount, Tokens};

const AUTHORIZE_URL: &str = "https://www.dropbox.com/oauth2/authorize";
const TOKEN_URL: &str = "https://api.dropboxapi.com/oauth2/token";
const ACCOUNT_URL: &str = "https://api.dropboxapi.com/2/users/get_current_account";
const REVOKE_URL: &str = "https://api.dropboxapi.com/2/auth/token/revoke";

/// Read-only: the account's name and email, folder listings, thumbnails and downloads.
pub const SCOPES: &str = "account_info.read files.metadata.read files.content.read";

/// The redirect URIs registered in the Dropbox App Console, one per port:
/// `http://127.0.0.1:47811/dropbox`, `…:47812/dropbox`, `…:47813/dropbox`.
pub const REDIRECT_PORTS: [u16; 3] = [47811, 47812, 47813];
pub const REDIRECT_PATH: &str = "/dropbox";

pub struct Dropbox {
    app_key: String,
    agent: ureq::Agent,
}

impl Dropbox {
    pub fn new(app_key: impl Into<String>) -> Self {
        let config = ureq::Agent::config_builder()
            .https_only(true)
            .max_redirects(0)
            .http_status_as_error(false)
            .user_agent(concat!("Kova/", env!("CARGO_PKG_VERSION")))
            .timeout_global(Some(Duration::from_secs(30)))
            .build();
        Self {
            app_key: app_key.into(),
            agent: ureq::Agent::new_with_config(config),
        }
    }

    fn token_request(&self, form: &[(&str, &str)]) -> CloudResult<(u16, String)> {
        let mut response = self
            .agent
            .post(TOKEN_URL)
            .send_form(form.iter().copied())
            .map_err(network)?;
        let status = response.status().as_u16();
        let body = response.body_mut().read_to_string().map_err(network)?;
        Ok((status, body))
    }

    /// An RPC endpoint without arguments: Dropbox wants a JSON `null` body.
    fn rpc(&self, url: &str, access: &str) -> CloudResult<(u16, String)> {
        let mut response = self
            .agent
            .post(url)
            .header("Authorization", format!("Bearer {access}"))
            .header("Content-Type", "application/json")
            .send("null")
            .map_err(network)?;
        let status = response.status().as_u16();
        let body = response.body_mut().read_to_string().map_err(network)?;
        Ok((status, body))
    }
}

impl OAuthProvider for Dropbox {
    fn kind(&self) -> ProviderKind {
        ProviderKind::Dropbox
    }

    fn redirect_ports(&self) -> &[u16] {
        &REDIRECT_PORTS
    }

    fn redirect_path(&self) -> &'static str {
        REDIRECT_PATH
    }

    fn authorize_url(&self, redirect_uri: &str, challenge: &str, state: &str) -> String {
        authorize_url(&self.app_key, redirect_uri, challenge, state)
    }

    fn exchange(&self, code: &str, verifier: &str, redirect_uri: &str) -> CloudResult<Tokens> {
        let (status, body) = self.token_request(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", verifier),
            ("client_id", &self.app_key),
            ("redirect_uri", redirect_uri),
        ])?;
        parse_exchange(status, &body)
    }

    fn refresh(&self, refresh: &str) -> CloudResult<AccessToken> {
        let (status, body) = self.token_request(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
            ("client_id", &self.app_key),
        ])?;
        parse_refresh(status, &body)
    }

    fn account(&self, access: &str) -> CloudResult<ProviderAccount> {
        let (status, body) = self.rpc(ACCOUNT_URL, access)?;
        parse_account(status, &body)
    }

    fn revoke(&self, access: &str) -> CloudResult<()> {
        let (status, _) = self.rpc(REVOKE_URL, access)?;
        match status {
            200 | 401 => Ok(()), // 401: already revoked or expired.
            other => Err(status_error(other)),
        }
    }
}

pub fn authorize_url(app_key: &str, redirect_uri: &str, challenge: &str, state: &str) -> String {
    let mut url = Url::parse(AUTHORIZE_URL).expect("constant URL");
    url.query_pairs_mut()
        .append_pair("client_id", app_key)
        .append_pair("response_type", "code")
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256")
        // A refresh token, so the user signs in once, not every four hours.
        .append_pair("token_access_type", "offline")
        .append_pair("scope", SCOPES)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("state", state);
    url.into()
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct OAuthError {
    error: String,
}

#[derive(Deserialize)]
struct AccountResponse {
    account_id: String,
    name: AccountName,
    email: String,
}

#[derive(Deserialize)]
struct AccountName {
    display_name: String,
}

fn parse_token(status: u16, body: &str) -> CloudResult<TokenResponse> {
    if status == 200 {
        return serde_json::from_str(body).map_err(|_| CloudError::Provider("token reply".into()));
    }
    let error = serde_json::from_str::<OAuthError>(body)
        .map(|e| e.error)
        .unwrap_or_default();
    Err(match error.as_str() {
        "invalid_grant" => CloudError::SignedOut,
        "" => status_error(status),
        other => CloudError::Provider(other.to_owned()),
    })
}

pub(crate) fn parse_exchange(status: u16, body: &str) -> CloudResult<Tokens> {
    let reply = parse_token(status, body).map_err(|error| match error {
        // A code that expired or was used already: the sign-in has to start over.
        CloudError::SignedOut => CloudError::InvalidCallback,
        other => other,
    })?;
    let refresh = reply
        .refresh_token
        .ok_or_else(|| CloudError::Provider("no refresh token".into()))?;
    Ok(Tokens {
        access: AccessToken {
            token: reply.access_token,
            expires_in: reply.expires_in,
        },
        refresh,
    })
}

pub(crate) fn parse_refresh(status: u16, body: &str) -> CloudResult<AccessToken> {
    let reply = parse_token(status, body)?;
    Ok(AccessToken {
        token: reply.access_token,
        expires_in: reply.expires_in,
    })
}

pub(crate) fn parse_account(status: u16, body: &str) -> CloudResult<ProviderAccount> {
    if status != 200 {
        return Err(status_error(status));
    }
    let reply: AccountResponse =
        serde_json::from_str(body).map_err(|_| CloudError::Provider("account reply".into()))?;
    Ok(ProviderAccount {
        account_id: reply.account_id,
        display_name: reply.name.display_name,
        email: reply.email,
    })
}

fn status_error(status: u16) -> CloudError {
    match status {
        401 => CloudError::SignedOut,
        429 => CloudError::Network("too many requests, try again shortly".into()),
        500..=599 => CloudError::Network("the service is having problems".into()),
        other => CloudError::Provider(format!("HTTP {other}")),
    }
}

/// Short words only: transport errors can carry URLs.
fn network(error: ureq::Error) -> CloudError {
    let detail = match error {
        ureq::Error::Timeout(_) => "timed out",
        ureq::Error::HostNotFound | ureq::Error::Io(_) | ureq::Error::ConnectionFailed => {
            "no connection"
        }
        _ => "connection failed",
    };
    CloudError::Network(detail.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authorize_url_asks_for_pkce_offline_access_and_read_scopes() {
        let url = Url::parse(&authorize_url(
            "key123",
            "http://127.0.0.1:47811/dropbox",
            "chal",
            "st",
        ))
        .unwrap();
        assert_eq!(url.host_str(), Some("www.dropbox.com"));
        let pairs: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(pairs["client_id"], "key123");
        assert_eq!(pairs["response_type"], "code");
        assert_eq!(pairs["code_challenge"], "chal");
        assert_eq!(pairs["code_challenge_method"], "S256");
        assert_eq!(pairs["token_access_type"], "offline");
        assert_eq!(pairs["redirect_uri"], "http://127.0.0.1:47811/dropbox");
        assert_eq!(pairs["state"], "st");
        assert_eq!(pairs["scope"], SCOPES);
        assert!(!SCOPES.contains("write"));
    }

    #[test]
    fn reads_a_token_exchange() {
        let body = r#"{"access_token":"sl.A","expires_in":14400,"token_type":"bearer",
            "scope":"account_info.read","refresh_token":"R1","account_id":"dbid:x","uid":"1"}"#;
        let tokens = parse_exchange(200, body).unwrap();
        assert_eq!(tokens.access.token, "sl.A");
        assert_eq!(tokens.access.expires_in, 14400);
        assert_eq!(tokens.refresh, "R1");
    }

    #[test]
    fn an_exchange_without_a_refresh_token_is_an_error() {
        let body = r#"{"access_token":"sl.A","expires_in":14400}"#;
        assert!(matches!(
            parse_exchange(200, body),
            Err(CloudError::Provider(_))
        ));
    }

    #[test]
    fn a_used_code_restarts_the_sign_in() {
        let body = r#"{"error":"invalid_grant","error_description":"code doesn't exist"}"#;
        assert_eq!(parse_exchange(400, body), Err(CloudError::InvalidCallback));
    }

    #[test]
    fn a_revoked_refresh_token_means_signed_out() {
        let body = r#"{"error":"invalid_grant","error_description":"refresh token is malformed"}"#;
        assert_eq!(parse_refresh(400, body), Err(CloudError::SignedOut));
        assert_eq!(
            parse_refresh(400, r#"{"error":"invalid_client"}"#),
            Err(CloudError::Provider("invalid_client".into()))
        );
        assert!(matches!(
            parse_refresh(503, ""),
            Err(CloudError::Network(_))
        ));
    }

    #[test]
    fn reads_the_current_account() {
        let body = r#"{"account_id":"dbid:AAH","name":{"given_name":"A","surname":"B",
            "familiar_name":"A","display_name":"Ann B","abbreviated_name":"AB"},
            "email":"ann@example.test","email_verified":true,"disabled":false}"#;
        assert_eq!(
            parse_account(200, body).unwrap(),
            ProviderAccount {
                account_id: "dbid:AAH".into(),
                display_name: "Ann B".into(),
                email: "ann@example.test".into(),
            }
        );
        assert_eq!(parse_account(401, ""), Err(CloudError::SignedOut));
    }
}
