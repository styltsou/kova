//! Matroska / WebM (`.webm`, `.mkv`) header reader.
//!
//! The EBML header and `Segment` are walked with seeks. `Info` (timestamp scale, duration,
//! date) and `Tracks` (the first video track's size and codec) are read in full; everything
//! else, `Cluster` data included, is skipped. When `Info` or `Tracks` come after the first
//! `Cluster`, the `SeekHead` says where they are. Unknown-size elements are walked flat:
//! their children are visited as if they were siblings, which is what a live recording needs.

use std::io::{Read, Seek};

use super::{Source, VideoInfo, ascii_label, corrupt, plausible_unix_ms};
use crate::error::{CoreError, CoreResult};

const ID_EBML: u32 = 0x1A45_DFA3;
const ID_SEGMENT: u32 = 0x1853_8067;
const ID_SEEK_HEAD: u32 = 0x114D_9B74;
const ID_SEEK: u32 = 0x4DBB;
const ID_SEEK_ID: u32 = 0x53AB;
const ID_SEEK_POSITION: u32 = 0x53AC;
const ID_INFO: u32 = 0x1549_A966;
const ID_TIMESTAMP_SCALE: u32 = 0x2A_D7B1;
const ID_DURATION: u32 = 0x4489;
const ID_DATE_UTC: u32 = 0x4461;
const ID_TRACKS: u32 = 0x1654_AE6B;
const ID_TRACK_ENTRY: u32 = 0xAE;
const ID_TRACK_TYPE: u32 = 0x83;
const ID_CODEC_ID: u32 = 0x86;
const ID_VIDEO: u32 = 0xE0;
const ID_PIXEL_WIDTH: u32 = 0xB0;
const ID_PIXEL_HEIGHT: u32 = 0xBA;
const ID_CLUSTER: u32 = 0x1F43_B675;

const TRACK_TYPE_VIDEO: u64 = 1;
/// Default `TimestampScale`: one tick is a millisecond.
const DEFAULT_TIMESTAMP_SCALE: u64 = 1_000_000;
/// Milliseconds from 1970-01-01 to the Matroska epoch, 2001-01-01.
const MATROSKA_EPOCH_UNIX_MS: i128 = 978_307_200_000;
/// Longest header: a 4-byte ID and an 8-byte size.
const MAX_HEADER: usize = 12;
/// `CodecID` strings are short ("V_MPEG4/ISO/AVC"); anything longer is ignored.
const MAX_CODEC_ID: u64 = 64;
/// A durations above this (about 300 years) is garbage.
const MAX_DURATION_MS: f64 = 1.0e13;

#[derive(Debug, Clone, Copy)]
struct Element {
    id: u32,
    /// First byte after the header.
    payload: u64,
    /// Declared end. For unknown-size elements this is the end of the container.
    end: u64,
    unknown_size: bool,
    /// `end` is within the container that was being walked.
    fits: bool,
}

#[derive(Default)]
struct InfoFields {
    duration_ms: Option<u64>,
    created_ms: Option<i64>,
}

struct VideoTrack {
    width: u32,
    height: u32,
    codec: Option<String>,
}

#[derive(Default)]
struct State {
    info: Option<InfoFields>,
    tracks_seen: bool,
    video: Option<VideoTrack>,
    /// Absolute offsets from the SeekHead, when it lists them.
    info_at: Option<u64>,
    tracks_at: Option<u64>,
    jumped: bool,
}

impl State {
    fn complete(&self) -> bool {
        self.info.is_some() && self.tracks_seen
    }
}

