//! Explorer's cached thumbnail, read without extracting one.

use std::ffi::c_void;

use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC,
    DeleteObject, GetDIBits, GetObjectW, HBITMAP, HDC, HGDIOBJ,
};
use windows::Win32::System::Com::IBindCtx;
use windows::Win32::UI::Shell::{
    IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_INCACHEONLY, SIIGBF_THUMBNAILONLY,
};
use windows::core::PCWSTR;

use crate::{Frame, pixels};

use super::backend::SourcePath;

/// A shell thumbnail larger than this on a side is not believed.
const MAX_BITMAP_SIDE: i32 = 16_384;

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
pub(super) fn shell_thumbnail(source: &SourcePath, max_edge: u32) -> Option<Frame> {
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
