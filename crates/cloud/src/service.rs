//! Connected accounts: sign in, check, disconnect, and fresh access tokens.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::accounts::{AccountList, AccountRecord, ProviderKind};
use crate::error::{CloudError, CloudResult};
use crate::loopback::Loopback;
use crate::pkce::{Pkce, random_token};
use crate::provider::OAuthProvider;
use crate::secrets::SecretStore;

/// An abandoned sign-in ends after this.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// An access token is refreshed this long before it expires.
const EXPIRY_MARGIN: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DisconnectOutcome {
    /// False when the provider could not be reached: the token is gone from this computer but
    /// still valid at the provider until the user removes Kova there.
    pub revoked: bool,
}

struct CachedToken {
    token: String,
    valid_until: Instant,
}

pub struct CloudService {
    accounts: AccountList,
    secrets: Arc<dyn SecretStore>,
    dropbox: Option<Arc<dyn OAuthProvider>>,
    tokens: Mutex<HashMap<String, CachedToken>>,
}

impl CloudService {
    /// `dropbox` is `None` in a build without a Dropbox app key.
    pub fn new(
        config_dir: &Path,
        secrets: Arc<dyn SecretStore>,
        dropbox: Option<Arc<dyn OAuthProvider>>,
    ) -> Self {
        Self {
            accounts: AccountList::new(config_dir),
            secrets,
            dropbox,
            tokens: Mutex::new(HashMap::new()),
        }
    }

    /// `<config>/kova/cloud`, next to the search folder list.
    pub fn default_config_dir() -> CloudResult<std::path::PathBuf> {
        Ok(dirs::config_dir()
            .ok_or_else(|| CloudError::Storage("no config folder".into()))?
            .join("kova")
            .join("cloud"))
    }

    pub fn is_configured(&self, kind: ProviderKind) -> bool {
        self.provider(kind).is_ok()
    }

    pub fn accounts(&self) -> Vec<AccountRecord> {
        self.accounts.load()
    }

    fn provider(&self, kind: ProviderKind) -> CloudResult<&Arc<dyn OAuthProvider>> {
        match kind {
            ProviderKind::Dropbox => self.dropbox.as_ref().ok_or(CloudError::NotConfigured),
        }
    }

    fn record(&self, id: &str) -> CloudResult<AccountRecord> {
        self.accounts
            .load()
            .into_iter()
            .find(|account| account.id == id)
            .ok_or(CloudError::UnknownAccount)
    }

    /// Sign in through the browser. `open` opens the authorize URL; `cancel` ends the wait.
    pub fn connect(
        &self,
        kind: ProviderKind,
        open: &dyn Fn(&str) -> CloudResult<()>,
        cancel: &AtomicBool,
        timeout: Duration,
    ) -> CloudResult<AccountRecord> {
        let provider = self.provider(kind)?;
        let pkce = Pkce::new()?;
        let state = random_token(16)?;
        let loopback = Loopback::bind(provider.redirect_ports(), provider.redirect_path())?;
        let redirect_uri = loopback.redirect_uri();

        open(&provider.authorize_url(&redirect_uri, &pkce.challenge, &state))?;
        let code = loopback.wait(&state, cancel, timeout)?;

        let tokens = provider.exchange(&code, &pkce.verifier, &redirect_uri)?;
        let account = match provider.account(&tokens.access.token) {
            Ok(account) => account,
            Err(error) => {
                let _ = provider.revoke(&tokens.access.token);
                return Err(error);
            }
        };
        let record = AccountRecord {
            id: format!("{}:{}", kind.as_str(), account.account_id),
            provider: kind,
            display_name: account.display_name,
            email: account.email,
        };

        // The token first: an account in the list without one would look connected but fail.
        if let Err(error) = self.secrets.set(&record.id, &tokens.refresh) {
            let _ = provider.revoke(&tokens.access.token);
            return Err(error);
        }
        if let Err(error) = self.accounts.upsert(record.clone()) {
            let _ = self.secrets.delete(&record.id);
            let _ = provider.revoke(&tokens.access.token);
            return Err(error);
        }
        self.cache(&record.id, tokens.access.token, tokens.access.expires_in);
        Ok(record)
    }

    /// A working access token for the account, refreshed when needed.
    pub fn access_token(&self, id: &str) -> CloudResult<String> {
        if let Some(cached) = self.tokens.lock().unwrap().get(id)
            && cached.valid_until > Instant::now()
        {
            return Ok(cached.token.clone());
        }
        self.refresh(id)
    }

