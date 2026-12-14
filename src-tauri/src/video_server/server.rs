//! The listener, the lazily started server and its shared state.

use std::convert::Infallible;
use std::future::poll_fn;
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::pin::pin;
use std::sync::Arc;
use std::task::Poll;
use std::time::Duration;

use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use tokio::net::TcpListener;
use tokio::sync::Notify;

use crate::dto::ApiError;

use super::activity::{Activity, watchdog};
use super::request::handle;

/// How long the server stays up with no request and nothing in flight.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);

pub(super) type Slot = Arc<tokio::sync::Mutex<Option<Running>>>;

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
pub(super) struct Running {
    url: String,
    pub(super) token: String,
    activity: Arc<Activity>,
    stop: Arc<Notify>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.stop.notify_one();
    }
}
/// What every connection needs to answer a request.
pub(super) struct Shared {
    pub(super) token: String,
    pub(super) host: String,
    pub(super) activity: Arc<Activity>,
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