pub(super) fn read<R: Read + Seek>(source: &mut Source<R>) -> CoreResult<VideoInfo> {
    let file_len = source.len();
    let header = next_element(source, 0, file_len)?
        .filter(|element| element.id == ID_EBML && !element.unknown_size && element.fits)
        .ok_or_else(|| corrupt("not an EBML file"))?;

    let mut position = header.end;
    let segment = loop {
        match next_element(source, position, file_len)? {
            None => return Err(corrupt("no Segment")),
            Some(element) if element.id == ID_SEGMENT => break element,
            Some(element) => {
                if element.unknown_size || !element.fits {
                    return Err(corrupt("no Segment"));
                }
                position = element.end;
            }
        }
    };

    let segment_end = segment.end.min(file_len);
    let mut state = State::default();
    let walked = walk_segment(source, &segment, segment_end, &mut state);

    // A read limit or a cut-off after Tracks does not matter once the track is known.
    let Some(track) = state.video else {
        return Err(match walked {
            Err(error) => error,
            Ok(()) if state.tracks_seen => {
                CoreError::UnsupportedFormat("the file has no video track".into())
            }
            Ok(()) => corrupt("no Tracks element"),
        });
    };
    if track.width == 0 || track.height == 0 {
        return Err(corrupt("the video track has no dimensions"));
    }
    let info = state.info.unwrap_or_default();
    Ok(VideoInfo {
        duration_ms: info.duration_ms,
        width: track.width,
        height: track.height,
        rotation: 0,
        created_ms: info.created_ms,
        codec: track.codec,
    })
}

fn walk_segment<R: Read + Seek>(
    source: &mut Source<R>,
    segment: &Element,
    segment_end: u64,
    state: &mut State,
) -> CoreResult<()> {
    let mut position = segment.payload;
    while let Some(element) = next_element(source, position, segment_end)? {
        match element.id {
            ID_SEEK_HEAD => {
                require_fit(&element)?;
                read_seek_head(source, &element, segment.payload, state)?;
            }
            ID_INFO | ID_TRACKS => handle_top_level(source, &element, state)?,
            ID_CLUSTER if !state.jumped => {
                state.jumped = true;
                jump_with_seek_head(source, segment_end, state)?;
            }
            _ => {}
        }
        if state.complete() {
            return Ok(());
        }
        position = if element.unknown_size {
            // Walk the children as siblings.
            element.payload
        } else if element.fits {
            element.end
        } else {
            // Cut off mid-element: nothing readable follows.
            return Ok(());
        };
    }
    Ok(())
}

/// The first Cluster came before `Info` or `Tracks`: use the SeekHead's positions for the
/// ones still missing.
fn jump_with_seek_head<R: Read + Seek>(
    source: &mut Source<R>,
    segment_end: u64,
    state: &mut State,
) -> CoreResult<()> {
    for (wanted, at) in [
        (ID_INFO, state.info_at.filter(|_| state.info.is_none())),
        (ID_TRACKS, state.tracks_at.filter(|_| !state.tracks_seen)),
    ] {
        let Some(at) = at else { continue };
        if let Some(element) = next_element(source, at, segment_end)?
            && element.id == wanted
        {
            handle_top_level(source, &element, state)?;
        }
    }
    Ok(())
}

fn handle_top_level<R: Read + Seek>(
    source: &mut Source<R>,
    element: &Element,
    state: &mut State,
) -> CoreResult<()> {
    require_known_and_fit(element)?;
    match element.id {
        ID_INFO if state.info.is_none() => state.info = Some(read_info(source, element)?),
        ID_TRACKS if !state.tracks_seen => {
            state.tracks_seen = true;
            state.video = read_tracks(source, element)?;
        }
        _ => {}
    }
    Ok(())
}

fn read_seek_head<R: Read + Seek>(
    source: &mut Source<R>,
    seek_head: &Element,
    segment_start: u64,
    state: &mut State,
) -> CoreResult<()> {
    for_each_child(source, seek_head, |source, seek| {
        if seek.id != ID_SEEK {
            return Ok(());
        }
        let mut target = None;
        let mut position = None;
        for_each_child(source, seek, |source, field| {
            match field.id {
                ID_SEEK_ID => target = read_uint(source, field).ok(),
                ID_SEEK_POSITION => position = read_uint(source, field).ok(),
                _ => {}
            }
            Ok(())
        })?;
        if let (Some(target), Some(position)) = (target, position)
            && let Some(absolute) = segment_start.checked_add(position)
        {
            match u32::try_from(target) {
                Ok(ID_INFO) => state.info_at = Some(absolute),
                Ok(ID_TRACKS) => state.tracks_at = Some(absolute),
                _ => {}
            }
        }
        Ok(())
    })
}