    fn refresh(&self, id: &str) -> CloudResult<String> {
        let record = self.record(id)?;
        let provider = self.provider(record.provider)?;
        let refresh = self.secrets.get(id)?.ok_or(CloudError::SignedOut)?;
        let access = provider.refresh(&refresh)?;
        self.cache(id, access.token.clone(), access.expires_in);
        Ok(access.token)
    }

    fn cache(&self, id: &str, token: String, expires_in: u64) {
        let valid_until =
            Instant::now() + Duration::from_secs(expires_in).saturating_sub(EXPIRY_MARGIN);
        self.tokens
            .lock()
            .unwrap()
            .insert(id.to_owned(), CachedToken { token, valid_until });
    }

    /// Confirm the saved sign-in still works, and pick up a changed name or email.
    pub fn check(&self, id: &str) -> CloudResult<AccountRecord> {
        let mut record = self.record(id)?;
        let provider = self.provider(record.provider)?;
        let token = self.refresh(id)?;
        let account = provider.account(&token)?;
        if account.display_name != record.display_name || account.email != record.email {
            record.display_name = account.display_name;
            record.email = account.email;
            self.accounts.upsert(record.clone())?;
        }
        Ok(record)
    }

    /// Revoke the sign-in at the provider when it can be reached, then forget it here. Never
    /// touches the user's files at the provider.
    pub fn disconnect(&self, id: &str) -> CloudResult<DisconnectOutcome> {
        let record = self.record(id)?;
        let revoked = match self.access_token(id) {
            Ok(token) => self
                .provider(record.provider)
                .and_then(|provider| provider.revoke(&token))
                .is_ok(),
            // Already invalid at the provider: nothing left to revoke.
            Err(CloudError::SignedOut) => true,
            Err(_) => false,
        };
        self.tokens.lock().unwrap().remove(id);
        self.secrets.delete(id)?;
        self.accounts.remove(id)?;
        Ok(DisconnectOutcome { revoked })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loopback::parse_callback;
    use crate::provider::{AccessToken, ProviderAccount, Tokens};
    use crate::secrets::MemoryStore;
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, TcpStream};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;
    use url::Url;

    /// Behaves like Dropbox, on whatever port the OS gives the loopback listener.
    #[derive(Default)]
    struct FakeProvider {
        refreshes: AtomicUsize,
        revoked: Mutex<Vec<String>>,
        refresh_rejected: AtomicBool,
        offline: AtomicBool,
    }

