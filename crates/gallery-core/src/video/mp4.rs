//! ISO BMFF / QuickTime (`.mp4`, `.m4v`, `.mov`) header reader.
//!
//! Boxes are walked with seeks: only headers and a few tiny leaf payloads (`mvhd`, `tkhd`,
//! `mdhd`, `hdlr`, the start of `stsd`) are ever read. `moov` may sit anywhere at the top
//! level; 64-bit sizes and size-0 ("to the end of the file") boxes are handled.

use std::io::{Read, Seek};

use super::{
    Source, VideoInfo, ascii_label, be_u16, be_u32, be_u64, corrupt, duration_ms, plausible_unix_ms,
};
use crate::error::{CoreError, CoreResult};

/// Seconds between the 1904-01-01 QuickTime epoch and the Unix epoch.
const MAC_TO_UNIX_SECS: u64 = 2_082_844_800;

#[derive(Debug, Clone, Copy)]
struct BoxHeader {
    kind: [u8; 4],
    /// First byte after the header.
    payload: u64,
    /// Declared end of the box. Can lie past its container.
    end: u64,
    /// `end` is within the container that was being walked.
    fits: bool,
}

/// The timing fields shared by `mvhd` and `mdhd`.
struct TimeHeader {
    created_secs: u64,
    timescale: u32,
    duration: u64,
    duration_unknown: bool,
}

impl TimeHeader {
    fn duration_ms(&self) -> Option<u64> {
        if self.duration_unknown {
            return None;
        }
        duration_ms(self.duration, u64::from(self.timescale))
    }

    fn created_ms(&self) -> Option<i64> {
        let unix_secs = self.created_secs.checked_sub(MAC_TO_UNIX_SECS)?;
        plausible_unix_ms(i128::from(unix_secs) * 1000)
    }
}

struct VideoTrack {
    width: u32,
    height: u32,
    rotation: u16,
    time: Option<TimeHeader>,
    codec: Option<String>,
}

pub(super) fn read<R: Read + Seek>(source: &mut Source<R>) -> CoreResult<VideoInfo> {
    let file_len = source.len();
    let mut position = 0u64;
    let mut moov = None;
    while let Some(header) = next_box(source, position, file_len)? {
        if &header.kind == b"moov" {
            if !header.fits {
                return Err(corrupt("moov extends past the end of the file"));
            }
            moov = Some(header);
            break;
        }
        if !header.fits {
            // A truncated mdat (or similar) at the end: nothing more to find.
            break;
        }
        position = header.end;
    }
    let moov = moov.ok_or_else(|| corrupt("no moov box"))?;
    read_moov(source, &moov)
}

fn read_moov<R: Read + Seek>(source: &mut Source<R>, moov: &BoxHeader) -> CoreResult<VideoInfo> {
    let mut movie_time = None;
    let mut track = None;
    let mut position = moov.payload;
    while let Some(header) = next_box(source, position, moov.end)? {
        require_fit(&header)?;
        match &header.kind {
            b"mvhd" if movie_time.is_none() => {
                let payload = read_payload(source, &header, 40)?;
                movie_time =
                    Some(parse_time_header(&payload).ok_or_else(|| corrupt("short mvhd box"))?);
            }
            b"trak" if track.is_none() => track = read_trak(source, &header)?,
            _ => {}
        }
        if movie_time.is_some() && track.is_some() {
            break;
        }
        position = header.end;
    }

    let track =
        track.ok_or_else(|| CoreError::UnsupportedFormat("the file has no video track".into()))?;
    let (mut width, mut height) = (track.width, track.height);
    if matches!(track.rotation, 90 | 270) {
        std::mem::swap(&mut width, &mut height);
    }
    if width == 0 || height == 0 {
        return Err(corrupt("the video track has no dimensions"));
    }

    let duration_ms = movie_time
        .as_ref()
        .and_then(TimeHeader::duration_ms)
        .or_else(|| track.time.as_ref().and_then(TimeHeader::duration_ms));
    let created_ms = movie_time
        .as_ref()
        .and_then(TimeHeader::created_ms)
        .or_else(|| track.time.as_ref().and_then(TimeHeader::created_ms));

    Ok(VideoInfo {
        duration_ms,
        width,
        height,
        rotation: track.rotation,
        created_ms,
        codec: track.codec,
    })
}

