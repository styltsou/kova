//! When the server was last used, and the watchdog that stops it once idle.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::server::Slot;

/// When the server was last used, and how many responses are still being sent.
pub(super) struct Activity {
    last: Mutex<Instant>,
    in_flight: AtomicUsize,
}

impl Activity {
    pub(super) fn new() -> Self {
        Self {
            last: Mutex::new(Instant::now()),
            in_flight: AtomicUsize::new(0),
        }
    }

    pub(super) fn touch(&self) {
        if let Ok(mut last) = self.last.lock() {
            *last = Instant::now();
        }
    }

    pub(super) fn begin(self: &Arc<Self>) -> ActivityGuard {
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
pub(super) struct ActivityGuard(Arc<Activity>);

impl Drop for ActivityGuard {
    fn drop(&mut self) {
        self.0.in_flight.fetch_sub(1, Ordering::SeqCst);
        self.0.touch();
    }
}
/// Clear the slot (which stops the listener) once the server has been idle for `idle`.
pub(super) async fn watchdog(slot: Slot, token: String, activity: Arc<Activity>, idle: Duration) {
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
