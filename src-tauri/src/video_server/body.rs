//! The streamed response body: bounded channel, one positioned read per chunk.

use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use bytes::Bytes;
use gallery_core::media::VideoReader;
use http_body::{Body, Frame, SizeHint};
use tokio::sync::mpsc;

use super::activity::ActivityGuard;

/// Size of one positioned read, and so of one body frame.
const CHUNK_BYTES: usize = 256 * 1024;

/// Chunks queued between the reader and the connection. Small, so a slow client stalls reads.
const QUEUE_CHUNKS: usize = 2;

/// Read `length` bytes from `start` in [`CHUNK_BYTES`] pieces, one blocking read per piece. The
/// queue is bounded, so a slow client stops the reads; a dropped receiver ends the task.
pub(super) fn stream(
    reader: Arc<VideoReader>,
    start: u64,
    length: u64,
) -> mpsc::Receiver<io::Result<Bytes>> {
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
pub(super) struct VideoBody {
    receiver: Option<mpsc::Receiver<io::Result<Bytes>>>,
    remaining: u64,
    _guard: Option<ActivityGuard>,
}

impl VideoBody {
    /// No bytes follow. `length` is what a `HEAD` response advertises.
    pub(super) fn empty(length: u64) -> Self {
        Self {
            receiver: None,
            remaining: length,
            _guard: None,
        }
    }

    pub(super) fn streaming(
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
