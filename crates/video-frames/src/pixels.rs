//! Platform-independent helpers for the Windows backend: pixel buffers, sizes and paths.
//!
//! Nothing here calls the OS, so the tests run on any machine.

/// A rectangle in pixels inside a plane.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rect {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

impl Rect {
    pub(crate) fn full(width: usize, height: usize) -> Self {
        Self {
            x: 0,
            y: 0,
            width,
            height,
        }
    }
}

/// Where the memory of a 32-bit plane lies when its top row and a signed stride are known.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Span {
    /// Offset of the lowest address from the top row. Zero or negative.
    pub start: isize,
    /// Bytes from the lowest address to the end of the highest row.
    pub len: usize,
    /// Offset of the top row from the lowest address.
    pub top: usize,
}

/// The memory covered by `rows` rows of `width` 32-bit pixels. A negative stride means the
/// image is stored bottom-up: the top row has the highest address. `None` for an empty plane, a
/// stride shorter than a row, or sizes that overflow.
pub(crate) fn plane_span(stride: isize, width: usize, rows: usize) -> Option<Span> {
    let row = width.checked_mul(4)?;
    if width == 0 || rows == 0 || stride.unsigned_abs() < row {
        return None;
    }
    let extent = stride.unsigned_abs().checked_mul(rows - 1)?;
    let len = extent.checked_add(row)?;
    isize::try_from(len).ok()?;
    let (start, top) = if stride < 0 {
        (-(extent as isize), extent)
    } else {
        (0, 0)
    };
    Some(Span { start, len, top })
}

/// Copies `crop` out of a BGRX plane into tightly packed, opaque, top-down RGBA. `top` is the
/// index in `data` of the first byte of the top row; row `y` starts at `top + y * stride`.
/// `None` when the crop is empty or reaches outside `data`.
pub(crate) fn bgrx_to_rgba(data: &[u8], top: usize, stride: isize, crop: Rect) -> Option<Vec<u8>> {
    let row = crop.width.checked_mul(4)?;
    let left = crop.x.checked_mul(4)?;
    if crop.width == 0 || crop.height == 0 || stride.unsigned_abs() < left.checked_add(row)? {
        return None;
    }
    let row_start = |y: usize| -> Option<usize> {
        let line = isize::try_from(crop.y.checked_add(y)?).ok()?;
        let offset = isize::try_from(top)
            .ok()?
            .checked_add(line.checked_mul(stride)?)?
            .checked_add(isize::try_from(left).ok()?)?;
        let offset = usize::try_from(offset).ok()?;
        (offset.checked_add(row)? <= data.len()).then_some(offset)
    };
    // The first and last rows bound all the others, so check them before allocating.
    row_start(0)?;
    row_start(crop.height - 1)?;

    let mut rgba = Vec::with_capacity(row.checked_mul(crop.height)?);
    for y in 0..crop.height {
        let start = row_start(y)?;
        for pixel in data[start..start + row].as_chunks::<4>().0 {
            // The fourth byte of RGB32 is undefined (often 0), so it is not copied.
            rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
        }
    }
    Some(rgba)
}

/// Turns a premultiplied BGRA buffer into straight RGBA in place. A bitmap whose alpha is zero
/// everywhere has no alpha channel at all, so it becomes opaque instead of invisible.
pub(crate) fn premultiplied_bgra_to_rgba(data: &mut [u8]) {
    let (pixels, _) = data.as_chunks_mut::<4>();
    let has_alpha = pixels.iter().any(|p| p[3] != 0);
    for pixel in pixels {
        let [b, g, r, a] = *pixel;
        *pixel = if !has_alpha {
            [r, g, b, 255]
        } else {
            [
                unpremultiply(r, a),
                unpremultiply(g, a),
                unpremultiply(b, a),
                a,
            ]
        };
    }
}

