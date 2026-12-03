//! Windows backend: the Shell thumbnail cache and Media Foundation.
//!
//! One source reader per request:
//!
//! ```text
//! IMFSourceReader (media source -> decoder -> video processor) -> one RGB32 sample
//! ```
//!
//! The video processor ("advanced video processing") converts to RGB32 and scales to the output
//! size we name. Rotation is switched off in it and applied here (`pixels::rotate_clockwise`), so
//! it happens exactly once whatever the processor's default is. Audio streams are deselected, so
//! nothing is read or decoded for them.
//!
//! Decoding is tried on the GPU first (a shared D3D11 device) and again in software if that fails
//! for any reason other than cancel or the deadline.
//!
//! Cancel and the deadline: `ReadSample`, opening and seeking are blocking calls that cannot be
//! interrupted (a stalled share can hold them for a long time). So each request runs on its own
//! short-lived thread, and the caller waits for it while watching `cancel`. On cancel or timeout
//! the caller returns at once; the thread stops at its next check and releases its objects.

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HMODULE, RECT, RPC_E_CHANGED_MODE, SIZE};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_SDK_VERSION,
    D3D11CreateDevice, ID3D11Device, ID3D11Multithread,
};
use windows::Win32::Graphics::Dxgi::IDXGIAdapter;
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC,
    DeleteObject, GetDIBits, GetObjectW, HBITMAP, HDC, HGDIOBJ,
};
use windows::Win32::Media::MediaFoundation::{
    IMF2DBuffer, IMF2DBuffer2, IMFAttributes, IMFDXGIDeviceManager, IMFMediaBuffer, IMFMediaType,
    IMFSample, IMFSourceReader, IMFSourceReaderEx, IMFTransform, IMFVideoProcessorControl,
    MF_ACCESSMODE_READ, MF_E_INVALID_FILE_FORMAT, MF_E_INVALIDMEDIATYPE, MF_E_INVALIDSTREAMNUMBER,
    MF_E_NO_MORE_TYPES, MF_E_TOPO_CODEC_NOT_FOUND, MF_E_UNSUPPORTED_BYTESTREAM_TYPE,
    MF_E_UNSUPPORTED_D3D_TYPE, MF_E_UNSUPPORTED_FORMAT, MF_E_UNSUPPORTED_SCHEME, MF_FILEFLAGS_NONE,
    MF_MT_DEFAULT_STRIDE, MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE,
    MF_MT_MINIMUM_DISPLAY_APERTURE, MF_MT_PIXEL_ASPECT_RATIO, MF_MT_SUBTYPE, MF_MT_VIDEO_ROTATION,
    MF_OPENMODE_FAIL_IF_NOT_EXIST, MF_PD_DURATION, MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS,
    MF_SOURCE_READER_ALL_STREAMS, MF_SOURCE_READER_D3D_MANAGER,
    MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING, MF_SOURCE_READER_FIRST_VIDEO_STREAM,
    MF_SOURCE_READER_MEDIASOURCE, MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED,
    MF_SOURCE_READERF_ENDOFSTREAM, MF_SOURCE_READERF_ERROR,
    MF_SOURCE_READERF_NATIVEMEDIATYPECHANGED, MF_VERSION, MF2DBuffer_LockFlags_Read,
    MFCreateAttributes, MFCreateDXGIDeviceManager, MFCreateFile, MFCreateMediaType,
    MFCreateSourceReaderFromByteStream, MFCreateSourceReaderFromURL,
    MFGetStrideForBitmapInfoHeader, MFMediaType_Video, MFSTARTUP_FULL, MFStartup,
    MFVideoFormat_RGB32, MFVideoInterlace_Progressive, ROTATION_NONE,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    COINIT_MULTITHREADED, CoIncrementMTAUsage, CoInitializeEx, CoUninitialize, IBindCtx,
};
use windows::Win32::UI::Shell::{
    IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_INCACHEONLY, SIIGBF_THUMBNAILONLY,
};
use windows::core::{GUID, Interface, PCWSTR};

