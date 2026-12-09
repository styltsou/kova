//! The one-shot loopback listener that receives the browser's redirect after sign-in.
//!
//! Like the video server it listens on `127.0.0.1` only, and only during a sign-in: it is bound
//! when the sign-in starts and dropped as soon as the reply arrives, the user cancels or time runs
//! out. Providers match redirect URIs exactly, so Kova binds the first free port from a short list
//! registered with the provider, not a port the OS picks.

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use url::Url;

use crate::error::{CloudError, CloudResult};

/// How often the listener checks for a connection, a cancel or the time limit.
const POLL: Duration = Duration::from_millis(100);
/// A browser that connects but sends nothing is dropped after this.
const READ_TIMEOUT: Duration = Duration::from_secs(5);
/// More than any real redirect request head.
const MAX_HEAD: usize = 16 * 1024;

pub struct Loopback {
    listener: TcpListener,
    port: u16,
    path: &'static str,
}

/// What one request to the listener meant.
#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    /// Not the redirect (a favicon request, for example). Keep waiting.
    Ignore,
    /// The authorization code.
    Code(String),
    /// The sign-in ended without a code.
    Failed(CloudError),
}

impl Loopback {
    /// Listen on the first free port of `ports`. Port 0 lets the OS choose (tests only).
    pub fn bind(ports: &[u16], path: &'static str) -> CloudResult<Self> {
        for &port in ports {
            let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
            if let Ok(listener) = TcpListener::bind(address) {
                let port = listener
                    .local_addr()
                    .map_err(|_| CloudError::PortsBusy)?
                    .port();
                listener
                    .set_nonblocking(true)
                    .map_err(|_| CloudError::PortsBusy)?;
                return Ok(Self {
                    listener,
                    port,
                    path,
                });
            }
        }
        Err(CloudError::PortsBusy)
    }

    #[cfg(test)]
    fn port(&self) -> u16 {
        self.port
    }

    /// The exact URI registered with the provider for this port.
    pub fn redirect_uri(&self) -> String {
        format!("http://127.0.0.1:{}{}", self.port, self.path)
    }

    /// Wait for the redirect and return its authorization code. Answers the browser with a short
    /// page saying whether it worked, then stops listening.
    pub fn wait(self, state: &str, cancel: &AtomicBool, timeout: Duration) -> CloudResult<String> {
        let started = Instant::now();
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(CloudError::Cancelled);
            }
            if started.elapsed() >= timeout {
                return Err(CloudError::TimedOut);
            }
            match self.listener.accept() {
                Ok((stream, _)) => {
                    if let Some(result) = self.handle(stream, state) {
                        return result;
                    }
                }
                Err(error) if error.kind() == ErrorKind::WouldBlock => thread::sleep(POLL),
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(_) => thread::sleep(POLL),
            }
        }
    }

    /// `None` keeps waiting.
    fn handle(&self, mut stream: TcpStream, state: &str) -> Option<CloudResult<String>> {
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(READ_TIMEOUT));
        let Some(target) = read_request_target(&mut stream) else {
            respond(&mut stream, 400, "Bad request", "");
            return None;
        };
        match parse_callback(&target, self.path, state) {
            Callback::Ignore => {
                respond(&mut stream, 404, "Not found", "");
                None
            }
            Callback::Code(code) => {
                respond(&mut stream, 200, "OK", &page(true));
                Some(Ok(code))
            }
            Callback::Failed(error) => {
                respond(&mut stream, 200, "OK", &page(false));
                Some(Err(error))
            }
        }
    }
}

/// The target of a `GET` request (`/path?query`), from the request head.
fn read_request_target(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::with_capacity(1024);
    let mut buffer = [0u8; 1024];
    while !head.windows(4).any(|window| window == b"\r\n\r\n") {
        let read = stream.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        head.extend_from_slice(&buffer[..read]);
        if head.len() > MAX_HEAD {
            return None;
        }
    }
    let text = std::str::from_utf8(&head).ok()?;
    let mut parts = text.lines().next()?.split(' ');
    if parts.next()? != "GET" {
        return None;
    }
    parts.next().map(str::to_owned)
}

/// Read a redirect request target against the expected path and `state`.
pub fn parse_callback(target: &str, path: &str, state: &str) -> Callback {
    let Ok(url) = Url::parse("http://127.0.0.1").and_then(|base| base.join(target)) else {
        return Callback::Ignore;
    };
    if url.path() != path {
        return Callback::Ignore;
    }
    let mut code = None;
    let mut returned_state = None;
    let mut error = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "code" => code = Some(value.into_owned()),
            "state" => returned_state = Some(value.into_owned()),
            "error" => error = Some(value.into_owned()),
            _ => {}
        }
    }
    if returned_state.as_deref() != Some(state) {
        return Callback::Failed(CloudError::InvalidCallback);
    }
    if let Some(error) = error {
        return Callback::Failed(if error == "access_denied" {
            CloudError::Denied
        } else {
            CloudError::Provider(error)
        });
    }
    match code {
        Some(code) if !code.is_empty() => Callback::Code(code),
        _ => Callback::Failed(CloudError::InvalidCallback),
    }
}

