//! Cloud account payloads. Never a token: only what Settings shows.

use cloud::{AccountRecord, CloudError, DisconnectOutcome, ProviderKind};
use serde::Serialize;

use super::ApiError;

impl From<CloudError> for ApiError {
    fn from(error: CloudError) -> Self {
        Self {
            code: error.code().to_string(),
            message: error.user_message(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAccountDto {
    pub id: String,
    pub provider: ProviderKind,
    pub display_name: String,
    pub email: String,
}

impl From<AccountRecord> for CloudAccountDto {
    fn from(record: AccountRecord) -> Self {
        Self {
            id: record.id,
            provider: record.provider,
            display_name: record.display_name,
            email: record.email,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudProviderDto {
    pub kind: ProviderKind,
    /// False in a build without an app key for this provider: Connect cannot work.
    pub configured: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatusDto {
    pub providers: Vec<CloudProviderDto>,
    pub accounts: Vec<CloudAccountDto>,
    pub signing_in: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectOutcomeDto {
    pub revoked: bool,
}

impl From<DisconnectOutcome> for DisconnectOutcomeDto {
    fn from(outcome: DisconnectOutcome) -> Self {
        Self {
            revoked: outcome.revoked,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accounts_serialize_without_secrets() {
        let dto = CloudAccountDto::from(AccountRecord {
            id: "dropbox:dbid:A".into(),
            provider: ProviderKind::Dropbox,
            display_name: "Ann".into(),
            email: "ann@example.test".into(),
        });
        let json = serde_json::to_value(dto).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "id": "dropbox:dbid:A",
                "provider": "dropbox",
                "displayName": "Ann",
                "email": "ann@example.test",
            })
        );
    }

    #[test]
    fn cloud_errors_keep_their_codes() {
        let error = ApiError::from(CloudError::SignedOut);
        assert_eq!(error.code, "signed_out");
        assert!(error.message.contains("Connect again"));
    }
}