use crate::pixels::{self, Rect};
use crate::{Frame, FrameBackend, FrameError, FrameRequest};

/// How often the waiting caller looks at `cancel`.
const POLL: Duration = Duration::from_millis(20);
/// Give up on one request after this long (a stalled network mount, a broken demuxer).
const DEADLINE: Duration = Duration::from_secs(15);
/// Decode threads alive at once. Only reached if many abandoned ones are stuck inside Windows.
const MAX_WORKERS: usize = 32;
/// Reads that return neither a frame nor the end of the stream before giving up.
const MAX_EMPTY_READS: u32 = 10_000;
/// Times the output is set up again because the source changed its format.
const MAX_RECONFIGURES: u32 = 3;
/// Transforms looked at when searching the reader's chain for the video processor.
const MAX_TRANSFORMS: u32 = 16;
/// A shell thumbnail larger than this on a side is not believed.
const MAX_BITMAP_SIDE: i32 = 16_384;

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

fn decode_error(what: &str) -> FrameError {
    FrameError::Decode(what.to_string())
}

/// Maps a failed call. Only the step and the HRESULT are kept: no text that could hold a path.
fn failed(step: &'static str) -> impl Fn(windows::core::Error) -> FrameError {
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
struct SourcePath {
    /// Without the `\\?\` prefix, which the Shell and the source resolver mishandle.
    plain: Vec<u16>,
    /// As given. Plain file APIs accept it, also beyond 260 characters.
    original: Vec<u16>,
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

// ---- Shell thumbnail cache --------------------------------------------------------------------

struct OwnedBitmap(HBITMAP);

impl Drop for OwnedBitmap {
    fn drop(&mut self) {
        // SAFETY: GetImage handed us this bitmap to delete.
        let _ = unsafe { DeleteObject(HGDIOBJ(self.0.0)) };
    }
}

struct MemoryDc(HDC);

impl Drop for MemoryDc {
    fn drop(&mut self) {
        // SAFETY: created by CreateCompatibleDC and owned by this guard.
        let _ = unsafe { DeleteDC(self.0) };
    }
}

/// Explorer's cached thumbnail, without extracting one.
fn shell_thumbnail(source: &SourcePath, max_edge: u32) -> Option<Frame> {
    let edge = i32::try_from(max_edge.max(1)).ok()?;
    // SAFETY: `source.plain` is zero terminated and outlives the call.
    let item: IShellItemImageFactory = unsafe {
        SHCreateItemFromParsingName(PCWSTR(source.plain.as_ptr()), None::<&IBindCtx>).ok()?
    };
    // SAFETY: a plain COM call; the returned bitmap is owned by the guard.
    let bitmap = OwnedBitmap(unsafe {
        item.GetImage(
            SIZE { cx: edge, cy: edge },
            SIIGBF_THUMBNAILONLY | SIIGBF_INCACHEONLY,
        )
        .ok()?
    });
    if bitmap.0.is_invalid() {
        return None;
    }
    let frame = bitmap_to_frame(&bitmap)?;
    (frame.width.max(frame.height) >= max_edge).then_some(frame)
}

fn bitmap_to_frame(bitmap: &OwnedBitmap) -> Option<Frame> {
    let mut info = BITMAP::default();
    let size = i32::try_from(size_of::<BITMAP>()).ok()?;
    // SAFETY: `info` is a BITMAP of exactly `size` bytes.
    let written = unsafe {
        GetObjectW(
            HGDIOBJ(bitmap.0.0),
            size,
            Some((&raw mut info).cast::<c_void>()),
        )
    };
    let (width, height) = (info.bmWidth, info.bmHeight.checked_abs()?);
    if written == 0
        || !(1..=MAX_BITMAP_SIDE).contains(&width)
        || !(1..=MAX_BITMAP_SIDE).contains(&height)
    {
        return None;
    }

    // SAFETY: a memory DC for the screen, deleted by the guard.
    let dc = MemoryDc(unsafe { CreateCompatibleDC(None) });
    if dc.0.is_invalid() {
        return None;
    }
    let mut header = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            // Negative: rows come back top-down, however the bitmap stores them.
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut data = vec![
        0_u8;
        (width as usize)
            .checked_mul(height as usize)?
            .checked_mul(4)?
    ];
    // SAFETY: `data` holds `height` rows of `width` 32-bit pixels, as the header asks, and the
    // bitmap is not selected into any DC.
    let lines = unsafe {
        GetDIBits(
            dc.0,
            bitmap.0,
            0,
            height as u32,
            Some(data.as_mut_ptr().cast::<c_void>()),
            &raw mut header,
            DIB_RGB_COLORS,
        )
    };
    if lines != height {
        return None;
    }
    pixels::premultiplied_bgra_to_rgba(&mut data);
    Some(Frame {
        width: width as u32,
        height: height as u32,
        rgba: data,
    })
}

// ---- Media Foundation -------------------------------------------------------------------------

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
struct Stop {
    /// The caller gave up (cancel or deadline) and has already returned.
    abandoned: Arc<AtomicBool>,
    deadline: Instant,
}

impl Stop {
    fn check(&self) -> Result<(), FrameError> {
        if self.abandoned.load(Ordering::Relaxed) {
            Err(FrameError::Cancelled)
        } else if Instant::now() >= self.deadline {
            Err(FrameError::TimedOut)
        } else {
            Ok(())
        }
    }
}

#[derive(Clone)]
struct Gpu {
    device: ID3D11Device,
    manager: IMFDXGIDeviceManager,
}

// SAFETY: D3D11 devices are free-threaded (and multithread protection is switched on before the
// device is shared), and the DXGI device manager exists to be shared between threads.
unsafe impl Send for Gpu {}

enum GpuState {
    Untried,
    Unavailable,
    Ready(Gpu),
}

/// One D3D11 device for all requests: creating one per thumbnail costs more than the decode.
/// `None` where there is no usable hardware; a removed device (driver update, reset) is replaced.
fn shared_gpu() -> Option<Gpu> {
    static GPU: Mutex<GpuState> = Mutex::new(GpuState::Untried);
    let mut state = GPU.lock().unwrap_or_else(PoisonError::into_inner);
    match &*state {
        GpuState::Unavailable => return None,
        // SAFETY: a plain query on a live device.
        GpuState::Ready(gpu) if unsafe { gpu.device.GetDeviceRemovedReason() }.is_ok() => {
            return Some(gpu.clone());
        }
        GpuState::Ready(_) | GpuState::Untried => {}
    }
    let created = create_gpu().ok().flatten();
    *state = match &created {
        Some(gpu) => GpuState::Ready(gpu.clone()),
        None => GpuState::Unavailable,
    };
    created
}

fn create_gpu() -> windows::core::Result<Option<Gpu>> {
    let mut device: Option<ID3D11Device> = None;
    // SAFETY: the out pointer is valid for the call; everything else is passed by value.
    unsafe {
        D3D11CreateDevice(
            None::<&IDXGIAdapter>,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )?;
    }
    let Some(device) = device else {
        return Ok(None);
    };
    let protection: ID3D11Multithread = device.cast()?;
    let mut token = 0;
    let mut manager: Option<IMFDXGIDeviceManager> = None;
    // SAFETY: valid out pointers; the device is alive while the manager takes its reference.
    unsafe {
        // The return value is the previous setting, not a status.
        let _ = protection.SetMultithreadProtected(true);
        MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
        let Some(manager) = manager else {
            return Ok(None);
        };
        manager.ResetDevice(&device, token)?;
        Ok(Some(Gpu { device, manager }))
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

fn reader_attributes(gpu: Option<&Gpu>) -> windows::core::Result<IMFAttributes> {
    let mut attributes: Option<IMFAttributes> = None;
    // SAFETY: valid out pointer, and attribute keys that are constants.
    unsafe {
        MFCreateAttributes(&mut attributes, 3)?;
        let attributes = attributes.ok_or_else(windows::core::Error::empty)?;
        attributes.SetUINT32(&MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING, 1)?;
        if let Some(gpu) = gpu {
            attributes.SetUnknown(&MF_SOURCE_READER_D3D_MANAGER, &gpu.manager)?;
            attributes.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
        }
        Ok(attributes)
    }
}

fn open_reader(source: &SourcePath, gpu: Option<&Gpu>) -> Result<IMFSourceReader, FrameError> {
    let attributes = reader_attributes(gpu).map_err(failed("setting up the reader"))?;
    // SAFETY: zero terminated strings that outlive the calls.
    let by_name =
        unsafe { MFCreateSourceReaderFromURL(PCWSTR(source.plain.as_ptr()), &attributes) };
    by_name.or_else(|first| {
        // The name is parsed as a URL, which can trip on some file names and on long paths.
        // Opening the file ourselves avoids that. The first error is the telling one.
        // SAFETY: as above.
        unsafe {
            MFCreateFile(
                MF_ACCESSMODE_READ,
                MF_OPENMODE_FAIL_IF_NOT_EXIST,
                MF_FILEFLAGS_NONE,
                PCWSTR(source.original.as_ptr()),
            )
            .and_then(|stream| MFCreateSourceReaderFromByteStream(&stream, &attributes))
        }
        .map_err(|_| failed("opening the video")(first))
    })
}

/// The video stream's index constant, as the reader methods take it.
const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;

/// What the output was set up to deliver.
#[derive(Clone, Copy)]
struct Output {
    /// Size asked of the video processor, before rotation.
    size: (u32, u32),
    /// Clockwise turn still to apply, in degrees.
    rotation: u32,
}

fn unpack(value: u64) -> (u32, u32) {
    ((value >> 32) as u32, value as u32)
}

fn pack(high: u32, low: u32) -> u64 {
    (u64::from(high) << 32) | u64::from(low)
}

fn frame_size(media: &IMFMediaType) -> Result<(u32, u32), FrameError> {
    // SAFETY: a plain attribute read.
    let size = unpack(
        unsafe { media.GetUINT64(&MF_MT_FRAME_SIZE) }.map_err(failed("reading the frame size"))?,
    );
    if size.0 == 0 || size.1 == 0 {
        return Err(decode_error("the video has no frame size"));
    }
    Ok(size)
}

/// The visible part of the coded frame, when the media type names one that fits.
fn display_aperture(media: &IMFMediaType, frame: (u32, u32)) -> Option<Rect> {
    let mut blob = [0_u8; 16];
    // SAFETY: the buffer length is passed with the buffer.
    unsafe { media.GetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, &mut blob, None) }.ok()?;
    pixels::parse_video_area(&blob, frame)
}

fn configure(reader: &IMFSourceReader, max_edge: u32) -> Result<Output, FrameError> {
    // SAFETY: plain reader and media type calls with constant keys.
    let native = unsafe { reader.GetNativeMediaType(VIDEO, 0) }
        .map_err(failed("reading the video format"))?;
    let coded = frame_size(&native)?;
    let shown = display_aperture(&native, coded)
        .map_or(coded, |area| (area.width as u32, area.height as u32));
    // SAFETY: as above.
    let par = unsafe { native.GetUINT64(&MF_MT_PIXEL_ASPECT_RATIO) }.map_or((1, 1), unpack);
    // SAFETY: as above.
    let rotation =
        pixels::normalize_rotation(unsafe { native.GetUINT32(&MF_MT_VIDEO_ROTATION) }.unwrap_or(0));
    let size = pixels::output_size(shown, par, max_edge);

    // SAFETY: as above.
    unsafe {
        let wanted = MFCreateMediaType().map_err(failed("creating the output format"))?;
        let describe = || -> windows::core::Result<()> {
            wanted.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            wanted.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)?;
            wanted.SetUINT64(&MF_MT_FRAME_SIZE, pack(size.0, size.1))?;
            wanted.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack(1, 1))?;
            wanted.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
        };
        describe().map_err(failed("describing the output format"))?;
        reader
            .SetCurrentMediaType(VIDEO, None, &wanted)
            .map_err(failed("choosing the output format"))?;
    }
    let output = Output { size, rotation };
    set_up_processor(reader, output)?;
    Ok(output)
}

/// Tells the reader's video processor not to rotate, because `frame_from_sample` does, and to
/// fill the whole output, so that rounding the output size leaves no black line. A chain without
/// a video processor does neither, so finding none is fine.
fn set_up_processor(reader: &IMFSourceReader, output: Output) -> Result<(), FrameError> {
    let reader: IMFSourceReaderEx = match reader.cast() {
        Ok(reader) => reader,
        // Without a way to the processor, only an unrotated video is certain to come out right.
        Err(_) if output.rotation == 0 => return Ok(()),
        Err(error) => return Err(failed("reaching the video processor")(error)),
    };
    let whole = RECT {
        left: 0,
        top: 0,
        right: i32::try_from(output.size.0).unwrap_or(i32::MAX),
        bottom: i32::try_from(output.size.1).unwrap_or(i32::MAX),
    };
    for index in 0..MAX_TRANSFORMS {
        let mut category = GUID::zeroed();
        let mut transform: Option<IMFTransform> = None;
        // SAFETY: valid out pointers. An error means there are no more transforms.
        let found = unsafe {
            reader.GetTransformForStream(VIDEO, index, Some(&mut category), &mut transform)
        };
        if found.is_err() {
            break;
        }
        let Some(control) = transform.and_then(|t| t.cast::<IMFVideoProcessorControl>().ok())
        else {
            continue;
        };
        // SAFETY: plain setters; the rectangle lives for the call.
        let (turned_off, _) = unsafe {
            (
                control.SetRotation(ROTATION_NONE),
                // Cosmetic only, so a refusal is not an error.
                control.SetDestinationRectangle(Some(&whole)),
            )
        };
        // Only matters for a rotated video, which would otherwise be turned twice.
        if output.rotation != 0 {
            turned_off.map_err(failed("switching off the processor's rotation"))?;
        }
    }
    Ok(())
}

/// The media source's duration in 100 ns units, when it knows it.
fn duration(reader: &IMFSourceReader) -> Option<u64> {
    // SAFETY: the returned PROPVARIANT is owned and cleared by its Drop.
    let value: PROPVARIANT = unsafe {
        reader.GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION)
    }
    .ok()?;
    u64::try_from(&value).ok().filter(|d| *d > 0)
}