    impl OAuthProvider for FakeProvider {
        fn kind(&self) -> ProviderKind {
            ProviderKind::Dropbox
        }
        fn redirect_ports(&self) -> &[u16] {
            &[0]
        }
        fn redirect_path(&self) -> &'static str {
            "/dropbox"
        }
        fn authorize_url(&self, redirect_uri: &str, challenge: &str, state: &str) -> String {
            let mut url = Url::parse("https://fake.test/authorize").unwrap();
            url.query_pairs_mut()
                .append_pair("redirect_uri", redirect_uri)
                .append_pair("code_challenge", challenge)
                .append_pair("state", state);
            url.into()
        }
        fn exchange(&self, code: &str, verifier: &str, _: &str) -> CloudResult<Tokens> {
            // The code carries the challenge, as a real server would remember it.
            if crate::pkce::challenge_for(verifier) != code {
                return Err(CloudError::InvalidCallback);
            }
            Ok(Tokens {
                access: AccessToken {
                    token: "access-1".into(),
                    expires_in: 14400,
                },
                refresh: "refresh-1".into(),
            })
        }
        fn refresh(&self, refresh: &str) -> CloudResult<AccessToken> {
            if self.offline.load(Ordering::Relaxed) {
                return Err(CloudError::Network("no connection".into()));
            }
            if self.refresh_rejected.load(Ordering::Relaxed) || refresh != "refresh-1" {
                return Err(CloudError::SignedOut);
            }
            let n = self.refreshes.fetch_add(1, Ordering::Relaxed) + 1;
            Ok(AccessToken {
                token: format!("access-r{n}"),
                expires_in: 14400,
            })
        }
        fn account(&self, access: &str) -> CloudResult<ProviderAccount> {
            assert!(access.starts_with("access-"));
            Ok(ProviderAccount {
                account_id: "dbid:ANN".into(),
                display_name: "Ann".into(),
                email: "ann@example.test".into(),
            })
        }
        fn revoke(&self, access: &str) -> CloudResult<()> {
            self.revoked.lock().unwrap().push(access.to_owned());
            Ok(())
        }
    }

    /// Plays the browser: follows the authorize URL straight back to the redirect.
    fn browser(url: &str) -> CloudResult<()> {
        let url = Url::parse(url).unwrap();
        let pairs: HashMap<_, _> = url.query_pairs().into_owned().collect();
        let redirect = Url::parse(&pairs["redirect_uri"]).unwrap();
        let target = format!(
            "{}?code={}&state={}",
            redirect.path(),
            pairs["code_challenge"],
            pairs["state"]
        );
        assert!(matches!(
            parse_callback(&target, "/dropbox", &pairs["state"]),
            crate::loopback::Callback::Code(_)
        ));
        let port = redirect.port().unwrap();
        thread::spawn(move || {
            let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            write!(stream, "GET {target} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
            let mut reply = String::new();
            let _ = stream.read_to_string(&mut reply);
        });
        Ok(())
    }

    fn service(dir: &Path) -> (CloudService, Arc<FakeProvider>, Arc<MemoryStore>) {
        let provider = Arc::new(FakeProvider::default());
        let secrets = Arc::new(MemoryStore::default());
        let service = CloudService::new(dir, secrets.clone(), Some(provider.clone()));
        (service, provider, secrets)
    }

    fn connect(service: &CloudService) -> CloudResult<AccountRecord> {
        service.connect(
            ProviderKind::Dropbox,
            &browser,
            &AtomicBool::new(false),
            Duration::from_secs(10),
        )
    }

    #[test]
    fn connecting_stores_the_token_in_the_keyring_and_the_account_in_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let (service, _, secrets) = service(dir.path());
        let record = connect(&service).unwrap();
        assert_eq!(record.id, "dropbox:dbid:ANN");
        assert_eq!(record.email, "ann@example.test");
        assert_eq!(service.accounts(), vec![record.clone()]);
        assert_eq!(
            secrets.get(&record.id).unwrap().as_deref(),
            Some("refresh-1")
        );
        // The fresh access token is used without a refresh.
        assert_eq!(service.access_token(&record.id).unwrap(), "access-1");
    }

    #[test]
    fn the_sign_in_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let (service, provider, secrets) = service(dir.path());
        let record = connect(&service).unwrap();
        drop(service);
        let restarted = CloudService::new(dir.path(), secrets, Some(provider.clone()));
        assert_eq!(restarted.check(&record.id).unwrap(), record);
        assert_eq!(restarted.access_token(&record.id).unwrap(), "access-r1");
        assert_eq!(provider.refreshes.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn a_revoked_sign_in_reports_signed_out() {
        let dir = tempfile::tempdir().unwrap();
        let (service, provider, _) = service(dir.path());
        let record = connect(&service).unwrap();
        provider.refresh_rejected.store(true, Ordering::Relaxed);
        assert_eq!(service.check(&record.id), Err(CloudError::SignedOut));
    }

    #[test]
    fn disconnect_revokes_and_forgets() {
        let dir = tempfile::tempdir().unwrap();
        let (service, provider, secrets) = service(dir.path());
        let record = connect(&service).unwrap();
        let outcome = service.disconnect(&record.id).unwrap();
        assert!(outcome.revoked);
        assert_eq!(
            *provider.revoked.lock().unwrap(),
            vec!["access-1".to_string()]
        );
        assert!(service.accounts().is_empty());
        assert_eq!(secrets.get(&record.id).unwrap(), None);
        assert_eq!(
            service.disconnect(&record.id),
            Err(CloudError::UnknownAccount)
        );
    }

    #[test]
    fn disconnect_offline_still_forgets_but_says_it_did_not_revoke() {
        let dir = tempfile::tempdir().unwrap();
        let (service, provider, secrets) = service(dir.path());
        let record = connect(&service).unwrap();
        service.tokens.lock().unwrap().clear();
        provider.offline.store(true, Ordering::Relaxed);
        let outcome = service.disconnect(&record.id).unwrap();
        assert!(!outcome.revoked);
        assert!(service.accounts().is_empty());
        assert_eq!(secrets.get(&record.id).unwrap(), None);
    }

    #[test]
    fn without_an_app_key_nothing_connects() {
        let dir = tempfile::tempdir().unwrap();
        let service = CloudService::new(dir.path(), Arc::new(MemoryStore::default()), None);
        assert!(!service.is_configured(ProviderKind::Dropbox));
        assert_eq!(connect(&service), Err(CloudError::NotConfigured));
    }

    #[test]
    fn a_cancelled_sign_in_saves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let (service, _, _) = service(dir.path());
        let result = service.connect(
            ProviderKind::Dropbox,
            &|_| Ok(()),
            &AtomicBool::new(true),
            Duration::from_secs(10),
        );
        assert_eq!(result, Err(CloudError::Cancelled));
        assert!(service.accounts().is_empty());
    }
}
