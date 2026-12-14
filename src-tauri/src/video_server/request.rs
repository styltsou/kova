//! Answering one request: the checks, the range, and the response headers.

use std::sync::Arc;

use gallery_core::ErrorCode;
use gallery_core::media::{decode_key, open_video, parse_range};
use hyper::body::Incoming;
use hyper::header::{
    ACCEPT_RANGES, ALLOW, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, HOST, RANGE,
};
use hyper::{Method, Request, Response, StatusCode};

use super::body::{VideoBody, stream};
use super::server::Shared;

pub(super) async fn handle(shared: Arc<Shared>, request: Request<Incoming>) -> Response<VideoBody> {
    let guard = shared.activity.begin();

    let host_ok = request
        .headers()
        .get(HOST)
        .and_then(|value| value.to_str().ok())
        == Some(shared.host.as_str());
    let key = if host_ok {
        key_after_token(request.uri().path(), &shared.token)
    } else {
        None
    };
    let Some(key) = key else {
        return empty(StatusCode::NOT_FOUND);
    };

    let head = match *request.method() {
        Method::GET => false,
        Method::HEAD => true,
        _ => {
            let mut response = empty(StatusCode::METHOD_NOT_ALLOWED);
            response
                .headers_mut()
                .insert(ALLOW, "GET, HEAD".parse().expect("static header"));
            return response;
        }
    };

    let Ok(path) = decode_key(key) else {
        return empty(StatusCode::NOT_FOUND);
    };
    let range = request
        .headers()
        .get(RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);

    let opened = tokio::task::spawn_blocking(move || open_video(&path)).await;
    let reader = match opened {
        Ok(Ok(reader)) => Arc::new(reader),
        Ok(Err(error)) => {
            return empty(match error.code() {
                ErrorCode::InvalidPath | ErrorCode::NotFound | ErrorCode::UnsupportedFormat => {
                    StatusCode::NOT_FOUND
                }
                ErrorCode::PermissionDenied => StatusCode::FORBIDDEN,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            });
        }
        Err(_) => return empty(StatusCode::INTERNAL_SERVER_ERROR),
    };

    let total = reader.total();
    let (status, start, length, content_range) = match range.as_deref() {
        None => (StatusCode::OK, 0, total, None),
        Some(header) => match parse_range(header, total) {
            Ok(range) => {
                let length = range.end_inclusive - range.start + 1;
                (
                    StatusCode::PARTIAL_CONTENT,
                    range.start,
                    length,
                    Some(format!(
                        "bytes {}-{}/{total}",
                        range.start, range.end_inclusive
                    )),
                )
            }
            Err(_) => {
                let mut response = empty(StatusCode::RANGE_NOT_SATISFIABLE);
                let headers = response.headers_mut();
                headers.insert(ACCEPT_RANGES, "bytes".parse().expect("static header"));
                if let Ok(value) = format!("bytes */{total}").parse() {
                    headers.insert(CONTENT_RANGE, value);
                }
                return response;
            }
        },
    };

    let body = if head || length == 0 {
        VideoBody::empty(length)
    } else {
        VideoBody::streaming(stream(reader.clone(), start, length), length, guard)
    };

    let mut builder = Response::builder()
        .status(status)
        .header(CONTENT_TYPE, reader.mime())
        .header(CONTENT_LENGTH, length)
        .header(ACCEPT_RANGES, "bytes")
        .header(CACHE_CONTROL, "no-store");
    if let Some(content_range) = content_range {
        builder = builder.header(CONTENT_RANGE, content_range);
    }
    builder
        .body(body)
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}

/// The key after `/{token}/`, if the token matches. Compared without an early exit.
fn key_after_token<'a>(path: &'a str, token: &str) -> Option<&'a str> {
    let (candidate, key) = path.strip_prefix('/')?.split_once('/')?;
    let same = candidate.len() == token.len()
        && candidate
            .bytes()
            .zip(token.bytes())
            .fold(0u8, |difference, (a, b)| difference | (a ^ b))
            == 0;
    (same && !key.is_empty()).then_some(key)
}

fn empty(status: StatusCode) -> Response<VideoBody> {
    Response::builder()
        .status(status)
        .header(CACHE_CONTROL, "no-store")
        .body(VideoBody::empty(0))
        .expect("static response")
}
