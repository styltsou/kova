//! Desktop integration: reveal/open, launch target and the local video server.

use std::path::PathBuf;

use tauri::State;

use crate::dto::{ApiError, LaunchTargetDto};
use crate::state::AppState;

use super::common::{ApiResult, internal};

/// Show photos, videos or folders in the system file manager, selected in their parent folders.
#[tauri::command]
pub async fn reveal(paths: Vec<String>) -> ApiResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let targets = paths
            .iter()
            .map(|path| {
                let path = PathBuf::from(path);
                gallery_core::scan::canonicalize_file(&path)
                    .or_else(|_| gallery_core::scan::canonicalize_directory(&path))
            })
            .collect::<Result<Vec<_>, _>>()?;
        if targets.is_empty() {
            return Err(gallery_core::CoreError::Internal("nothing to show".into()));
        }
        tauri_plugin_opener::reveal_items_in_dir(targets).map_err(|_| {
            gallery_core::CoreError::Internal("could not open the file manager".into())
        })
    })
    .await
    .map_err(|_| internal("reveal task failed"))?
    .map_err(ApiError::from)
}

/// Open a photo or video in the system's default application. Only supported media files are
/// accepted, so the webview cannot use this to launch arbitrary files.
#[tauri::command]
pub async fn open_default(path: String) -> ApiResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let file = gallery_core::scan::canonicalize_file(&PathBuf::from(path))?;
        let supported = file
            .extension()
            .and_then(|extension| extension.to_str())
            .and_then(gallery_core::MediaKind::from_extension)
            .is_some();
        if !supported {
            return Err(gallery_core::CoreError::UnsupportedFormat(
                "not a supported media file".into(),
            ));
        }
        let target = file
            .to_str()
            .ok_or_else(|| gallery_core::CoreError::InvalidPath("path is not valid text".into()))?;
        tauri_plugin_opener::open_path(target, None::<&str>)
            .map_err(|_| gallery_core::CoreError::Internal("could not open the default app".into()))
    })
    .await
    .map_err(|_| internal("open task failed"))?
    .map_err(ApiError::from)
}

/// The file or folder Kova was launched with ("Open with", `kova photo.jpg`), if any. Returned
/// once per run.
#[tauri::command]
pub fn launch_target(state: State<'_, AppState>) -> Option<LaunchTargetDto> {
    state.take_launch_target()
}

/// The base URL of the private video server, `http://127.0.0.1:{port}/{token}`, starting it if
/// it is stopped. The port and token change on every start, so the page asks again when a video
/// request fails. Video bytes flow over that loopback connection, never through IPC.
#[tauri::command]
pub async fn video_base_url(state: State<'_, AppState>) -> ApiResult<String> {
    if !gallery_core::VIDEO_ENABLED {
        return Err(internal("this build has no video support"));
    }
    state.video.base_url().await
}
