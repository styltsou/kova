//! One shared D3D11 device for hardware decoding.

use std::sync::Mutex;
use std::sync::PoisonError;

use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_SDK_VERSION,
    D3D11CreateDevice, ID3D11Device, ID3D11Multithread,
};
use windows::Win32::Graphics::Dxgi::IDXGIAdapter;
use windows::Win32::Media::MediaFoundation::{IMFDXGIDeviceManager, MFCreateDXGIDeviceManager};
use windows::core::Interface;

#[derive(Clone)]
pub(super) struct Gpu {
    device: ID3D11Device,
    pub(super) manager: IMFDXGIDeviceManager,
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
pub(super) fn shared_gpu() -> Option<Gpu> {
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