fn unpremultiply(channel: u8, alpha: u8) -> u8 {
    if alpha == 0 {
        return 0;
    }
    let alpha = u32::from(alpha);
    ((u32::from(channel) * 255 + alpha / 2) / alpha).min(255) as u8
}

/// The size to decode at, before rotation: square pixels, the longest edge at most `max_edge`,
/// never larger than the source in either direction. A non-square pixel aspect ratio is applied
/// by shrinking one side.
pub(crate) fn output_size(source: (u32, u32), par: (u32, u32), max_edge: u32) -> (u32, u32) {
    let (num, den) = if par.0 == 0 || par.1 == 0 {
        (1, 1)
    } else {
        (u128::from(par.0), u128::from(par.1))
    };
    // Displayed size is (width, height) / base.
    let base = num.max(den);
    let width = u128::from(source.0.max(1)) * num;
    let height = u128::from(source.1.max(1)) * den;
    let edge = u128::from(max_edge.max(1));
    let long = width.max(height);
    let (scale_num, scale_den) = if long > edge * base {
        (edge, long)
    } else {
        (1, base)
    };
    let scaled = |side: u128| {
        let value = (side * scale_num + scale_den / 2) / scale_den;
        u32::try_from(value.max(1)).unwrap_or(u32::MAX)
    };
    (scaled(width), scaled(height))
}

/// Parses an `MFVideoArea` blob (two 16.16 fixed-point offsets, then a width and a height) into a
/// rectangle inside a `frame` sized plane. `None` when it is short, empty or reaches outside.
pub(crate) fn parse_video_area(blob: &[u8], frame: (u32, u32)) -> Option<Rect> {
    let blob: &[u8; 16] = blob.get(..16)?.try_into().ok()?;
    // Each offset is { fract: u16, value: i16 }; the fraction is dropped.
    let x = i16::from_le_bytes([blob[2], blob[3]]);
    let y = i16::from_le_bytes([blob[6], blob[7]]);
    let width = i32::from_le_bytes([blob[8], blob[9], blob[10], blob[11]]);
    let height = i32::from_le_bytes([blob[12], blob[13], blob[14], blob[15]]);
    let x = u32::try_from(x).ok()?;
    let y = u32::try_from(y).ok()?;
    let width = u32::try_from(width).ok().filter(|w| *w > 0)?;
    let height = u32::try_from(height).ok().filter(|h| *h > 0)?;
    if x.checked_add(width)? > frame.0 || y.checked_add(height)? > frame.1 {
        return None;
    }
    Some(Rect {
        x: x as usize,
        y: y as usize,
        width: width as usize,
        height: height as usize,
    })
}

/// Area-averaging resize of tightly packed RGBA. A safety net for a video processor that returns
/// a different size from the one asked for. `None` for empty sizes or a short buffer.
pub(crate) fn resize_rgba(rgba: &[u8], from: (u32, u32), to: (u32, u32)) -> Option<Vec<u8>> {
    let (sw, sh) = (from.0 as usize, from.1 as usize);
    let (dw, dh) = (to.0 as usize, to.1 as usize);
    if sw == 0
        || sh == 0
        || dw == 0
        || dh == 0
        || rgba.len() < sw.checked_mul(sh)?.checked_mul(4)?
    {
        return None;
    }
    // The source pixels one destination pixel covers; at least one.
    let range = |i: usize, source: usize, target: usize| {
        let start = i * source / target;
        let end = ((i + 1) * source).div_ceil(target);
        start..end.clamp(start + 1, source)
    };
    let mut out = Vec::with_capacity(dw.checked_mul(dh)?.checked_mul(4)?);
    for y in 0..dh {
        for x in 0..dw {
            let mut sum = [0_u64; 4];
            let mut count = 0_u64;
            for sy in range(y, sh, dh) {
                for sx in range(x, sw, dw) {
                    let at = (sy * sw + sx) * 4;
                    for (total, value) in sum.iter_mut().zip(&rgba[at..at + 4]) {
                        *total += u64::from(*value);
                    }
                    count += 1;
                }
            }
            out.extend(sum.map(|total| ((total + count / 2) / count) as u8));
        }
    }
    Some(out)
}

