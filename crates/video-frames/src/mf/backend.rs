//! The backend itself: startup, one request's lifetime, workers, and the COM/path helpers.

use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows::Win32::Media::MediaFoundation::{
    MF_E_INVALID_FILE_FORMAT, MF_E_INVALIDMEDIATYPE, MF_E_NO_MORE_TYPES, MF_E_TOPO_CODEC_NOT_FOUND,
    MF_E_UNSUPPORTED_BYTESTREAM_TYPE, MF_E_UNSUPPORTED_D3D_TYPE, MF_E_UNSUPPORTED_FORMAT,
    MF_E_UNSUPPORTED_SCHEME, MF_VERSION, MFSTARTUP_FULL, MFStartup,
};
use windows::Win32::System::Com::{
    COINIT_MULTITHREADED, CoIncrementMTAUsage, CoInitializeEx, CoUninitialize,
};

use crate::pixels;
use crate::{Frame, FrameBackend, FrameError, FrameRequest};

use super::frame::read_frame;
use super::gpu::shared_gpu;
use super::shell::shell_thumbnail;

/// How often the waiting caller looks at `cancel`.
const POLL: Duration = Duration::from_millis(20);
/// Give up on one request after this long (a stalled network mount, a broken demuxer).
const DEADLINE: Duration = Duration::from_secs(15);
/// Decode threads alive at once. Only reached if many abandoned ones are stuck inside Windows.
const MAX_WORKERS: usize = 32;
pub(crate) struct MfBackend;

/// Starts Media Foundation on first use, once for the process (it is never shut down). `None`
/// when it cannot start.
pub(crate) fn backend() -> Option<Arc<dyn FrameBackend>> {
    static BACKEND: OnceLock<Option<Arc<MfBackend>>> = OnceLock::new();
    BACKEND
        .get_or_init(|| {
            // SAFETY: plain process-wide initialization calls without pointers of ours. The MTA
            // cookie is deliberately never released: it keeps the multithreaded apartment alive
            // while the short-lived decode threads come and go.
            unsafe {
                let _mta = CoIncrementMTAUsage().ok()?;
                MFStartup(MF_VERSION, MFSTARTUP_FULL).ok()?;
            }
            Some(Arc::new(MfBackend))
        })
        .clone()
        .map(|backend| backend as Arc<dyn FrameBackend>)
}

impl FrameBackend for MfBackend {
    fn cached(&self, path: &Path, max_edge: u32) -> Option<Frame> {
        let source = SourcePath::new(path)?;
        // Declared first so it outlives every COM object below.
        let _com = ComGuard::new()?;
        shell_thumbnail(&source, max_edge)
    }

    fn decode(
        &self,
        path: &Path,
        request: &FrameRequest,
        cancel: &AtomicBool,
    ) -> Result<Frame, FrameError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(FrameError::Cancelled);
        }
        let source =
            SourcePath::new(path).ok_or_else(|| decode_error("the path cannot be used"))?;
        let slot = WorkerSlot::take()
            .ok_or_else(|| decode_error("too many video decoders are still busy"))?;
        let deadline = Instant::now() + DEADLINE;
        let stop = Stop {
            abandoned: Arc::new(AtomicBool::new(false)),
            deadline,
        };
        let abandoned = Arc::clone(&stop.abandoned);
        let request = *request;
        let (send, receive) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("kova-mf-decode".into())
            .spawn(move || {
                let _slot = slot;
                let com = ComGuard::new();
                let result = match com {
                    Some(_) => decode_on_this_thread(&source, &request, &stop),
                    None => Err(decode_error("COM could not be initialized")),
                };
                // Nobody listens after a cancel or a timeout.
                let _ = send.send(result);
            })
            .map_err(|_| decode_error("could not start a decoder thread"))?;

        loop {
            match receive.recv_timeout(POLL) {
                Ok(result) => return result,
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(decode_error("the decoder thread stopped"));
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            let give_up = if cancel.load(Ordering::Relaxed) {
                FrameError::Cancelled
            } else if Instant::now() >= deadline {
                FrameError::TimedOut
            } else {
                continue;
            };
            abandoned.store(true, Ordering::Relaxed);
            return Err(give_up);
        }
    }
}

pub(super) fn decode_error(what: &str) -> FrameError {
    FrameError::Decode(what.to_string())
}

