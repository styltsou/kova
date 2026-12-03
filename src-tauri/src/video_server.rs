//! A private HTTP server that streams video files to the webview.
//!
//! WebKitGTK cannot play `<video>` from a custom URI scheme, so `media://` serves photos only
//! and video comes from `http://127.0.0.1:{port}/{token}/{key}` instead (proposal section 4.3).
//!
//! - **Loopback only.** The listener binds `127.0.0.1` on port 0, so the OS picks a free port
//!   and nothing else on the network can connect. The port is never fixed.
//! - **Lazy and short-lived.** It starts on the first [`VideoServer::base_url`] call and stops
//!   after the idle timeout (5 minutes) with no request and nothing in flight. The next call
//!   starts a new listener with a new port and a new token. Connections in progress finish.
//! - **A secret first path segment.** 32 random bytes, hex encoded, change on every start. A
//!   wrong token or a `Host` other than `127.0.0.1:{port}` (DNS rebinding) is a `404`.
//! - **Videos only, validated in `gallery-core`.** The rest of the path is the same base64 key
//!   `media://` uses; it must name a canonical regular file with a video extension.
//! - **Streamed.** A `200` or `206` body is fed from 256 KiB positioned reads, one
//!   `spawn_blocking` call per chunk, through a bounded channel, so a slow client holds no
//!   blocking thread and the file is never buffered whole.
//! - **Quiet errors.** Every error response has an empty body and names no path.

use std::convert::Infallible;
use std::future::{Future, poll_fn};
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::pin::{Pin, pin};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use bytes::Bytes;
use gallery_core::ErrorCode;
use gallery_core::media::{VideoReader, decode_key, open_video, parse_range};
use http_body::{Body, Frame, SizeHint};
use hyper::body::Incoming;
use hyper::header::{
    ACCEPT_RANGES, ALLOW, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, HOST, RANGE,
};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::net::TcpListener;
use tokio::sync::{Notify, mpsc};

use crate::dto::ApiError;

/// Size of one positioned read, and so of one body frame.
const CHUNK_BYTES: usize = 256 * 1024;

/// Chunks queued between the reader and the connection. Small, so a slow client stalls reads.
const QUEUE_CHUNKS: usize = 2;

/// How long the server stays up with no request and nothing in flight.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);

type Slot = Arc<tokio::sync::Mutex<Option<Running>>>;

/// The lazily started video server. Cheap to create; nothing listens until `base_url`.
pub struct VideoServer {
    idle: Duration,
    slot: Slot,
}

impl Default for VideoServer {
    fn default() -> Self {
        Self::new()
    }
}

impl VideoServer {
    pub fn new() -> Self {
        Self::with_idle_timeout(IDLE_TIMEOUT)
    }

    /// A server that stops after `idle` without requests. Tests use a short one.
    pub fn with_idle_timeout(idle: Duration) -> Self {
        Self {
            idle,
            slot: Arc::new(tokio::sync::Mutex::new(None)),
        }
    }

    /// Start the server if it is stopped and return `http://127.0.0.1:{port}/{token}`. Asking
    /// counts as activity, so a caller that just got a URL does not lose the server to the
    /// idle timer before its first request. Must run inside a tokio runtime.
    pub async fn base_url(&self) -> Result<String, ApiError> {
        let mut slot = self.slot.lock().await;
        if let Some(running) = slot.as_ref() {
            running.activity.touch();
            return Ok(running.url.clone());
        }
        let running = start(self.idle, Arc::clone(&self.slot))
            .await
            .map_err(|_| ApiError {
                code: "internal".into(),
                message: "could not start the video server".into(),
            })?;
        let url = running.url.clone();
        *slot = Some(running);
        Ok(url)
    }
}

/// One started listener. Dropping it stops the accept loop (connections in progress finish).
struct Running {
    url: String,
    token: String,
    activity: Arc<Activity>,
    stop: Arc<Notify>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.stop.notify_one();
    }
}

/// When the server was last used, and how many responses are still being sent.
struct Activity {
    last: Mutex<Instant>,
    in_flight: AtomicUsize,
}

impl Activity {
    fn new() -> Self {
        Self {
            last: Mutex::new(Instant::now()),
            in_flight: AtomicUsize::new(0),
        }
    }

    fn touch(&self) {
        if let Ok(mut last) = self.last.lock() {
            *last = Instant::now();
        }
    }