/// `MF_MT_VIDEO_ROTATION` as 0, 90, 180 or 270. Anything else is treated as no rotation.
pub(crate) fn normalize_rotation(degrees: u32) -> u32 {
    match degrees % 360 {
        turn @ (90 | 180 | 270) => turn,
        _ => 0,
    }
}

/// Rotates tightly packed RGBA clockwise by 0, 90, 180 or 270 degrees and returns the new
/// buffer and its size. `None` when the buffer does not match the size.
pub(crate) fn rotate_clockwise(
    rgba: Vec<u8>,
    width: u32,
    height: u32,
    degrees: u32,
) -> Option<(Vec<u8>, u32, u32)> {
    let (w, h) = (width as usize, height as usize);
    if rgba.len() != w.checked_mul(h)?.checked_mul(4)? {
        return None;
    }
    let turn = normalize_rotation(degrees);
    if turn == 0 || rgba.is_empty() {
        return Some((rgba, width, height));
    }
    let (new_width, new_height) = if turn == 180 {
        (width, height)
    } else {
        (height, width)
    };
    let nw = new_width as usize;
    let mut out = vec![0; rgba.len()];
    for (index, pixel) in rgba.as_chunks::<4>().0.iter().enumerate() {
        let (x, y) = (index % w, index / w);
        let (nx, ny) = match turn {
            90 => (h - 1 - y, x),
            180 => (w - 1 - x, h - 1 - y),
            _ => (y, w - 1 - x),
        };
        let at = (ny * nw + nx) * 4;
        out[at..at + 4].copy_from_slice(pixel);
    }
    Some((out, new_width, new_height))
}

