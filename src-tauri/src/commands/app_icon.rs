//! The app icon setting (`crate::app_icon`).

use tauri::{AppHandle, State};

use crate::app_icon::{AppIconState, Variant};
use crate::dto::{ApiError, AppIconStatusDto};

use super::common::ApiResult;

#[tauri::command]
pub fn app_icon_status(state: State<'_, AppIconState>) -> AppIconStatusDto {
    state.status().into()
}

/// Pick the app icon. `icon` is one of the four variant names; anything else is refused.
#[tauri::command]
pub async fn set_app_icon(
    app: AppHandle,
    state: State<'_, AppIconState>,
    icon: String,
) -> ApiResult<AppIconStatusDto> {
    let icon = Variant::parse(&icon).ok_or_else(|| ApiError {
        code: "invalidIcon".into(),
        message: "That icon is not one of Kova's.".into(),
    })?;
    state
        .set(&app, icon)
        .map(AppIconStatusDto::from)
        .map_err(|error| {
            eprintln!("app icon: {error}");
            ApiError {
                code: "appIconFailed".into(),
                message: "Kova couldn't change its icon.".into(),
            }
        })
}