    fn begin(self: &Arc<Self>) -> ActivityGuard {
        self.in_flight.fetch_add(1, Ordering::SeqCst);
        self.touch();
        ActivityGuard(Arc::clone(self))
    }

    fn since_last(&self) -> Duration {
        self.last
            .lock()
            .map(|last| last.elapsed())
            .unwrap_or_default()
    }

    fn is_idle(&self, idle: Duration) -> bool {
        self.in_flight.load(Ordering::SeqCst) == 0 && self.since_last() >= idle
    }
}

/// Marks a request as in flight until the response body is dropped (finished or abandoned).
struct ActivityGuard(Arc<Activity>);

impl Drop for ActivityGuard {
    fn drop(&mut self) {
        self.0.in_flight.fetch_sub(1, Ordering::SeqCst);
        self.0.touch();
    }
}

/// What every connection needs to answer a request.
struct Shared {
    token: String,
    host: String,
    activity: Arc<Activity>,
}

async fn start(idle: Duration, slot: Slot) -> io::Result<Running> {
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).await?;
    let port = listener.local_addr()?.port();
    let token = new_token()?;
    let activity = Arc::new(Activity::new());
    let stop = Arc::new(Notify::new());
    let shared = Arc::new(Shared {
        token: token.clone(),
        host: format!("127.0.0.1:{port}"),
        activity: Arc::clone(&activity),
    });

    tokio::spawn(accept_loop(listener, Arc::clone(&stop), shared));
    tokio::spawn(watchdog(slot, token.clone(), Arc::clone(&activity), idle));

    Ok(Running {
        url: format!("http://127.0.0.1:{port}/{token}"),
        token,
        activity,
        stop,
    })
}