fn read_info<R: Read + Seek>(source: &mut Source<R>, info: &Element) -> CoreResult<InfoFields> {
    let mut scale = DEFAULT_TIMESTAMP_SCALE;
    let mut duration = None;
    let mut date = None;
    for_each_child(source, info, |source, child| {
        match child.id {
            ID_TIMESTAMP_SCALE => scale = read_uint(source, child)?,
            ID_DURATION => duration = read_float(source, child)?,
            ID_DATE_UTC => date = Some(read_int(source, child)?),
            _ => {}
        }
        Ok(())
    })?;

    let duration_ms = duration.and_then(|ticks| {
        let ms = ticks * scale as f64 / 1_000_000.0;
        (ms.is_finite() && (1.0..=MAX_DURATION_MS).contains(&ms)).then_some(ms.round() as u64)
    });
    // A raw 0 is the "never set" default, and shows up as the epoch day.
    let created_ms = date.filter(|nanos| *nanos != 0).and_then(|nanos| {
        plausible_unix_ms(MATROSKA_EPOCH_UNIX_MS + i128::from(nanos) / 1_000_000)
    });
    Ok(InfoFields {
        duration_ms,
        created_ms,
    })
}

/// The first video track, or `None` when there is none.
fn read_tracks<R: Read + Seek>(
    source: &mut Source<R>,
    tracks: &Element,
) -> CoreResult<Option<VideoTrack>> {
    let mut first = None;
    for_each_child(source, tracks, |source, entry| {
        if entry.id != ID_TRACK_ENTRY || first.is_some() {
            return Ok(());
        }
        let mut track_type = None;
        let mut has_video = false;
        let mut codec = None;
        let (mut width, mut height) = (0u64, 0u64);
        for_each_child(source, entry, |source, field| {
            match field.id {
                ID_TRACK_TYPE => track_type = Some(read_uint(source, field)?),
                ID_CODEC_ID => codec = read_codec(source, field)?,
                ID_VIDEO => {
                    has_video = true;
                    for_each_child(source, field, |source, dimension| {
                        match dimension.id {
                            ID_PIXEL_WIDTH => width = read_uint(source, dimension)?,
                            ID_PIXEL_HEIGHT => height = read_uint(source, dimension)?,
                            _ => {}
                        }
                        Ok(())
                    })?;
                }
                _ => {}
            }
            Ok(())
        })?;
        if track_type == Some(TRACK_TYPE_VIDEO) || (track_type.is_none() && has_video) {
            first = Some(VideoTrack {
                width: u32::try_from(width).unwrap_or(0),
                height: u32::try_from(height).unwrap_or(0),
                codec,
            });
        }
        Ok(())
    })?;
    Ok(first)
}

fn read_codec<R: Read + Seek>(
    source: &mut Source<R>,
    element: &Element,
) -> CoreResult<Option<String>> {
    let len = payload_len(element)?;
    if len == 0 || len > MAX_CODEC_ID {
        return Ok(None);
    }
    let bytes = source.read_at(element.payload, len as usize)?;
    let known = match bytes.as_slice() {
        b"V_VP8" => "vp8",
        b"V_VP9" => "vp9",
        b"V_AV1" => "av1",
        b"V_MPEG4/ISO/AVC" => "h264",
        b"V_MPEGH/ISO/HEVC" => "hevc",
        other => return Ok(ascii_label(other)),
    };
    Ok(Some(known.to_string()))
}

/// Visit every direct child of a known-size master element.
fn for_each_child<R, F>(source: &mut Source<R>, parent: &Element, mut visit: F) -> CoreResult<()>
where
    R: Read + Seek,
    F: FnMut(&mut Source<R>, &Element) -> CoreResult<()>,
{
    require_known_and_fit(parent)?;
    let mut position = parent.payload;
    while let Some(child) = next_element(source, position, parent.end)? {
        require_known_and_fit(&child)?;
        visit(source, &child)?;
        position = child.end;
    }
    Ok(())
}

fn require_fit(element: &Element) -> CoreResult<()> {
    if element.fits {
        Ok(())
    } else {
        Err(corrupt("an element extends past its container"))
    }
}

fn require_known_and_fit(element: &Element) -> CoreResult<()> {
    if element.unknown_size {
        return Err(corrupt("unexpected unknown-size element"));
    }
    require_fit(element)
}

fn payload_len(element: &Element) -> CoreResult<u64> {
    require_known_and_fit(element)?;
    Ok(element.end - element.payload)
}