/// Maps a failed call. Only the step and the HRESULT are kept: no text that could hold a path.
pub(super) fn failed(step: &'static str) -> impl Fn(windows::core::Error) -> FrameError {
    move |error| {
        let code = error.code();
        let unsupported = [
            MF_E_TOPO_CODEC_NOT_FOUND,
            MF_E_UNSUPPORTED_BYTESTREAM_TYPE,
            MF_E_INVALIDMEDIATYPE,
            MF_E_UNSUPPORTED_FORMAT,
            MF_E_UNSUPPORTED_SCHEME,
            MF_E_UNSUPPORTED_D3D_TYPE,
            MF_E_NO_MORE_TYPES,
        ]
        .contains(&code);
        if unsupported {
            FrameError::Unsupported
        } else if code == MF_E_INVALID_FILE_FORMAT {
            decode_error("the file is damaged or not a video")
        } else {
            FrameError::Decode(format!("{step} failed (HRESULT 0x{:08X})", code.0))
        }
    }
}

/// A file path in the two spellings Windows APIs need, each zero terminated.
pub(super) struct SourcePath {
    /// Without the `\\?\` prefix, which the Shell and the source resolver mishandle.
    pub(super) plain: Vec<u16>,
    /// As given. Plain file APIs accept it, also beyond 260 characters.
    pub(super) original: Vec<u16>,
}

impl SourcePath {
    fn new(path: &Path) -> Option<Self> {
        let absolute = std::path::absolute(path).ok()?;
        let mut original: Vec<u16> = absolute.as_os_str().encode_wide().collect();
        if original.contains(&0) {
            return None;
        }
        let mut plain = pixels::strip_verbatim_prefix(&original);
        plain.push(0);
        original.push(0);
        Some(Self { plain, original })
    }
}

/// COM on the current thread for as long as the guard lives.
struct ComGuard {
    uninitialize: bool,
}

impl ComGuard {
    fn new() -> Option<Self> {
        // SAFETY: balanced by CoUninitialize in `drop`, on the same thread.
        let result = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if result.is_ok() {
            Some(Self { uninitialize: true })
        } else if result == RPC_E_CHANGED_MODE {
            // The thread already has another apartment; COM works, and it is not ours to end.
            Some(Self {
                uninitialize: false,
            })
        } else {
            None
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.uninitialize {
            // SAFETY: this guard's successful CoInitializeEx.
            unsafe { CoUninitialize() };
        }
    }
}
static LIVE_WORKERS: AtomicUsize = AtomicUsize::new(0);

/// One place among `MAX_WORKERS`, given back when the thread that holds it ends.
struct WorkerSlot;

impl WorkerSlot {
    fn take() -> Option<Self> {
        // Built before the check, so dropping it undoes the increment when there is no room.
        let live = LIVE_WORKERS.fetch_add(1, Ordering::SeqCst);
        let slot = Self;
        (live < MAX_WORKERS).then_some(slot)
    }
}

impl Drop for WorkerSlot {
    fn drop(&mut self) {
        LIVE_WORKERS.fetch_sub(1, Ordering::SeqCst);
    }
}

/// What a decode thread checks between blocking calls.
pub(super) struct Stop {
    /// The caller gave up (cancel or deadline) and has already returned.
    abandoned: Arc<AtomicBool>,
    deadline: Instant,
}

impl Stop {
    pub(super) fn check(&self) -> Result<(), FrameError> {
        if self.abandoned.load(Ordering::Relaxed) {
            Err(FrameError::Cancelled)
        } else if Instant::now() >= self.deadline {
            Err(FrameError::TimedOut)
        } else {
            Ok(())
        }
    }
}
fn decode_on_this_thread(
    source: &SourcePath,
    request: &FrameRequest,
    stop: &Stop,
) -> Result<Frame, FrameError> {
    stop.check()?;
    if let Some(gpu) = shared_gpu() {
        match read_frame(source, request, Some(&gpu), stop) {
            Ok(frame) => return Ok(frame),
            Err(error @ (FrameError::Cancelled | FrameError::TimedOut)) => return Err(error),
            // Drivers fail in many ways; software decoding gets its own try.
            Err(_) => {}
        }
    }
    read_frame(source, request, None, stop)
}
