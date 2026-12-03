use std::sync::Arc;

use gallery_core::media::{MediaFile, MediaService, VideoReply};
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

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
/// Videos are answered with ranged `206` chunks (see `video_response`).
pub fn media<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let key = request.uri().path().trim_start_matches('/').to_string();
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let had_range_header = range.is_some();
    let service = context.app_handle().state::<AppState>().media.clone();

    let Ok(path) = gallery_core::decode_key(&key) else {
        responder.respond(not_found());
        return;
    };

    tauri::async_runtime::spawn(async move {
        let result = tauri::async_runtime::spawn_blocking(move || {
            if MediaService::is_video_path(&path) {
                service
                    .serve_range(&path, range.as_deref())
                    .map(Served::Video)
            } else {
                service.get(&path).map(Served::Image)
            }
        })
        .await;

        let response = match result {
            Ok(Ok(Served::Image(media))) => Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, media.mime)
                .header(header::CACHE_CONTROL, "private, max-age=3600")
                .body(media.bytes.clone())
                .unwrap_or_else(|_| internal_error()),
            Ok(Ok(Served::Video(reply))) => video_response(reply, had_range_header),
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

enum Served {
    Image(Arc<MediaFile>),
    Video(VideoReply),
}

/// Build the response for a video request.
///
/// A response body is a fully buffered `Vec<u8>`: Tauri's `UriSchemeResponder` cannot stream, so
/// a `200` with the whole file is not possible for anything large. Instead every body is at most
/// `VIDEO_CHUNK_BYTES`, answered as `206` with `Content-Range`, and the webview asks for the
/// rest. A request without a `Range` header gets `206` for the first chunk; only a file that
/// fits entirely in one chunk gets a plain `200`. An unsatisfiable range gets `416`.
fn video_response(reply: VideoReply, had_range_header: bool) -> Response<Vec<u8>> {
    let slice = match reply {
        VideoReply::Slice(slice) => slice,
        VideoReply::Unsatisfiable { total } => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                .header(header::CACHE_CONTROL, "no-store")
                .body(Vec::new())
                .unwrap_or_else(|_| internal_error());
        }
    };

    let builder = Response::builder()
        .header(header::CONTENT_TYPE, slice.mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "private, max-age=3600");

    let builder = if slice.is_whole_file() && !had_range_header {
        builder.status(StatusCode::OK)
    } else if slice.bytes.is_empty() {
        // An empty file has no byte range to name.
        builder.status(StatusCode::OK)
    } else {
        builder.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!(
                "bytes {}-{}/{}",
                slice.start, slice.end_inclusive, slice.total
            ),
        )
    };

    builder
        .body(slice.bytes)
        .unwrap_or_else(|_| internal_error())
}

fn forbidden() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .expect("static response")
}