/// The track if it is a video track, `None` for audio, text and so on.
fn read_trak<R: Read + Seek>(
    source: &mut Source<R>,
    trak: &BoxHeader,
) -> CoreResult<Option<VideoTrack>> {
    let Some(mdia) = find_child(source, trak, b"mdia")? else {
        return Ok(None);
    };
    let Some(hdlr) = find_child(source, &mdia, b"hdlr")? else {
        return Ok(None);
    };
    let handler = read_payload(source, &hdlr, 12)?;
    if handler.get(8..12) != Some(b"vide") {
        return Ok(None);
    }

    let (mut width, mut height, rotation) = match find_child(source, trak, b"tkhd")? {
        Some(tkhd) => {
            let payload = read_payload(source, &tkhd, 96)?;
            parse_tkhd(&payload).ok_or_else(|| corrupt("short tkhd box"))?
        }
        None => (0, 0, 0),
    };

    let time = match find_child(source, &mdia, b"mdhd")? {
        Some(mdhd) => parse_time_header(&read_payload(source, &mdhd, 40)?),
        None => None,
    };

    let mut codec = None;
    let mut parent = Some(mdia);
    for kind in [b"minf", b"stbl", b"stsd"] {
        parent = match parent {
            Some(parent) => find_child(source, &parent, kind)?,
            None => None,
        };
    }
    if let Some(stsd) = parent {
        let payload = read_payload(source, &stsd, 48)?;
        if be_u32(&payload, 4).is_some_and(|count| count > 0)
            && let Some(tag) = payload.get(12..16)
        {
            codec = codec_name(tag);
        }
        if (width == 0 || height == 0)
            && let (Some(w), Some(h)) = (be_u16(&payload, 40), be_u16(&payload, 42))
        {
            width = u32::from(w);
            height = u32::from(h);
        }
    }

    Ok(Some(VideoTrack {
        width,
        height,
        rotation,
        time,
        codec,
    }))
}

fn codec_name(tag: &[u8]) -> Option<String> {
    let known = match tag {
        b"avc1" | b"avc2" | b"avc3" | b"avc4" => "h264",
        b"hvc1" | b"hev1" => "hevc",
        b"vp08" => "vp8",
        b"vp09" => "vp9",
        b"av01" => "av1",
        _ => return ascii_label(tag),
    };
    Some(known.to_string())
}

/// `(width, height, rotation)` from a `tkhd` payload. Width and height are the unrotated
/// track size; the matrix gives the rotation to apply when displaying.
fn parse_tkhd(payload: &[u8]) -> Option<(u32, u32, u16)> {
    let matrix_at = match *payload.first()? {
        1 => 52,
        _ => 40,
    };
    let word = |index: usize| be_u32(payload, matrix_at + index * 4).map(|value| value as i32);
    let (a, b) = (word(0)?, word(1)?);
    let size_at = matrix_at + 36;
    let width = be_u32(payload, size_at)? >> 16;
    let height = be_u32(payload, size_at + 4)? >> 16;
    Some((width, height, rotation_from_matrix(a, b)))
}

/// Clockwise rotation of the picture, from the first row `(a, b)` of the matrix. Flips and
/// shears are ignored; the dominant axis picks the quadrant.
fn rotation_from_matrix(a: i32, b: i32) -> u16 {
    let (a, b) = (i64::from(a), i64::from(b));
    if a.abs() >= b.abs() {
        if a >= 0 { 0 } else { 180 }
    } else if b > 0 {
        90
    } else {
        270
    }
}

fn parse_time_header(payload: &[u8]) -> Option<TimeHeader> {
    match *payload.first()? {
        1 => {
            let duration = be_u64(payload, 24)?;
            Some(TimeHeader {
                created_secs: be_u64(payload, 4)?,
                timescale: be_u32(payload, 20)?,
                duration,
                duration_unknown: duration == u64::MAX,
            })
        }
        _ => {
            let duration = be_u32(payload, 16)?;
            Some(TimeHeader {
                created_secs: u64::from(be_u32(payload, 4)?),
                timescale: be_u32(payload, 12)?,
                duration: u64::from(duration),
                duration_unknown: duration == u32::MAX,
            })
        }
    }
}

fn require_fit(header: &BoxHeader) -> CoreResult<()> {
    if header.fits {
        Ok(())
    } else {
        Err(corrupt("a box extends past its container"))
    }
}

/// The first `max` bytes of a box's payload (fewer if the box is smaller).
fn read_payload<R: Read + Seek>(
    source: &mut Source<R>,
    header: &BoxHeader,
    max: usize,
) -> CoreResult<Vec<u8>> {
    let available = header.end.saturating_sub(header.payload);
    let wanted = usize::try_from(available).unwrap_or(usize::MAX).min(max);
    source.read_at(header.payload, wanted)
}

/// The first child of `kind` inside `parent`.
fn find_child<R: Read + Seek>(
    source: &mut Source<R>,
    parent: &BoxHeader,
    kind: &[u8; 4],
) -> CoreResult<Option<BoxHeader>> {
    let mut position = parent.payload;
    while let Some(header) = next_box(source, position, parent.end)? {
        require_fit(&header)?;
        if &header.kind == kind {
            return Ok(Some(header));
        }
        position = header.end;
    }
    Ok(None)
}