/// 32 random bytes from the OS, hex encoded.
fn new_token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| io::Error::other("no randomness"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Clear the slot (which stops the listener) once the server has been idle for `idle`.
async fn watchdog(slot: Slot, token: String, activity: Arc<Activity>, idle: Duration) {
    loop {
        let wait = if activity.in_flight.load(Ordering::SeqCst) > 0 {
            idle
        } else {
            idle.saturating_sub(activity.since_last())
        };
        tokio::time::sleep(wait.max(Duration::from_millis(5))).await;

        let mut guard = slot.lock().await;
        match guard.as_ref() {
            Some(running) if running.token == token => {}
            // Replaced or already gone.
            _ => return,
        }
        if activity.is_idle(idle) {
            *guard = None;
            return;
        }
    }
}

async fn accept_loop(listener: TcpListener, stop: Arc<Notify>, shared: Arc<Shared>) {
    let mut stopped = pin!(stop.notified());
    loop {
        let accepted = poll_fn(|cx| {
            if stopped.as_mut().poll(cx).is_ready() {
                return Poll::Ready(None);
            }
            match listener.poll_accept(cx) {
                Poll::Ready(result) => Poll::Ready(Some(result)),
                Poll::Pending => Poll::Pending,
            }
        })
        .await;

        match accepted {
            None => return,
            Some(Ok((stream, _))) => {
                let shared = Arc::clone(&shared);
                tokio::spawn(async move {
                    let service = service_fn(move |request| {
                        let shared = Arc::clone(&shared);
                        async move { Ok::<_, Infallible>(handle(shared, request).await) }
                    });
                    // A client that goes away mid-response is not an error worth reporting.
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(stream), service)
                        .await;
                });
            }
            Some(Err(_)) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    }
}

async fn handle(shared: Arc<Shared>, request: Request<Incoming>) -> Response<VideoBody> {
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

/// Read `length` bytes from `start` in [`CHUNK_BYTES`] pieces, one blocking read per piece. The
/// queue is bounded, so a slow client stops the reads; a dropped receiver ends the task.
fn stream(reader: Arc<VideoReader>, start: u64, length: u64) -> mpsc::Receiver<io::Result<Bytes>> {
    let (sender, receiver) = mpsc::channel(QUEUE_CHUNKS);
    tokio::spawn(async move {
        let end = start + length;
        let mut offset = start;
        while offset < end {
            let size = (end - offset).min(CHUNK_BYTES as u64) as usize;
            let source = Arc::clone(&reader);
            let read = tokio::task::spawn_blocking(move || source.read_at(offset, size)).await;
            let item = match read {
                Ok(Ok(bytes)) => Ok(Bytes::from(bytes)),
                Ok(Err(error)) => Err(error),
                Err(_) => Err(io::Error::other("read task failed")),
            };
            let failed = item.is_err();
            if sender.send(item).await.is_err() || failed {
                return;
            }
            offset += size as u64;
        }
    });
    receiver
}

/// A response body fed by a channel. With no receiver it is empty (errors, `HEAD`). It reports
/// its exact remaining length so the connection can check the promised `Content-Length`.
struct VideoBody {
    receiver: Option<mpsc::Receiver<io::Result<Bytes>>>,
    remaining: u64,
    _guard: Option<ActivityGuard>,
}

impl VideoBody {
    /// No bytes follow. `length` is what a `HEAD` response advertises.
    fn empty(length: u64) -> Self {
        Self {
            receiver: None,
            remaining: length,
            _guard: None,
        }
    }

    fn streaming(
        receiver: mpsc::Receiver<io::Result<Bytes>>,
        length: u64,
        guard: ActivityGuard,
    ) -> Self {
        Self {
            receiver: Some(receiver),
            remaining: length,
            _guard: Some(guard),
        }
    }
}

impl Body for VideoBody {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, io::Error>>> {
        let this = &mut *self;
        let Some(receiver) = this.receiver.as_mut() else {
            return Poll::Ready(None);
        };
        match receiver.poll_recv(cx) {
            Poll::Ready(Some(Ok(bytes))) => {
                this.remaining = this.remaining.saturating_sub(bytes.len() as u64);
                Poll::Ready(Some(Ok(Frame::data(bytes))))
            }
            Poll::Ready(Some(Err(error))) => Poll::Ready(Some(Err(error))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }

    fn is_end_stream(&self) -> bool {
        self.receiver.is_none()
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.remaining)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::path::Path;

    use super::*;

    const FILE_BYTES: usize = 600_000;

    struct Reply {
        status: u16,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    }

    impl Reply {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_str())
        }
    }

    struct Started {
        _runtime: tokio::runtime::Runtime,
        server: VideoServer,
        port: u16,
        token: String,
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("runtime")
    }

    fn split(url: &str) -> (u16, String) {
        let rest = url.strip_prefix("http://127.0.0.1:").expect("loopback url");
        let (port, token) = rest.split_once('/').expect("token segment");
        (port.parse().expect("port"), token.to_string())
    }

    fn started(idle: Duration) -> Started {
        let runtime = runtime();
        let server = VideoServer::with_idle_timeout(idle);
        let url = runtime.block_on(server.base_url()).expect("base url");
        let (port, token) = split(&url);
        Started {
            _runtime: runtime,
            server,
            port,
            token,
        }
    }

    fn key(path: &Path) -> String {
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let bytes = path.to_str().expect("utf-8 path").as_bytes();
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let value = chunk.iter().enumerate().fold(0u32, |acc, (index, byte)| {
                acc | (u32::from(*byte) << (16 - 8 * index))
            });
            for index in 0..=chunk.len() {
                out.push(ALPHABET[((value >> (18 - 6 * index)) & 63) as usize] as char);
            }
        }
        out
    }

    fn request(
        port: u16,
        method: &str,
        path: &str,
        host: Option<&str>,
        extra: &[(&str, &str)],
    ) -> Reply {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        let host = host.map_or_else(|| format!("127.0.0.1:{port}"), str::to_owned);
        let mut raw = format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n");
        for (name, value) in extra {
            raw.push_str(&format!("{name}: {value}\r\n"));
        }
        raw.push_str("\r\n");
        stream.write_all(raw.as_bytes()).expect("write");
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).expect("read");

        let split_at = bytes
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .expect("end of headers");
        let head = String::from_utf8_lossy(&bytes[..split_at]).into_owned();
        let mut lines = head.lines();
        let status = lines
            .next()
            .and_then(|line| line.split(' ').nth(1))
            .and_then(|code| code.parse().ok())
            .expect("status line");
        let headers = lines
            .filter_map(|line| line.split_once(':'))
            .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_owned()))
            .collect();
        Reply {
            status,
            headers,
            body: bytes[split_at + 4..].to_vec(),
        }
    }

    fn get(server: &Started, key: &str, extra: &[(&str, &str)]) -> Reply {
        request(
            server.port,
            "GET",
            &format!("/{}/{key}", server.token),
            None,
            extra,
        )
    }

    fn pattern(index: usize) -> u8 {
        (index % 251) as u8
    }

    fn video(dir: &Path) -> (std::path::PathBuf, String) {
        let path = dir.join("clip.mp4");
        let data: Vec<u8> = (0..FILE_BYTES).map(pattern).collect();
        fs::write(&path, data).expect("video fixture");
        let key = key(&path.canonicalize().expect("canonical"));
        (path, key)
    }

    fn expect_bytes(reply: &Reply, start: usize, end_inclusive: usize) {
        assert_eq!(reply.body.len(), end_inclusive - start + 1);
        for (offset, byte) in reply.body.iter().enumerate() {
            assert_eq!(*byte, pattern(start + offset), "byte {}", start + offset);
        }
        assert_eq!(
            reply.header("content-length"),
            Some(reply.body.len().to_string().as_str())
        );
    }

    #[test]
    fn the_url_is_loopback_with_a_hex_token() {
        let server = started(IDLE_TIMEOUT);
        assert_eq!(server.token.len(), 64);
        assert!(server.token.bytes().all(|byte| byte.is_ascii_hexdigit()));
        let again = server._runtime.block_on(server.server.base_url());
        assert_eq!(
            again.expect("same url"),
            format!("http://127.0.0.1:{}/{}", server.port, server.token)
        );
    }

    #[test]
    fn refused_requests_get_empty_bodies_and_no_paths() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (_, video_key) = video(temp.path());
        let image = temp.path().join("photo.png");
        fs::write(&image, b"png").expect("image");
        let server = started(IDLE_TIMEOUT);
        let port = server.port;
        let token = &server.token;

        let wrong_token = request(port, "GET", &format!("/{}0/{video_key}", token), None, &[]);
        let no_token = request(port, "GET", &format!("/{video_key}"), None, &[]);
        let wrong_host = request(
            port,
            "GET",
            &format!("/{token}/{video_key}"),
            Some("localhost"),
            &[],
        );
        let other_port = request(
            port,
            "GET",
            &format!("/{token}/{video_key}"),
            Some("127.0.0.1:1"),
            &[],
        );
        let post = request(
            port,
            "POST",
            &format!("/{token}/{video_key}"),
            None,
            &[("Content-Length", "0")],
        );
        let photo = get(
            &server,
            &key(&image.canonicalize().expect("canonical")),
            &[],
        );
        let missing = get(&server, &key(&temp.path().join("missing.mp4")), &[]);
        let dotdot = request(port, "GET", &format!("/{token}/../etc/passwd"), None, &[]);
        let escaped = get(
            &server,
            &key(&temp.path().join("..").join("..").join("etc").join("x.mp4")),
            &[],
        );
        let junk = get(&server, "***", &[]);
        let relative = get(&server, &key(Path::new("relative.mp4")), &[]);

        for (name, reply, status) in [
            ("wrong token", &wrong_token, 404),
            ("no token", &no_token, 404),
            ("wrong host", &wrong_host, 404),
            ("other port", &other_port, 404),
            ("post", &post, 405),
            ("photo", &photo, 404),
            ("missing", &missing, 404),
            ("dot dot", &dotdot, 404),
            ("escaped", &escaped, 404),
            ("junk key", &junk, 404),
            ("relative", &relative, 404),
        ] {
            assert_eq!(reply.status, status, "{name}");
            assert!(reply.body.is_empty(), "{name} has a body");
        }
        assert_eq!(post.header("allow"), Some("GET, HEAD"));
    }

    #[test]
    fn a_request_without_a_range_is_a_200_with_the_whole_file() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (_, video_key) = video(temp.path());
        let server = started(IDLE_TIMEOUT);

        let reply = get(&server, &video_key, &[]);

        assert_eq!(reply.status, 200);
        expect_bytes(&reply, 0, FILE_BYTES - 1);
        assert_eq!(reply.header("content-type"), Some("video/mp4"));
        assert_eq!(reply.header("accept-ranges"), Some("bytes"));
        assert_eq!(reply.header("cache-control"), Some("no-store"));
        assert_eq!(reply.header("content-range"), None);
    }

    #[test]
    fn single_ranges_get_a_206_with_exactly_those_bytes() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (_, video_key) = video(temp.path());
        let server = started(IDLE_TIMEOUT);
        let total = FILE_BYTES;

        let cases = [
            ("bytes=0-99", 0, 99),
            // Crosses the 256 KiB chunk boundary at 262144.
            ("bytes=262000-262300", 262_000, 262_300),
            ("bytes=100000-", 100_000, total - 1),
            ("bytes=-500", total - 500, total - 1),
            ("bytes=599999-", total - 1, total - 1),
        ];
        for (header, start, end) in cases {
            let reply = get(&server, &video_key, &[("Range", header)]);
            assert_eq!(reply.status, 206, "{header}");
            assert_eq!(
                reply.header("content-range"),
                Some(format!("bytes {start}-{end}/{total}").as_str()),
                "{header}"
            );
            assert_eq!(reply.header("accept-ranges"), Some("bytes"));
            assert_eq!(reply.header("cache-control"), Some("no-store"));
            assert_eq!(reply.header("content-type"), Some("video/mp4"));
            expect_bytes(&reply, start, end);
        }
    }

    #[test]
    fn an_unsatisfiable_range_is_a_416_with_the_total() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (_, video_key) = video(temp.path());
        let server = started(IDLE_TIMEOUT);

        let reply = get(
            &server,
            &video_key,
            &[("Range", &format!("bytes={FILE_BYTES}-"))],
        );

        assert_eq!(reply.status, 416);
        assert_eq!(
            reply.header("content-range"),
            Some(format!("bytes */{FILE_BYTES}").as_str())
        );
        assert!(reply.body.is_empty());
    }

    #[test]
    fn head_has_the_headers_and_no_body() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (_, video_key) = video(temp.path());
        let server = started(IDLE_TIMEOUT);
        let path = format!("/{}/{video_key}", server.token);

        let whole = request(server.port, "HEAD", &path, None, &[]);
        let ranged = request(
            server.port,
            "HEAD",
            &path,
            None,
            &[("Range", "bytes=10-19")],
        );

        assert_eq!(whole.status, 200);
        assert_eq!(
            whole.header("content-length"),
            Some(FILE_BYTES.to_string().as_str())
        );
        assert_eq!(whole.header("content-type"), Some("video/mp4"));
        assert!(whole.body.is_empty());
        assert_eq!(ranged.status, 206);
        assert_eq!(ranged.header("content-length"), Some("10"));
        assert_eq!(ranged.header("content-range"), Some("bytes 10-19/600000"));
        assert!(ranged.body.is_empty());
    }

    #[test]
    fn an_empty_video_is_a_200_with_no_bytes() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("empty.webm");
        fs::write(&path, b"").expect("fixture");
        let server = started(IDLE_TIMEOUT);

        let reply = get(&server, &key(&path.canonicalize().expect("canonical")), &[]);

        assert_eq!(reply.status, 200);
        assert_eq!(reply.header("content-length"), Some("0"));
        assert!(reply.body.is_empty());
    }

    #[test]
    fn two_servers_in_one_process_get_different_ports_and_tokens() {
        let first = started(IDLE_TIMEOUT);
        let second = started(IDLE_TIMEOUT);

        assert_ne!(first.port, second.port);
        assert_ne!(first.token, second.token);
    }

    #[test]
    fn an_idle_server_stops_and_restarts_with_a_new_token() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (_, video_key) = video(temp.path());
        let server = started(Duration::from_millis(300));
        assert_eq!(
            get(&server, &video_key, &[("Range", "bytes=0-9")]).status,
            206
        );

        std::thread::sleep(Duration::from_millis(1_200));

        assert!(
            TcpStream::connect(("127.0.0.1", server.port)).is_err(),
            "the listener is closed"
        );
        let url = server
            ._runtime
            .block_on(server.server.base_url())
            .expect("restart");
        let (port, token) = split(&url);
        assert_ne!(token, server.token);
        // The old token no longer opens anything, even if the OS handed the port out again.
        let old = request(
            port,
            "GET",
            &format!("/{}/{video_key}", server.token),
            None,
            &[],
        );
        assert_eq!(old.status, 404);
        let new = request(
            port,
            "GET",
            &format!("/{token}/{video_key}"),
            None,
            &[("Range", "bytes=0-9")],
        );
        assert_eq!(new.status, 206);
    }

    #[test]
    fn requests_keep_the_server_alive() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (_, video_key) = video(temp.path());
        let server = started(Duration::from_millis(500));

        for _ in 0..8 {
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(
                get(&server, &video_key, &[("Range", "bytes=0-9")]).status,
                206
            );
        }

        let url = server
            ._runtime
            .block_on(server.server.base_url())
            .expect("base url");
        assert_eq!(split(&url), (server.port, server.token.clone()));
    }
}
