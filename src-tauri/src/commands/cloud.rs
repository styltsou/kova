//! Cloud accounts: status, connect (browser sign-in), cancel, check and disconnect.
//!
//! The webview never sees a token or a provider URL. Connect opens the system browser from Rust.

use tauri::{AppHandle, Manager, State};

use cloud::{CloudError, ProviderKind};

use crate::cloud::CloudState;
use crate::dto::{
    ApiError, CloudAccountDto, CloudProviderDto, CloudStatusDto, DisconnectOutcomeDto,
};

use super::common::{ApiResult, internal};

fn provider_kind(name: &str) -> ApiResult<ProviderKind> {
    match name {
        "dropbox" => Ok(ProviderKind::Dropbox),
        _ => Err(ApiError {
            code: "invalid_input".into(),
            message: "Unknown cloud provider.".into(),
        }),
    }
}

/// Providers, connected accounts and whether a sign-in is running. Reads only local data.
#[tauri::command]
pub fn cloud_status(state: State<'_, CloudState>) -> ApiResult<CloudStatusDto> {
    let service = state.service()?;
    Ok(CloudStatusDto {
        providers: vec![CloudProviderDto {
            kind: ProviderKind::Dropbox,
            configured: service.is_configured(ProviderKind::Dropbox),
        }],
        accounts: service
            .accounts()
            .into_iter()
            .map(CloudAccountDto::from)
            .collect(),
        signing_in: state.is_signing_in(),
    })
}

/// Sign in through the system browser and wait for its redirect (up to five minutes, or until
/// `cloud_cancel_connect`).
#[tauri::command]
pub async fn cloud_connect(app: AppHandle, provider: String) -> ApiResult<CloudAccountDto> {
    let kind = provider_kind(&provider)?;
    let state = app.state::<CloudState>();
    let service = state.service()?;
    let Some(cancel) = state.begin_sign_in() else {
        return Err(ApiError {
            code: "busy".into(),
            message: "A sign-in is already in progress.".into(),
        });
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        let open = |url: &str| {
            tauri_plugin_opener::open_url(url, None::<&str>).map_err(|_| CloudError::Browser)
        };
        service.connect(kind, &open, &cancel, cloud::SIGN_IN_TIMEOUT)
    })
    .await;
    state.end_sign_in();
    let record = result
        .map_err(|_| internal("sign-in task failed"))?
        .map_err(ApiError::from)?;

    // The browser has the focus now: bring Kova back.
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    Ok(record.into())
}

#[tauri::command]
pub fn cloud_cancel_connect(state: State<'_, CloudState>) {
    state.cancel_sign_in();
}

/// Confirm an account's saved sign-in still works (one refresh and one account read).
#[tauri::command]
pub async fn cloud_check(state: State<'_, CloudState>, id: String) -> ApiResult<CloudAccountDto> {
    let service = state.service()?;
    tauri::async_runtime::spawn_blocking(move || service.check(&id))
        .await
        .map_err(|_| internal("account check failed"))?
        .map(CloudAccountDto::from)
        .map_err(ApiError::from)
}

/// Revoke the sign-in at the provider when reachable, and forget it on this computer. Files in
/// the cloud are never touched.
#[tauri::command]
pub async fn cloud_disconnect(
    state: State<'_, CloudState>,
    id: String,
) -> ApiResult<DisconnectOutcomeDto> {
    let service = state.service()?;
    tauri::async_runtime::spawn_blocking(move || service.disconnect(&id))
        .await
        .map_err(|_| internal("disconnect failed"))?
        .map(DisconnectOutcomeDto::from)
        .map_err(ApiError::from)
}