fn read_bytes<R: Read + Seek>(
    source: &mut Source<R>,
    element: &Element,
    max: u64,
) -> CoreResult<Vec<u8>> {
    let len = payload_len(element)?;
    if len > max {
        return Err(corrupt("a numeric element is too long"));
    }
    source.read_at(element.payload, len as usize)
}

fn read_uint<R: Read + Seek>(source: &mut Source<R>, element: &Element) -> CoreResult<u64> {
    let bytes = read_bytes(source, element, 8)?;
    Ok(bytes
        .iter()
        .fold(0u64, |value, byte| (value << 8) | u64::from(*byte)))
}

/// A big-endian two's-complement integer of 0 to 8 bytes.
fn read_int<R: Read + Seek>(source: &mut Source<R>, element: &Element) -> CoreResult<i64> {
    let bytes = read_bytes(source, element, 8)?;
    let mut value: i64 = if bytes.first().is_some_and(|byte| byte & 0x80 != 0) {
        -1
    } else {
        0
    };
    for byte in bytes {
        value = (value << 8) | i64::from(byte);
    }
    Ok(value)
}

fn read_float<R: Read + Seek>(
    source: &mut Source<R>,
    element: &Element,
) -> CoreResult<Option<f64>> {
    let bytes = read_bytes(source, element, 8)?;
    Ok(match bytes.len() {
        4 => Some(f64::from(f32::from_be_bytes(
            bytes[..4].try_into().ok().unwrap_or([0; 4]),
        ))),
        8 => Some(f64::from_be_bytes(
            bytes[..8].try_into().ok().unwrap_or([0; 8]),
        )),
        _ => None,
    })
}