/// Moves to `position` (100 ns units); the source lands on the keyframe at or before it.
fn seek(reader: &IMFSourceReader, position: i64) -> windows::core::Result<()> {
    let position = PROPVARIANT::from(position);
    // SAFETY: both arguments live for the call. The zero GUID selects 100 ns units.
    unsafe { reader.SetCurrentPosition(&GUID::zeroed(), &position) }
}

fn read_frame(
    source: &SourcePath,
    request: &FrameRequest,
    gpu: Option<&Gpu>,
    stop: &Stop,
) -> Result<Frame, FrameError> {
    stop.check()?;
    let reader = open_reader(source, gpu)?;
    stop.check()?;
    // SAFETY: plain stream selection calls.
    unsafe {
        reader
            .SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
            .map_err(failed("deselecting the streams"))?;
        reader.SetStreamSelection(VIDEO, true).map_err(|error| {
            if error.code() == MF_E_INVALIDSTREAMNUMBER {
                decode_error("the file has no video stream")
            } else {
                failed("selecting the video stream")(error)
            }
        })?;
    }
    let mut output = configure(&reader, request.max_edge)?;

    let mut target = i64::try_from(request.at_ms.saturating_mul(10_000)).unwrap_or(i64::MAX);
    if let Some(duration) = duration(&reader) {
        // Past the end there is no frame to find; land on the last keyframe instead.
        let last = i64::try_from(duration.saturating_sub(10_000)).unwrap_or(i64::MAX);
        target = target.min(last);
    }
    // A file that cannot seek still has its first frame; use that.
    let mut sought = target > 0 && seek(&reader, target).is_ok();

    let mut empty_reads = 0;
    let mut reconfigures = 0;
    let mut rotation_checked = false;
    loop {
        stop.check()?;
        let (mut stream, mut flags, mut timestamp) = (0_u32, 0_u32, 0_i64);
        let mut sample: Option<IMFSample> = None;
        // SAFETY: synchronous mode with valid out pointers.
        unsafe {
            reader.ReadSample(
                VIDEO,
                0,
                Some(&mut stream),
                Some(&mut flags),
                Some(&mut timestamp),
                Some(&mut sample),
            )
        }
        .map_err(failed("reading a frame"))?;
        stop.check()?;
        let has = |flag: i32| flags & flag as u32 != 0;

        if has(MF_SOURCE_READERF_ERROR.0) {
            return Err(decode_error("the source reader reported an error"));
        }
        if has(MF_SOURCE_READERF_NATIVEMEDIATYPECHANGED.0) {
            reconfigures += 1;
            if reconfigures > MAX_RECONFIGURES {
                return Err(decode_error("the video format keeps changing"));
            }
            output = configure(&reader, request.max_edge)?;
            sought = seek(&reader, target.max(0)).is_ok() && target > 0;
            continue;
        }
        if has(MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0)
            && output.rotation != 0
            && !rotation_checked
        {
            // The processor may have been set up again with its default rotation: switch it
            // off once more and read the frame again.
            rotation_checked = true;
            set_up_processor(&reader, output)?;
            if seek(&reader, target.max(0)).is_ok() {
                sought = target > 0;
                continue;
            }
        }
        if let Some(sample) = sample {
            return frame_from_sample(&reader, &sample, output);
        }
        if has(MF_SOURCE_READERF_ENDOFSTREAM.0) {
            // The seek landed after the last frame; the first one is better than none.
            if sought && seek(&reader, 0).is_ok() {
                sought = false;
                continue;
            }
            return Err(decode_error("the video ended before a frame"));
        }
        // A stream tick (a gap) or a format change without a frame: read on.
        empty_reads += 1;
        if empty_reads > MAX_EMPTY_READS {
            return Err(decode_error("the video produced no frame"));
        }
    }
}