/// The box header at `position`, or `None` when fewer than 8 bytes remain before `limit`.
fn next_box<R: Read + Seek>(
    source: &mut Source<R>,
    position: u64,
    limit: u64,
) -> CoreResult<Option<BoxHeader>> {
    if position.checked_add(8).is_none_or(|end| end > limit) {
        return Ok(None);
    }
    let head = source.read_at(position, 8)?;
    let (Some(size), Some(kind)) = (be_u32(&head, 0), head.get(4..8)) else {
        return Ok(None);
    };
    let kind = [kind[0], kind[1], kind[2], kind[3]];

    let (header_len, end) = match size {
        0 => (8, Some(limit)),
        1 => {
            if position.checked_add(16).is_none_or(|end| end > limit) {
                return Err(corrupt("truncated box header"));
            }
            let extended = source.read_at(position + 8, 8)?;
            let large = be_u64(&extended, 0).ok_or_else(|| corrupt("truncated box header"))?;
            if large < 16 {
                return Err(corrupt("box size is smaller than its header"));
            }
            (16, position.checked_add(large))
        }
        2..=7 => return Err(corrupt("box size is smaller than its header")),
        size => (8, position.checked_add(u64::from(size))),
    };
    let end = end.ok_or_else(|| corrupt("box size overflows"))?;
    Ok(Some(BoxHeader {
        kind,
        payload: position + header_len,
        end,
        fits: end <= limit,
    }))
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::super::testgen::*;
    use super::*;
    use crate::error::ErrorCode;

    fn read_bytes(bytes: &[u8]) -> CoreResult<VideoInfo> {
        let mut source = Source::new(Cursor::new(bytes), bytes.len() as u64);
        read(&mut source)
    }

    fn read_spec(spec: &Mp4Spec) -> VideoInfo {
        read_bytes(&spec.build()).expect("valid mp4")
    }

    #[test]
    fn reads_a_basic_file() {
        let info = read_spec(&Mp4Spec::default());
        assert_eq!(
            info,
            VideoInfo {
                duration_ms: Some(5000),
                width: 1920,
                height: 1080,
                rotation: 0,
                created_ms: Some(1_704_067_200_000), // 2024-01-01T00:00:00Z
                codec: Some("h264".into()),
            }
        );
    }

    #[test]
    fn moov_first_and_last_agree() {
        let first = read_spec(&Mp4Spec::default());
        let last = read_spec(&Mp4Spec {
            moov_last: true,
            ..Mp4Spec::default()
        });
        assert_eq!(first, last);
    }

    #[test]
    fn handles_64_bit_boxes_and_size_zero() {
        let reference = read_spec(&Mp4Spec::default());
        for moov_last in [false, true] {
            let big = read_spec(&Mp4Spec {
                big_boxes: true,
                moov_last,
                ..Mp4Spec::default()
            });
            assert_eq!(big, reference, "64-bit sizes, moov_last={moov_last}");
        }

        // A final mdat with size 0 runs to the end of the file; moov sits before it.
        let spec = Mp4Spec::default();
        let mut bytes = spec.ftyp();
        bytes.extend_from_slice(&spec.moov());
        bytes.extend_from_slice(&0u32.to_be_bytes());
        bytes.extend_from_slice(b"mdat");
        bytes.extend_from_slice(&[7u8; 100]);
        assert_eq!(read_bytes(&bytes).expect("size 0 mdat"), reference);

        // A size-0 moov (last box) runs to the end of the file as well.
        let mut bytes = spec.ftyp();
        let moov = spec.moov();
        bytes.extend_from_slice(&0u32.to_be_bytes());
        bytes.extend_from_slice(b"moov");
        bytes.extend_from_slice(&moov[8..]);
        assert_eq!(read_bytes(&bytes).expect("size 0 moov"), reference);
    }

    #[test]
    fn version_1_headers_with_large_values() {
        let info = read_spec(&Mp4Spec {
            version: 1,
            timescale: 90_000,
            duration: 90_000 * 7200 + 45_000, // 2 hours and half a second
            ..Mp4Spec::default()
        });
        assert_eq!(info.duration_ms, Some(7_200_500));
        assert_eq!(info.created_ms, Some(1_704_067_200_000));
    }

    #[test]
    fn all_four_rotations_swap_the_displayed_size() {
        for (rotation, expected) in [
            (0, (1920, 1080)),
            (90, (1080, 1920)),
            (180, (1920, 1080)),
            (270, (1080, 1920)),
        ] {
            for version in [0, 1] {
                let info = read_spec(&Mp4Spec {
                    rotation,
                    version,
                    ..Mp4Spec::default()
                });
                assert_eq!(info.rotation, rotation, "rotation v{version}");
                assert_eq!((info.width, info.height), expected, "size at {rotation}");
            }
        }
    }

    #[test]
    fn zero_and_old_dates_are_none() {
        for created in [0u64, 1, 2_082_844_799, MAC_TO_UNIX_SECS + 631_151_999] {
            let info = read_spec(&Mp4Spec {
                created_secs: created,
                ..Mp4Spec::default()
            });
            assert_eq!(info.created_ms, None, "created {created}");
        }
        let info = read_spec(&Mp4Spec {
            created_secs: MAC_TO_UNIX_SECS + 631_152_000,
            ..Mp4Spec::default()
        });
        assert_eq!(info.created_ms, Some(631_152_000_000));
        // Garbage far in the future is not a date either.
        let info = read_spec(&Mp4Spec {
            version: 1,
            created_secs: u64::MAX,
            ..Mp4Spec::default()
        });
        assert_eq!(info.created_ms, None);
    }

    #[test]
    fn codec_tags_map_to_names() {
        for (tag, expected) in [
            (b"avc1", "h264"),
            (b"avc3", "h264"),
            (b"hvc1", "hevc"),
            (b"hev1", "hevc"),
            (b"vp09", "vp9"),
            (b"av01", "av1"),
            (b"vp08", "vp8"),
            (b"mp4v", "mp4v"),
            (b"apcn", "apcn"),
        ] {
            let info = read_spec(&Mp4Spec {
                tag: *tag,
                ..Mp4Spec::default()
            });
            assert_eq!(info.codec.as_deref(), Some(expected));
        }
        let info = read_spec(&Mp4Spec {
            tag: [0, 1, 2, 3],
            ..Mp4Spec::default()
        });
        assert_eq!(info.codec, None, "binary tags are not shown");
    }

    #[test]
    fn skips_an_audio_track_that_comes_first() {
        let info = read_spec(&Mp4Spec {
            audio_first: true,
            tag: *b"hvc1",
            ..Mp4Spec::default()
        });
        assert_eq!(info.codec.as_deref(), Some("hevc"));
        assert_eq!((info.width, info.height), (1920, 1080));
    }

    #[test]
    fn audio_only_files_are_unsupported() {
        let bytes = Mp4Spec {
            video: false,
            audio_first: true,
            ..Mp4Spec::default()
        }
        .build();
        let error = read_bytes(&bytes).expect_err("no video");
        assert_eq!(error.code(), ErrorCode::UnsupportedFormat);
    }

    #[test]
    fn falls_back_to_the_sample_entry_size_when_tkhd_has_none() {
        let info = read_spec(&Mp4Spec {
            tkhd_size: Some((0, 0)),
            rotation: 90,
            ..Mp4Spec::default()
        });
        assert_eq!((info.width, info.height), (1080, 1920));
    }

    #[test]
    fn missing_dimensions_are_an_error() {
        let bytes = Mp4Spec {
            tkhd_size: Some((0, 0)),
            stsd_size: (0, 0),
            ..Mp4Spec::default()
        }
        .build();
        assert_eq!(
            read_bytes(&bytes).expect_err("no size").code(),
            ErrorCode::CorruptImage
        );
    }

    #[test]
    fn unknown_or_zero_durations_are_none() {
        for (duration, timescale) in [(0, 600), (3000, 0), (u64::from(u32::MAX), 600)] {
            let info = read_spec(&Mp4Spec {
                duration,
                timescale: timescale as u32,
                ..Mp4Spec::default()
            });
            assert_eq!(info.duration_ms, None, "{duration}/{timescale}");
        }
    }

    #[test]
    fn a_truncated_or_overlong_child_is_corrupt() {
        // mvhd claims to be larger than the moov that holds it.
        let spec = Mp4Spec::default();
        let mut moov = spec.moov();
        let mvhd_at = moov
            .windows(4)
            .position(|window| window == b"mvhd")
            .expect("mvhd")
            - 4;
        moov[mvhd_at..mvhd_at + 4].copy_from_slice(&0x00FF_FFFFu32.to_be_bytes());
        let mut bytes = spec.ftyp();
        bytes.extend_from_slice(&moov);
        assert_eq!(
            read_bytes(&bytes).expect_err("overlong").code(),
            ErrorCode::CorruptImage
        );
    }

    #[test]
    fn matrix_quadrants() {
        const FIXED_ONE: i32 = 0x0001_0000;
        assert_eq!(rotation_from_matrix(FIXED_ONE, 0), 0);
        assert_eq!(rotation_from_matrix(0, FIXED_ONE), 90);
        assert_eq!(rotation_from_matrix(-FIXED_ONE, 0), 180);
        assert_eq!(rotation_from_matrix(0, -FIXED_ONE), 270);
        assert_eq!(rotation_from_matrix(0, 0), 0);
        // A mirrored picture keeps its quadrant.
        assert_eq!(rotation_from_matrix(FIXED_ONE, 0), 0);
    }
}
