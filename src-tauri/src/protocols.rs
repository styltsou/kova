use tauri::http::{Request, Response, StatusCode, header};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use crate::search::SearchState;
use crate::state::AppState;

/// Serve `thumb://localhost/{bucket}/{urlsafe-base64-path}?v={mtime}-{size}`.
///
/// Image bytes are returned only through this protocol; they never pass through Tauri IPC.
pub fn thumb<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    let thumbs = app.state::<AppState>().thumbs.clone();
    if let Some(search) = app.try_state::<SearchState>() {
        search.touch();
    }

    let Some((bucket, key)) = parse_request_path(request.uri().path()) else {
        responder.respond(not_found());
        return;
    };

    let Ok(path) = gallery_core::ThumbnailService::decode_path(&key) else {
        responder.respond(not_found());
        return;
    };

    tauri::async_runtime::spawn(async move {
        let result = tauri::async_runtime::spawn_blocking(move || thumbs.get(&path, bucket)).await;

        let response = match result {
            Ok(Ok(thumbnail)) => {
                let body = thumbnail.bytes.as_ref().clone();
                Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, thumbnail.mime)
                    .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                    .body(body)
                    .unwrap_or_else(|_| not_found())
            }
            Ok(Err(error)) => match error.code() {
                gallery_core::ErrorCode::InvalidPath
                | gallery_core::ErrorCode::NotFound
                | gallery_core::ErrorCode::UnsupportedFormat => not_found(),
                gallery_core::ErrorCode::Cancelled => cancelled(),
                _ => internal_error(),
            },
            Err(_) => internal_error(),
        };

        responder.respond(response);
    });
}

fn parse_request_path(path: &str) -> Option<(u32, String)> {
    let mut parts = path.trim_start_matches('/').splitn(2, '/');
    let bucket = parts.next()?.parse::<u32>().ok()?;
    let key = parts.next()?.to_string();
    if key.is_empty() {
        return None;
    }
    Some((bucket, key))
}

fn not_found() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .expect("static response")
}

fn cancelled() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::SERVICE_UNAVAILABLE)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .expect("static response")
}

fn internal_error() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::INTERNAL_SERVER_ERROR)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .expect("static response")
}

/// Serve `media://localhost/{urlsafe-base64-path}?v={mtime}`.
///
/// Original bytes are read off the protocol thread and returned only through this protocol;
/// they never pass through Tauri IPC. The webview decodes images and applies EXIF orientation.
/// Photos only: WebKitGTK cannot play video from a custom scheme, so videos are served by the
/// local video server (`video_server.rs`) and are refused here.
pub fn media<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let key = request.uri().path().trim_start_matches('/').to_string();
    let service = context.app_handle().state::<AppState>().media.clone();
    if let Some(search) = context.app_handle().try_state::<SearchState>() {
        search.touch();
    }

    let Ok(path) = gallery_core::decode_key(&key) else {
        responder.respond(not_found());
        return;
    };

    tauri::async_runtime::spawn(async move {
        let result = tauri::async_runtime::spawn_blocking(move || service.get(&path)).await;

        let response = match result {
            Ok(Ok(media)) => Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, media.mime)
                .header(header::CACHE_CONTROL, "private, max-age=3600")
                .body(media.bytes.clone())
                .unwrap_or_else(|_| internal_error()),
            Ok(Err(error)) => match error.code() {
                gallery_core::ErrorCode::InvalidPath
                | gallery_core::ErrorCode::NotFound
                | gallery_core::ErrorCode::UnsupportedFormat => not_found(),
                gallery_core::ErrorCode::PermissionDenied => forbidden(),
                _ => internal_error(),
            },
            Err(_) => internal_error(),
        };

        responder.respond(response);
    });
}

fn forbidden() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .expect("static response")
}