fn frame_from_sample(
    reader: &IMFSourceReader,
    sample: &IMFSample,
    output: Output,
) -> Result<Frame, FrameError> {
    // SAFETY: plain reader, sample and media type calls.
    let current = unsafe { reader.GetCurrentMediaType(VIDEO) }
        .map_err(failed("reading the output format"))?;
    let coded = frame_size(&current)?;
    // Normally the size we asked for. If the processor delivered another, take its visible part
    // and scale that here.
    let visible = if coded == output.size {
        None
    } else {
        display_aperture(&current, coded)
    }
    .unwrap_or_else(|| Rect::full(coded.0 as usize, coded.1 as usize));
    // SAFETY: as above. The attribute is a signed stride stored as UINT32.
    let stride = unsafe {
        current
            .GetUINT32(&MF_MT_DEFAULT_STRIDE)
            .map(|stride| stride as i32)
            .or_else(|_| MFGetStrideForBitmapInfoHeader(MFVideoFormat_RGB32.data1, coded.0))
    }
    .map_err(failed("finding the row stride"))?;
    // SAFETY: as above. A single buffer is taken as it is, which keeps its 2D interface.
    let buffer = unsafe {
        sample.GetBufferCount().and_then(|count| {
            if count == 1 {
                sample.GetBufferByIndex(0)
            } else {
                sample.ConvertToContiguousBuffer()
            }
        })
    }
    .map_err(failed("reading the frame buffer"))?;

    let mut rgba = copy_buffer(&buffer, coded, stride as isize, visible)?;
    let delivered = (visible.width as u32, visible.height as u32);
    if delivered != output.size {
        rgba = pixels::resize_rgba(&rgba, delivered, output.size)
            .ok_or_else(|| decode_error("the frame could not be scaled"))?;
    }
    let (rgba, width, height) =
        pixels::rotate_clockwise(rgba, output.size.0, output.size.1, output.rotation)
            .ok_or_else(|| decode_error("the frame has an unexpected layout"))?;
    Ok(Frame {
        width,
        height,
        rgba,
    })
}

