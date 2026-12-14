//! One job of work, and the visible-first queues the workers take them from.

use std::collections::{HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use crate::error::{CoreError, ErrorCode};
use crate::video_thumbs::{FailureKey, VideoControl};

use super::config::Thumbnail;

/// `set_visible` only drops stale work when more than this many jobs are queued.
pub(crate) const STALE_QUEUE_THRESHOLD: usize = 64;
/// A queued job that is not visible is stale once it has waited longer than this.
pub(crate) const STALE_JOB_AGE: Duration = Duration::from_secs(1);

/// When `set_visible` cancels queued, off-screen jobs.
#[derive(Debug, Clone, Copy)]
pub(crate) struct StalePolicy {
    pub(super) queue_threshold: usize,
    pub(super) max_age: Duration,
}

impl Default for StalePolicy {
    fn default() -> Self {
        Self {
            queue_threshold: STALE_QUEUE_THRESHOLD,
            max_age: STALE_JOB_AGE,
        }
    }
}
#[derive(Debug, Clone)]
pub(super) struct JobError {
    pub(super) code: ErrorCode,
    pub(super) message: String,
}

impl From<&CoreError> for JobError {
    fn from(error: &CoreError) -> Self {
        Self {
            code: error.code(),
            message: error.to_string(),
        }
    }
}
pub(super) struct Job {
    pub(super) key: String,
    pub(super) path: PathBuf,
    pub(super) path_key: String,
    pub(super) bucket: u32,
    pub(super) cache_stem: PathBuf,
    pub(super) queued_at: Instant,
    /// Set for video jobs: what to remember if the file cannot be decoded.
    pub(super) failure_key: Option<FailureKey>,
    /// The cancel flag a started video job's decoder polls (unused by photo jobs).
    pub(super) control: Arc<VideoControl>,
    pub(super) result: Mutex<Option<Result<Thumbnail, JobError>>>,
    pub(super) ready: Condvar,
}

impl Job {
    pub(super) fn complete(&self, outcome: Result<Thumbnail, JobError>) {
        if let Ok(mut result) = self.result.lock() {
            *result = Some(outcome);
        }
        self.ready.notify_all();
    }
}
/// Which pool of workers runs a job. A video job never takes a photo worker and a photo never
/// waits behind videos.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Lane {
    Photo,
    Video,
}

/// What a worker gets from its queue.
pub(super) enum Next {
    Job(Arc<Job>),
    Idle,
    Shutdown,
}

/// A visible-first queue of jobs. Photos and videos each have one; the ordering and the stale
/// dropping are this code for both.
pub(super) struct JobQueue {
    pub(super) jobs: Mutex<VecDeque<Arc<Job>>>,
    pub(super) ready: Condvar,
    /// Jobs a worker has started. Kept only for a queue whose started jobs can be interrupted
    /// (videos): photo decoding has no cancel point.
    running: Option<Mutex<Vec<Arc<Job>>>>,
}

impl JobQueue {
    pub(super) fn new(interruptible: bool) -> Self {
        Self {
            jobs: Mutex::new(VecDeque::new()),
            ready: Condvar::new(),
            running: interruptible.then(|| Mutex::new(Vec::new())),
        }
    }

    pub(super) fn push(&self, job: Arc<Job>) -> Result<(), CoreError> {
        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| CoreError::Internal("thumbnail queue lock poisoned".into()))?;
        jobs.push_back(job);
        drop(jobs);
        self.ready.notify_one();
        Ok(())
    }

    /// Wake every worker, for shutdown. Taking the lock first means a worker is either before
    /// its check (and sees the flag) or already waiting (and is woken).
    pub(super) fn wake_all(&self) {
        let _jobs = self.jobs.lock();
        self.ready.notify_all();
    }

    /// Block until a job is queued and take the first visible one, else the oldest. With
    /// `idle_after`, give up with `Idle` when nothing arrives for that long.
    pub(super) fn next(
        &self,
        shutdown: &AtomicBool,
        visible: &Mutex<HashSet<String>>,
        idle_after: Option<Duration>,
    ) -> Next {
        let Ok(jobs) = self.jobs.lock() else {
            return Next::Shutdown;
        };
        let nothing_to_do =
            |jobs: &mut VecDeque<Arc<Job>>| jobs.is_empty() && !shutdown.load(Ordering::SeqCst);
        let waited = match idle_after {
            Some(delay) => self
                .ready
                .wait_timeout_while(jobs, delay, nothing_to_do)
                .map(|(jobs, _)| jobs)
                .ok(),
            None => self.ready.wait_while(jobs, nothing_to_do).ok(),
        };
        let Some(mut jobs) = waited else {
            return Next::Shutdown;
        };
        if shutdown.load(Ordering::SeqCst) {
            return Next::Shutdown;
        }
        if jobs.is_empty() {
            return Next::Idle;
        }

        let visible = visible
            .lock()
            .map(|visible| visible.clone())
            .unwrap_or_default();
        let index = jobs
            .iter()
            .position(|job| visible.contains(&job.path_key))
            .unwrap_or(0);
        let Some(job) = jobs.remove(index) else {
            return Next::Idle;
        };
        if let Some(running) = &self.running
            && let Ok(mut running) = running.lock()
        {
            running.push(Arc::clone(&job));
        }
        Next::Job(job)
    }

    pub(super) fn finished(&self, job: &Arc<Job>) {
        if let Some(running) = &self.running
            && let Ok(mut running) = running.lock()
        {
            running.retain(|other| !Arc::ptr_eq(other, job));
        }
    }

    /// When more than `policy.queue_threshold` jobs are queued, remove the queued jobs that are
    /// off screen and old (returned, for the caller to finish) and ask the started ones that
    /// are off screen and old to stop (also returned).
    pub(super) fn drop_stale(
        &self,
        visible: &HashSet<String>,
        policy: &StalePolicy,
        now: Instant,
    ) -> (Vec<Arc<Job>>, Vec<Arc<Job>>) {
        let is_stale = |job: &Arc<Job>| {
            !visible.contains(&job.path_key) && now.duration_since(job.queued_at) > policy.max_age
        };

        let queued: Vec<Arc<Job>> = {
            let Ok(mut jobs) = self.jobs.lock() else {
                return (Vec::new(), Vec::new());
            };
            if jobs.len() <= policy.queue_threshold {
                return (Vec::new(), Vec::new());
            }
            let (stale, keep): (VecDeque<_>, VecDeque<_>) = jobs.drain(..).partition(is_stale);
            *jobs = keep;
            stale.into_iter().collect()
        };

        let interrupted: Vec<Arc<Job>> = self
            .running
            .as_ref()
            .and_then(|running| running.lock().ok())
            .map(|running| {
                running
                    .iter()
                    .filter(|job| is_stale(job))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        for job in &interrupted {
            job.control.interrupt();
        }
        (queued, interrupted)
    }
}
pub(super) fn wait_for_job(job: &Job) -> Result<Thumbnail, CoreError> {
    let mut result = job
        .result
        .lock()
        .map_err(|_| CoreError::Internal("thumbnail job lock poisoned".into()))?;

    loop {
        if let Some(outcome) = result.as_ref() {
            return outcome
                .clone()
                .map_err(|error| CoreError::from_code(error.code, error.message));
        }

        let (next, timeout) = job
            .ready
            .wait_timeout(result, Duration::from_secs(60))
            .map_err(|_| CoreError::Internal("thumbnail job lock poisoned".into()))?;
        result = next;

        if timeout.timed_out() && result.is_none() {
            return Err(CoreError::Internal("thumbnail generation timed out".into()));
        }
    }
}