/// Removes the verbatim prefix from a canonical Windows path (UTF-16, no terminating zero), for
/// the Shell and Media Foundation: `\\?\C:\a` becomes `C:\a` and `\\?\UNC\server\share` becomes
/// `\\server\share`. Other verbatim forms (volume GUIDs, devices) have no short spelling and are
/// returned unchanged.
pub(crate) fn strip_verbatim_prefix(path: &[u16]) -> Vec<u16> {
    const BACKSLASH: u16 = b'\\' as u16;
    let ascii = |unit: u16| u8::try_from(unit).ok().filter(u8::is_ascii);
    let is = |units: &[u16], text: &str| {
        units.len() == text.len()
            && units
                .iter()
                .zip(text.bytes())
                .all(|(unit, byte)| ascii(*unit).is_some_and(|u| u.eq_ignore_ascii_case(&byte)))
    };
    let Some((prefix, rest)) = path.split_at_checked(4) else {
        return path.to_vec();
    };
    if !is(prefix, r"\\?\") {
        return path.to_vec();
    }
    if let Some((unc, share)) = rest.split_at_checked(4)
        && is(unc, r"UNC\")
    {
        let mut out = vec![BACKSLASH, BACKSLASH];
        out.extend_from_slice(share);
        return out;
    }
    let is_drive = matches!(
        rest,
        [letter, colon, slash, ..]
            if ascii(*letter).is_some_and(|l| l.is_ascii_alphabetic())
                && *colon == u16::from(b':')
                && *slash == BACKSLASH
    );
    if is_drive {
        rest.to_vec()
    } else {
        path.to_vec()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A BGRX plane whose pixel (x, y) is B = x, G = y, R = 200, X = 0.
    fn plane(width: usize, rows: usize, stride: isize) -> (Vec<u8>, usize) {
        let span = plane_span(stride, width, rows).unwrap();
        let mut data = vec![0xEE; span.len];
        for y in 0..rows {
            let start = (span.top as isize + y as isize * stride) as usize;
            for x in 0..width {
                data[start + x * 4..start + x * 4 + 4].copy_from_slice(&[x as u8, y as u8, 200, 0]);
            }
        }
        (data, span.top)
    }

    fn expected(crop: Rect) -> Vec<u8> {
        (crop.y..crop.y + crop.height)
            .flat_map(|y| {
                (crop.x..crop.x + crop.width).flat_map(move |x| [200, y as u8, x as u8, 255])
            })
            .collect()
    }

    #[test]
    fn a_top_down_span_starts_at_the_top_row() {
        let span = plane_span(16, 3, 4).unwrap();
        assert_eq!(
            span,
            Span {
                start: 0,
                len: 3 * 16 + 12,
                top: 0
            }
        );
    }

    #[test]
    fn a_bottom_up_span_reaches_below_the_top_row() {
        let span = plane_span(-16, 3, 4).unwrap();
        assert_eq!(
            span,
            Span {
                start: -48,
                len: 60,
                top: 48
            }
        );
        assert_eq!(plane_span(-12, 3, 1).unwrap().start, 0);
    }

    #[test]
    fn impossible_spans_are_refused() {
        assert_eq!(plane_span(8, 3, 4), None);
        assert_eq!(plane_span(-8, 3, 4), None);
        assert_eq!(plane_span(16, 0, 4), None);
        assert_eq!(plane_span(16, 3, 0), None);
        assert_eq!(plane_span(isize::MAX, 3, 3), None);
    }

    #[test]
    fn rows_are_copied_in_display_order_for_both_stride_signs_and_with_padding() {
        for stride in [16, 20, -16, -20] {
            let (data, top) = plane(4, 3, stride);
            let crop = Rect::full(4, 3);
            assert_eq!(
                bgrx_to_rgba(&data, top, stride, crop).unwrap(),
                expected(crop),
                "stride {stride}"
            );
        }
    }

    #[test]
    fn a_crop_takes_only_its_pixels() {
        for stride in [32, -32] {
            let (data, top) = plane(8, 6, stride);
            let crop = Rect {
                x: 2,
                y: 1,
                width: 3,
                height: 4,
            };
            assert_eq!(
                bgrx_to_rgba(&data, top, stride, crop).unwrap(),
                expected(crop),
                "stride {stride}"
            );
        }
    }

    #[test]
    fn a_crop_outside_the_data_is_refused() {
        let (data, top) = plane(4, 3, 16);
        assert!(bgrx_to_rgba(&data, top, 16, Rect::full(4, 4)).is_none());
        assert!(bgrx_to_rgba(&data, top, 16, Rect::full(5, 3)).is_none());
        assert!(bgrx_to_rgba(&data, top, 16, Rect::full(0, 3)).is_none());
        // A bottom-up plane read as if the top row came first.
        assert!(bgrx_to_rgba(&data, 0, -16, Rect::full(4, 3)).is_none());
        assert!(bgrx_to_rgba(&data[..data.len() - 1], 0, 16, Rect::full(4, 3)).is_none());
    }

    #[test]
    fn premultiplied_alpha_is_undone() {
        // B, G, R premultiplied by alpha 128; opaque; fully transparent.
        let mut data = vec![32, 64, 128, 128, 10, 20, 30, 255, 0, 0, 0, 0];
        premultiplied_bgra_to_rgba(&mut data);
        assert_eq!(data, [255, 128, 64, 128, 30, 20, 10, 255, 0, 0, 0, 0]);
    }

    #[test]
    fn channels_larger_than_alpha_are_clamped() {
        let mut data = vec![200, 200, 200, 100];
        premultiplied_bgra_to_rgba(&mut data);
        assert_eq!(data, [255, 255, 255, 100]);
    }

    #[test]
    fn a_bitmap_without_an_alpha_channel_becomes_opaque() {
        let mut data = vec![1, 2, 3, 0, 4, 5, 6, 0];
        premultiplied_bgra_to_rgba(&mut data);
        assert_eq!(data, [3, 2, 1, 255, 6, 5, 4, 255]);
    }

    #[test]
    fn small_sources_are_not_upscaled() {
        assert_eq!(output_size((320, 180), (1, 1), 512), (320, 180));
        assert_eq!(output_size((320, 180), (1, 1), 320), (320, 180));
        assert_eq!(output_size((1, 1), (1, 1), 512), (1, 1));
    }

    #[test]
    fn large_sources_fit_the_long_edge_and_keep_their_aspect() {
        assert_eq!(output_size((320, 180), (1, 1), 100), (100, 56));
        assert_eq!(output_size((180, 320), (1, 1), 100), (56, 100));
        assert_eq!(output_size((3840, 2160), (1, 1), 456), (456, 257));
        assert_eq!(output_size((256, 144), (1, 1), 64), (64, 36));
        assert_eq!(output_size((10_000, 10), (1, 1), 100), (100, 1));
    }

    #[test]
    fn non_square_pixels_shrink_one_side() {
        // PAL widescreen: 720x576 with 64:45 pixels is 16:9.
        assert_eq!(output_size((720, 576), (64, 45), 4096), (720, 405));
        assert_eq!(output_size((720, 576), (64, 45), 320), (320, 180));
        // Anamorphic HD: 1440x1080 with 4:3 pixels.
        assert_eq!(output_size((1440, 1080), (4, 3), 480), (480, 270));
        // Tall pixels shrink the width.
        assert_eq!(output_size((200, 100), (1, 2), 4096), (100, 100));
    }

    #[test]
    fn degenerate_sizes_and_ratios_stay_usable() {
        assert_eq!(output_size((320, 180), (0, 1), 512), (320, 180));
        assert_eq!(output_size((320, 180), (1, 0), 512), (320, 180));
        assert_eq!(output_size((0, 0), (1, 1), 512), (1, 1));
        assert_eq!(output_size((320, 180), (1, 1), 0), (1, 1));
        assert_eq!(
            output_size((u32::MAX, u32::MAX), (u32::MAX, 1), 100),
            (100, 1)
        );
    }

    fn area(x: i16, y: i16, width: i32, height: i32) -> Vec<u8> {
        let mut blob = Vec::new();
        for offset in [x, y] {
            blob.extend_from_slice(&0_u16.to_le_bytes());
            blob.extend_from_slice(&offset.to_le_bytes());
        }
        blob.extend_from_slice(&width.to_le_bytes());
        blob.extend_from_slice(&height.to_le_bytes());
        blob
    }

    #[test]
    fn a_display_aperture_is_read_from_its_blob() {
        assert_eq!(
            parse_video_area(&area(0, 0, 1920, 1080), (1920, 1088)),
            Some(Rect::full(1920, 1080))
        );
        assert_eq!(
            parse_video_area(&area(8, 4, 100, 50), (200, 100)),
            Some(Rect {
                x: 8,
                y: 4,
                width: 100,
                height: 50
            })
        );
    }

    #[test]
    fn an_aperture_that_does_not_fit_is_ignored() {
        assert_eq!(
            parse_video_area(&area(0, 0, 1920, 1088), (1920, 1080)),
            None
        );
        assert_eq!(parse_video_area(&area(1, 0, 10, 10), (10, 10)), None);
        assert_eq!(parse_video_area(&area(-1, 0, 5, 5), (10, 10)), None);
        assert_eq!(parse_video_area(&area(0, 0, 0, 5), (10, 10)), None);
        assert_eq!(parse_video_area(&area(0, 0, 5, -5), (10, 10)), None);
        assert_eq!(parse_video_area(&area(0, 0, 5, 5)[..15], (10, 10)), None);
    }

    #[test]
    fn resizing_averages_the_covered_pixels() {
        let source = [[0, 0, 0, 255], [100, 200, 50, 255]].concat();
        assert_eq!(
            resize_rgba(&source, (2, 1), (1, 1)).unwrap(),
            [50, 100, 25, 255]
        );
        assert_eq!(resize_rgba(&source, (2, 1), (2, 1)).unwrap(), source);
        let wide: Vec<u8> = (0..10).flat_map(|x| [x * 10, 0, 0, 255]).collect();
        let out = resize_rgba(&wide, (10, 1), (3, 1)).unwrap();
        assert_eq!(out.len(), 12);
        assert!(out[0] < out[4] && out[4] < out[8]);
        assert!(resize_rgba(&source, (2, 2), (1, 1)).is_none());
        assert!(resize_rgba(&source, (2, 1), (0, 1)).is_none());
    }

    #[test]
    fn only_quarter_turns_count_as_rotation() {
        assert_eq!(normalize_rotation(0), 0);
        assert_eq!(normalize_rotation(90), 90);
        assert_eq!(normalize_rotation(180), 180);
        assert_eq!(normalize_rotation(270), 270);
        assert_eq!(normalize_rotation(450), 90);
        assert_eq!(normalize_rotation(45), 0);
    }

    /// A 3x2 image with pixels numbered 0..6 in reading order.
    fn numbered() -> Vec<u8> {
        (0..6).flat_map(|n| [n, n, n, 255]).collect()
    }

    fn numbers(rgba: &[u8]) -> Vec<u8> {
        rgba.as_chunks::<4>().0.iter().map(|p| p[0]).collect()
    }

    #[test]
    fn rotation_is_clockwise() {
        // 0 1 2
        // 3 4 5
        let turn = |degrees| {
            let (data, w, h) = rotate_clockwise(numbered(), 3, 2, degrees).unwrap();
            (numbers(&data), w, h)
        };
        assert_eq!(turn(0), (vec![0, 1, 2, 3, 4, 5], 3, 2));
        assert_eq!(turn(90), (vec![3, 0, 4, 1, 5, 2], 2, 3));
        assert_eq!(turn(180), (vec![5, 4, 3, 2, 1, 0], 3, 2));
        assert_eq!(turn(270), (vec![2, 5, 1, 4, 0, 3], 2, 3));
    }

    #[test]
    fn rotation_refuses_a_buffer_of_the_wrong_length() {
        assert!(rotate_clockwise(vec![0; 7], 2, 1, 90).is_none());
        assert!(rotate_clockwise(Vec::new(), 0, 0, 90).is_some());
    }

    fn stripped(path: &str) -> String {
        let units: Vec<u16> = path.encode_utf16().collect();
        String::from_utf16(&strip_verbatim_prefix(&units)).unwrap()
    }

    #[test]
    fn verbatim_drive_paths_lose_the_prefix() {
        assert_eq!(stripped(r"\\?\C:\Videos\a.mp4"), r"C:\Videos\a.mp4");
        assert_eq!(stripped(r"\\?\z:\a"), r"z:\a");
        assert_eq!(
            stripped(r"\\?\D:\Vidéos\clip #1.mp4"),
            r"D:\Vidéos\clip #1.mp4"
        );
    }

    #[test]
    fn verbatim_shares_become_ordinary_unc_paths() {
        assert_eq!(
            stripped(r"\\?\UNC\server\share\a.mp4"),
            r"\\server\share\a.mp4"
        );
        assert_eq!(stripped(r"\\?\unc\server\share"), r"\\server\share");
    }

    #[test]
    fn other_paths_are_unchanged() {
        for path in [
            r"C:\a.mp4",
            r"\\server\share\a.mp4",
            r"\\?\Volume{b75e2c83-0000-0000-0000-602218000000}\a.mp4",
            r"\\?\GLOBALROOT\Device\a",
            r"\\.\C:\a",
            r"\\?\C:",
            r"\\?",
            "",
        ] {
            assert_eq!(stripped(path), path);
        }
    }
}