/// Unlocks a locked buffer on every path out.
enum Lock<'a> {
    Planar(&'a IMF2DBuffer),
    Linear(&'a IMFMediaBuffer),
}

impl Drop for Lock<'_> {
    fn drop(&mut self) {
        // SAFETY: constructed only after the matching lock call succeeded.
        let _ = unsafe {
            match self {
                Self::Planar(buffer) => buffer.Unlock2D(),
                Self::Linear(buffer) => buffer.Unlock(),
            }
        };
    }
}

/// Copies `visible` out of a locked RGB32 buffer of `coded` size as RGBA. Through the 2D
/// interface the buffer itself says where the top row is and how far apart rows are; a plain
/// buffer relies on the media type's stride, negative meaning bottom-up.
fn copy_buffer(
    buffer: &IMFMediaBuffer,
    coded: (u32, u32),
    type_stride: isize,
    visible: Rect,
) -> Result<Vec<u8>, FrameError> {
    let (width, rows) = (coded.0 as usize, coded.1 as usize);
    let layout = || decode_error("the frame has an unexpected layout");

    if let Ok(planar) = buffer.cast::<IMF2DBuffer>() {
        let mut top_row: *mut u8 = std::ptr::null_mut();
        let mut pitch = 0_i32;
        // The newer interface also reports the memory's bounds.
        let sized = buffer.cast::<IMF2DBuffer2>().ok();
        let mut bounds_start: *mut u8 = std::ptr::null_mut();
        let mut bounds_len = 0_u32;
        // SAFETY: valid out pointers; unlocked by the guard below.
        unsafe {
            match &sized {
                Some(sized) => sized.Lock2DSize(
                    MF2DBuffer_LockFlags_Read,
                    &mut top_row,
                    &mut pitch,
                    &mut bounds_start,
                    &mut bounds_len,
                ),
                None => planar.Lock2D(&mut top_row, &mut pitch),
            }
        }
        .map_err(failed("locking the frame"))?;
        let _lock = Lock::Planar(&planar);

        let span = pixels::plane_span(pitch as isize, width, rows).ok_or_else(layout)?;
        if top_row.is_null() {
            return Err(layout());
        }
        let lowest = top_row.wrapping_offset(span.start);
        if sized.is_some() {
            let first = lowest.addr();
            let start = bounds_start.addr();
            if first < start || first - start + span.len > bounds_len as usize {
                return Err(layout());
            }
        }
        // SAFETY: while locked, the buffer holds `rows` rows of at least `width` pixels spaced
        // `pitch` bytes apart from `top_row`; the span covers exactly those.
        let data = unsafe { std::slice::from_raw_parts(lowest, span.len) };
        return pixels::bgrx_to_rgba(data, span.top, pitch as isize, visible).ok_or_else(layout);
    }

    let mut start: *mut u8 = std::ptr::null_mut();
    let mut length = 0_u32;
    // SAFETY: valid out pointers; unlocked by the guard below.
    unsafe { buffer.Lock(&mut start, None, Some(&mut length)) }
        .map_err(failed("locking the frame"))?;
    let _lock = Lock::Linear(buffer);
    let span = pixels::plane_span(type_stride, width, rows).ok_or_else(layout)?;
    if start.is_null() || (length as usize) < span.len {
        return Err(layout());
    }
    // SAFETY: the locked buffer has `length` readable bytes from `start`.
    let data = unsafe { std::slice::from_raw_parts(start, length as usize) };
    pixels::bgrx_to_rgba(data, span.top, type_stride, visible).ok_or_else(layout)
}