/// The element header at `position`, or `None` when no complete header fits before `limit`.
fn next_element<R: Read + Seek>(
    source: &mut Source<R>,
    position: u64,
    limit: u64,
) -> CoreResult<Option<Element>> {
    if position >= limit {
        return Ok(None);
    }
    let want = (limit - position).min(MAX_HEADER as u64) as usize;
    let head = source.read_at(position, want)?;
    let Some(&first) = head.first() else {
        return Ok(None);
    };

    // The ID keeps its length marker bits.
    let id_len = first.leading_zeros() as usize + 1;
    if first == 0 || id_len > 4 {
        return Err(corrupt("invalid element id"));
    }
    let Some(id_bytes) = head.get(..id_len) else {
        return Ok(None);
    };
    let id = id_bytes
        .iter()
        .fold(0u32, |value, byte| (value << 8) | u32::from(*byte));

    let Some(&size_first) = head.get(id_len) else {
        return Ok(None);
    };
    let size_len = size_first.leading_zeros() as usize + 1;
    if size_first == 0 || size_len > 8 {
        return Err(corrupt("invalid element size"));
    }
    let Some(size_bytes) = head.get(id_len..id_len + size_len) else {
        return Ok(None);
    };
    let mut size = u64::from(size_first) & (0xFF >> size_len);
    for byte in &size_bytes[1..] {
        size = (size << 8) | u64::from(*byte);
    }
    let unknown_size = size == (1u64 << (7 * size_len)) - 1;

    let payload = position + (id_len + size_len) as u64;
    let end = if unknown_size {
        limit
    } else {
        payload
            .checked_add(size)
            .ok_or_else(|| corrupt("element size overflows"))?
    };
    Ok(Some(Element {
        id,
        payload,
        end,
        unknown_size,
        fits: end <= limit,
    }))
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::super::testgen::*;
    use super::*;
    use crate::error::ErrorCode;

    fn read_bytes_of(bytes: &[u8]) -> CoreResult<VideoInfo> {
        let mut source = Source::new(Cursor::new(bytes), bytes.len() as u64);
        read(&mut source)
    }

    fn read_spec(spec: &WebmSpec) -> VideoInfo {
        read_bytes_of(&spec.build().bytes).expect("valid webm")
    }

    #[test]
    fn reads_a_basic_file() {
        let info = read_spec(&WebmSpec::default());
        assert_eq!(
            info,
            VideoInfo {
                duration_ms: Some(12_500),
                width: 1280,
                height: 720,
                rotation: 0,
                created_ms: Some(1_704_067_200_000), // 2024-01-01T00:00:00Z
                codec: Some("vp9".into()),
            }
        );
    }

    #[test]
    fn every_layout_gives_the_same_answer() {
        let reference = read_spec(&WebmSpec::default());
        for seekhead in [false, true] {
            for tail_info in [false, true] {
                for unknown_sizes in [false, true] {
                    let spec = WebmSpec {
                        seekhead,
                        tail_info,
                        unknown_sizes,
                        ..WebmSpec::default()
                    };
                    assert_eq!(
                        read_spec(&spec),
                        reference,
                        "seekhead={seekhead} tail_info={tail_info} unknown={unknown_sizes}"
                    );
                }
            }
        }
    }

    #[test]
    fn seek_head_finds_info_and_tracks_behind_a_big_cluster() {
        // The cluster is bigger than the whole read budget, so it cannot be walked flat; with
        // a known size it is skipped by a seek anyway.
        let spec = WebmSpec {
            tail_info: true,
            seekhead: true,
            cluster_bytes: 3 << 20,
            ..WebmSpec::default()
        };
        let built = spec.build();
        let mut source = Source::new(Cursor::new(&built.bytes), built.bytes.len() as u64);
        let info = read(&mut source).expect("info behind cluster");
        assert_eq!(info.width, 1280);
        assert!(source.bytes_read() < 4096);
    }

    #[test]
    fn unknown_size_cluster_before_info_is_found_through_the_seek_head() {
        let spec = WebmSpec {
            tail_info: true,
            seekhead: true,
            unknown_sizes: true,
            cluster_bytes: 3 << 20,
            ..WebmSpec::default()
        };
        let built = spec.build();
        let mut source = Source::new(Cursor::new(&built.bytes), built.bytes.len() as u64);
        let info = read(&mut source).expect("seek head jump");
        assert_eq!(info.codec.as_deref(), Some("vp9"));
        assert!(source.bytes_read() < 4096);
    }

    #[test]
    fn without_a_seek_head_clusters_are_skipped_by_size() {
        let spec = WebmSpec {
            tail_info: true,
            seekhead: false,
            cluster_bytes: 3 << 20,
            ..WebmSpec::default()
        };
        let info = read_spec(&spec);
        assert_eq!(info.height, 720);
    }

    #[test]
    fn duration_uses_the_timestamp_scale_and_float_width() {
        for (scale, ticks, wide, expected) in [
            (1_000_000u64, 12_500.0, true, Some(12_500u64)),
            (1_000_000, 12_500.0, false, Some(12_500)),
            (1_000, 3_600_000_000.0, true, Some(3_600_000)),
            (100_000, 1234.0, true, Some(123)),
            (1_000_000, 0.0, true, None),
            (1_000_000, f64::NAN, true, None),
            (1_000_000, f64::INFINITY, true, None),
            (1_000_000, -5.0, true, None),
        ] {
            let info = read_spec(&WebmSpec {
                timestamp_scale: Some(scale),
                duration: Some(ticks),
                wide_float: wide,
                ..WebmSpec::default()
            });
            assert_eq!(info.duration_ms, expected, "{scale} x {ticks}");
        }
    }

    #[test]
    fn missing_scale_defaults_to_milliseconds_and_missing_duration_is_none() {
        let info = read_spec(&WebmSpec {
            timestamp_scale: None,
            ..WebmSpec::default()
        });
        assert_eq!(info.duration_ms, Some(12_500));

        let info = read_spec(&WebmSpec {
            duration: None,
            ..WebmSpec::default()
        });
        assert_eq!(info.duration_ms, None);
    }

    #[test]
    fn dates_use_the_2001_epoch_and_reject_defaults() {
        const DAY_NS: i64 = 86_400 * 1_000_000_000;
        for (nanos, expected) in [
            (None, None),
            (Some(0), None),
            // 2001-01-01 plus one day is a real date, but 2001-01-02 is after 1990.
            (Some(DAY_NS), Some(978_307_200_000 + 86_400_000)),
            // 1989-12-31 is before the cutoff.
            (Some(-(11 * 365 + 3) * DAY_NS - 1_000_000_000), None),
            (Some(i64::MIN), None),
        ] {
            let info = read_spec(&WebmSpec {
                date_ns: nanos,
                ..WebmSpec::default()
            });
            assert_eq!(info.created_ms, expected, "{nanos:?}");
        }
        // Exactly 1990-01-01 is accepted: 11 years and 3 leap days before 2001.
        let info = read_spec(&WebmSpec {
            date_ns: Some(-(11 * 365 + 3) * DAY_NS),
            ..WebmSpec::default()
        });
        assert_eq!(info.created_ms, Some(631_152_000_000));
    }

    #[test]
    fn codec_ids_map_to_names() {
        for (id, expected) in [
            ("V_VP8", "vp8"),
            ("V_VP9", "vp9"),
            ("V_AV1", "av1"),
            ("V_MPEG4/ISO/AVC", "h264"),
            ("V_MPEGH/ISO/HEVC", "hevc"),
            ("V_THEORA", "V_THEORA"),
        ] {
            let info = read_spec(&WebmSpec {
                codec_id: id.into(),
                ..WebmSpec::default()
            });
            assert_eq!(info.codec.as_deref(), Some(expected));
        }
    }

    #[test]
    fn the_first_video_track_wins_over_an_earlier_audio_track() {
        let info = read_spec(&WebmSpec {
            audio_first: true,
            ..WebmSpec::default()
        });
        assert_eq!((info.width, info.height), (1280, 720));
        assert_eq!(info.codec.as_deref(), Some("vp9"));
    }

    #[test]
    fn audio_only_files_are_unsupported() {
        let bytes = WebmSpec {
            video: false,
            audio_first: true,
            ..WebmSpec::default()
        }
        .build()
        .bytes;
        assert_eq!(
            read_bytes_of(&bytes).expect_err("audio only").code(),
            ErrorCode::UnsupportedFormat
        );
    }

    #[test]
    fn missing_info_still_gives_the_picture() {
        let info = read_spec(&WebmSpec {
            info: false,
            ..WebmSpec::default()
        });
        assert_eq!((info.width, info.height), (1280, 720));
        assert_eq!(info.duration_ms, None);
        assert_eq!(info.created_ms, None);
    }

    #[test]
    fn zero_sized_video_is_corrupt() {
        let bytes = WebmSpec {
            width: 0,
            ..WebmSpec::default()
        }
        .build()
        .bytes;
        assert_eq!(
            read_bytes_of(&bytes).expect_err("no width").code(),
            ErrorCode::CorruptImage
        );
    }

    #[test]
    fn a_file_that_is_not_ebml_is_corrupt() {
        let bytes = Mp4Spec::default().build();
        assert_eq!(
            read_bytes_of(&bytes).expect_err("mp4 bytes").code(),
            ErrorCode::CorruptImage
        );
    }

    #[test]
    fn element_header_decoding() {
        // 1-byte ID, 1-byte size.
        let bytes = [0xAE, 0x83, 0, 0, 0];
        let mut source = Source::new(Cursor::new(&bytes[..]), 5);
        let element = next_element(&mut source, 0, 5).expect("ok").expect("some");
        assert_eq!((element.id, element.payload, element.end), (0xAE, 2, 5));
        // 4-byte ID, 8-byte size of 2.
        let bytes = [0x1A, 0x45, 0xDF, 0xA3, 0x01, 0, 0, 0, 0, 0, 0, 2, 9, 9];
        let mut source = Source::new(Cursor::new(&bytes[..]), 14);
        let element = next_element(&mut source, 0, 14).expect("ok").expect("some");
        assert_eq!(
            (element.id, element.payload, element.end),
            (ID_EBML, 12, 14)
        );
        assert!(element.fits && !element.unknown_size);
        // Unknown sizes of every width.
        for (size_len, bytes) in [
            (1usize, vec![0xAE, 0xFF]),
            (2, vec![0xAE, 0x7F, 0xFF]),
            (
                8,
                vec![0xAE, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF],
            ),
        ] {
            let mut source = Source::new(Cursor::new(&bytes[..]), bytes.len() as u64);
            let element = next_element(&mut source, 0, bytes.len() as u64)
                .expect("ok")
                .expect("some");
            assert!(element.unknown_size, "size length {size_len}");
        }
        // A zero first byte is not an ID.
        let bytes = [0u8; 8];
        let mut source = Source::new(Cursor::new(&bytes[..]), 8);
        assert!(next_element(&mut source, 0, 8).is_err());
    }
}