fn respond(stream: &mut TcpStream, status: u16, reason: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\n\
         Content-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

/// The page the browser shows after the redirect. Self-contained: no scripts, no requests.
fn page(connected: bool) -> String {
    let (title, text) = if connected {
        ("Connected", "Kova is connected. You can close this tab.")
    } else {
        (
            "Not connected",
            "Kova wasn't connected. You can close this tab and try again from Kova.",
        )
    };
    format!(
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Kova: {title}</title>\
         <style>body{{font:15px system-ui,sans-serif;display:grid;place-items:center;height:90vh;\
         margin:0;color:#222;background:#fafafa}}@media(prefers-color-scheme:dark){{body{{\
         color:#eee;background:#1c1c1c}}}}h1{{font-size:20px;font-weight:600;margin:0 0 8px}}\
         </style></head><body><main><h1>{title}</h1><p>{text}</p></main></body></html>"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn get(port: u16, target: &str) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(
            stream,
            "GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        )
        .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    #[test]
    fn returns_the_code_when_state_matches() {
        assert_eq!(
            parse_callback("/dropbox?code=abc&state=s1", "/dropbox", "s1"),
            Callback::Code("abc".into())
        );
    }

    #[test]
    fn rejects_a_reply_for_another_sign_in() {
        assert_eq!(
            parse_callback("/dropbox?code=abc&state=other", "/dropbox", "s1"),
            Callback::Failed(CloudError::InvalidCallback)
        );
        assert_eq!(
            parse_callback("/dropbox?code=abc", "/dropbox", "s1"),
            Callback::Failed(CloudError::InvalidCallback)
        );
    }

    #[test]
    fn reports_a_denied_sign_in() {
        assert_eq!(
            parse_callback(
                "/dropbox?error=access_denied&error_description=x&state=s1",
                "/dropbox",
                "s1"
            ),
            Callback::Failed(CloudError::Denied)
        );
    }

    #[test]
    fn ignores_other_paths() {
        assert_eq!(
            parse_callback("/favicon.ico", "/dropbox", "s1"),
            Callback::Ignore
        );
    }

    #[test]
    fn decodes_percent_encoded_values() {
        assert_eq!(
            parse_callback("/dropbox?code=a%2Fb%3D&state=s%201", "/dropbox", "s 1"),
            Callback::Code("a/b=".into())
        );
    }

    #[test]
    fn receives_a_real_redirect_and_answers_the_browser() {
        let loopback = Loopback::bind(&[0], "/dropbox").unwrap();
        let port = loopback.port();
        assert_eq!(
            loopback.redirect_uri(),
            format!("http://127.0.0.1:{port}/dropbox")
        );
        let browser = thread::spawn(move || {
            let favicon = get(port, "/favicon.ico");
            let reply = get(port, "/dropbox?code=the-code&state=s1");
            (favicon, reply)
        });
        let cancel = AtomicBool::new(false);
        let code = loopback
            .wait("s1", &cancel, Duration::from_secs(10))
            .unwrap();
        assert_eq!(code, "the-code");
        let (favicon, reply) = browser.join().unwrap();
        assert!(favicon.starts_with("HTTP/1.1 404"));
        assert!(reply.starts_with("HTTP/1.1 200"));
        assert!(reply.contains("You can close this tab"));
        // Stopped listening once the reply arrived.
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
    }

    #[test]
    fn uses_the_next_port_when_the_first_is_taken() {
        let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let busy = taken.local_addr().unwrap().port();
        let loopback = Loopback::bind(&[busy, 0], "/dropbox").unwrap();
        assert_ne!(loopback.port(), busy);
        assert!(matches!(
            Loopback::bind(&[busy], "/dropbox"),
            Err(CloudError::PortsBusy)
        ));
    }

    #[test]
    fn stops_when_cancelled_or_out_of_time() {
        let cancel = Arc::new(AtomicBool::new(false));
        let loopback = Loopback::bind(&[0], "/dropbox").unwrap();
        let flag = cancel.clone();
        let canceller = thread::spawn(move || {
            thread::sleep(Duration::from_millis(150));
            flag.store(true, Ordering::Relaxed);
        });
        assert_eq!(
            loopback.wait("s1", &cancel, Duration::from_secs(10)),
            Err(CloudError::Cancelled)
        );
        canceller.join().unwrap();

        let loopback = Loopback::bind(&[0], "/dropbox").unwrap();
        assert_eq!(
            loopback.wait("s1", &AtomicBool::new(false), Duration::from_millis(50)),
            Err(CloudError::TimedOut)
        );
    }
}
