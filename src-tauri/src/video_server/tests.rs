use super::*;

use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::time::Duration;

use crate::video_server::server::IDLE_TIMEOUT;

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
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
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
