//! Video container metadata. Reads headers only; never decodes.
//!
//! `mp4` walks ISO BMFF / QuickTime boxes (`.mp4`, `.m4v`, `.mov`) and `ebml` walks
//! Matroska / WebM elements (`.webm`, `.mkv`). Both read through [`Source`], which bounds every
//! length against the file size and stops after [`READ_BUDGET`] bytes in total. Neither parser
//! allocates from a length found in the file, and neither can panic on hostile input.

mod ebml;
mod mp4;
#[cfg(test)]
pub(crate) mod testgen;

use std::fs::File;
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::Path;

use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoInfo {
    pub duration_ms: Option<u64>,
    /// Displayed size, rotation applied.
    pub width: u32,
    pub height: u32,
    /// 0, 90, 180 or 270, clockwise, as stored in the file.
    pub rotation: u16,
    /// `None` for 0 or anything before 1990-01-01.
    pub created_ms: Option<i64>,
    pub codec: Option<String>,
}

/// Total bytes one call may read from a file, however many boxes or elements it walks.
pub(crate) const READ_BUDGET: u64 = 1 << 20;

/// The largest single read the parsers ever ask for. Leaf payloads are tiny; anything bigger
/// is skipped with a seek instead.
const MAX_READ: usize = 4096;

/// 1990-01-01T00:00:00Z in Unix milliseconds. Earlier creation dates are clock defaults.
const MIN_PLAUSIBLE_MS: i128 = 631_152_000_000;
/// 9999-12-31T23:59:59Z in Unix milliseconds.
const MAX_PLAUSIBLE_MS: i128 = 253_402_300_799_000;

/// Reads headers only: never decodes, reads at most a few hundred KB. Dispatches on `kind`.
pub fn read_video_info(path: &Path, kind: MediaKind) -> CoreResult<VideoInfo> {
    if !kind.is_video() {
        return Err(CoreError::UnsupportedFormat("not a video format".into()));
    }
    let file = File::open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(CoreError::InvalidPath("not a regular file".into()));
    }
    parse(kind, file, metadata.len())
}

/// Parse a video header from any seekable source of known length.
pub(crate) fn parse<R: Read + Seek>(kind: MediaKind, reader: R, len: u64) -> CoreResult<VideoInfo> {
    let mut source = Source::new(reader, len);
    match kind {
        MediaKind::Mp4 | MediaKind::Mov => mp4::read(&mut source),
        MediaKind::WebM | MediaKind::Mkv => ebml::read(&mut source),
        _ => Err(CoreError::UnsupportedFormat("not a video format".into())),
    }
}

pub(crate) fn corrupt(message: &str) -> CoreError {
    CoreError::CorruptImage(format!("video: {message}"))
}

/// A file with a total read budget. Reads past the end of the file return fewer bytes.
pub(crate) struct Source<R> {
    inner: R,
    len: u64,
    remaining: u64,
}

impl<R: Read + Seek> Source<R> {
    pub(crate) fn new(inner: R, len: u64) -> Self {
        Self {
            inner,
            len,
            remaining: READ_BUDGET,
        }
    }

    pub(crate) fn len(&self) -> u64 {
        self.len
    }

    #[cfg(test)]
    pub(crate) fn bytes_read(&self) -> u64 {
        READ_BUDGET - self.remaining
    }

    /// Up to `len` bytes at `offset`: clamped to the end of the file (and to `MAX_READ`), empty
    /// when `offset` is at or past the end. Fails once the total budget is spent.
    pub(crate) fn read_at(&mut self, offset: u64, len: usize) -> CoreResult<Vec<u8>> {
        if offset >= self.len || len == 0 {
            return Ok(Vec::new());
        }
        let take = (len.min(MAX_READ) as u64).min(self.len - offset);
        if take > self.remaining {
            return Err(corrupt("header read limit reached"));
        }
        self.inner.seek(SeekFrom::Start(offset))?;
        let mut buffer = vec![0u8; take as usize];
        match self.inner.read_exact(&mut buffer) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::UnexpectedEof => {
                return Err(corrupt("file ended while reading"));
            }
            Err(error) => return Err(error.into()),
        }
        self.remaining -= take;
        Ok(buffer)
    }
}

pub(crate) fn be_u16(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

pub(crate) fn be_u32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

pub(crate) fn be_u64(bytes: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(bytes.get(at..at + 8)?.try_into().ok()?))
}

/// A Unix-millisecond creation time, or `None` when it is before 1990-01-01 or absurdly far
/// in the future (both mean "the camera clock was never set").
pub(crate) fn plausible_unix_ms(ms: i128) -> Option<i64> {
    if (MIN_PLAUSIBLE_MS..=MAX_PLAUSIBLE_MS).contains(&ms) {
        i64::try_from(ms).ok()
    } else {
        None
    }
}

/// `units / timescale` seconds in milliseconds. `None` for a zero timescale or duration.
pub(crate) fn duration_ms(units: u64, timescale: u64) -> Option<u64> {
    if units == 0 || timescale == 0 {
        return None;
    }
    let ms = u128::from(units) * 1000 / u128::from(timescale);
    Some(u64::try_from(ms).unwrap_or(u64::MAX))
}

/// A codec tag as a short printable string, or `None` when it is not plain ASCII text.
pub(crate) fn ascii_label(bytes: &[u8]) -> Option<String> {
    let end = bytes
        .iter()
        .rposition(|byte| *byte != 0 && *byte != b' ')
        .map_or(0, |last| last + 1);
    let trimmed = bytes.get(..end.min(32))?;
    if trimmed.is_empty()
        || !trimmed
            .iter()
            .all(|byte| (0x21..0x7f).contains(byte) || *byte == b' ')
    {
        return None;
    }
    Some(String::from_utf8_lossy(trimmed).into_owned())
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::testgen::*;
    use super::*;

    /// xorshift64*: deterministic, good enough to shake the parsers.
    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 >> 12;
            self.0 ^= self.0 << 25;
            self.0 ^= self.0 >> 27;
            self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
        }

        fn below(&mut self, bound: usize) -> usize {
            (self.next() % bound.max(1) as u64) as usize
        }
    }

    const KINDS: [MediaKind; 4] = [
        MediaKind::Mp4,
        MediaKind::Mov,
        MediaKind::WebM,
        MediaKind::Mkv,
    ];

    fn parse_bytes(kind: MediaKind, bytes: &[u8]) -> CoreResult<VideoInfo> {
        parse(kind, Cursor::new(bytes), bytes.len() as u64)
    }

    #[test]
    fn rejects_image_kinds() {
        let error = read_video_info(Path::new("/nonexistent.jpg"), MediaKind::Jpeg)
            .expect_err("image kind");
        assert!(matches!(error, CoreError::UnsupportedFormat(_)));
    }

    #[test]
    fn missing_file_is_not_found() {
        let error = read_video_info(Path::new("/nonexistent/clip.mp4"), MediaKind::Mp4)
            .expect_err("missing");
        assert_eq!(error.code(), crate::error::ErrorCode::NotFound);
    }

    #[test]
    fn dispatches_by_kind_from_real_files() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mp4 = temp.path().join("a.mp4");
        std::fs::write(&mp4, Mp4Spec::default().build()).expect("write");
        let info = read_video_info(&mp4, MediaKind::Mp4).expect("mp4");
        assert_eq!((info.width, info.height), (1920, 1080));
        assert_eq!(info.codec.as_deref(), Some("h264"));

        let webm = temp.path().join("a.webm");
        std::fs::write(&webm, WebmSpec::default().build().bytes).expect("write");
        let info = read_video_info(&webm, MediaKind::WebM).expect("webm");
        assert_eq!((info.width, info.height), (1280, 720));
        assert_eq!(info.codec.as_deref(), Some("vp9"));

        // A WebM file read as MP4 is an error, not a panic or a wrong answer.
        assert!(read_video_info(&webm, MediaKind::Mp4).is_err());
        assert!(read_video_info(&mp4, MediaKind::WebM).is_err());

        let directory = read_video_info(temp.path(), MediaKind::Mp4).expect_err("directory");
        assert!(matches!(directory, CoreError::InvalidPath(_)));
    }

    #[test]
    fn empty_and_tiny_files_are_errors_for_every_kind() {
        for kind in KINDS {
            for len in 0..40 {
                let zeros = vec![0u8; len];
                assert!(parse_bytes(kind, &zeros).is_err(), "{kind:?} zeros {len}");
                let ones = vec![0xFFu8; len];
                assert!(parse_bytes(kind, &ones).is_err(), "{kind:?} ones {len}");
            }
        }
    }

    #[test]
    fn truncated_mp4_never_panics_and_fails_inside_moov() {
        for moov_last in [false, true] {
            let spec = Mp4Spec {
                moov_last,
                ..Mp4Spec::default()
            };
            let bytes = spec.build();
            let moov_end = spec.moov_end(&bytes);
            for kind in [MediaKind::Mp4, MediaKind::Mov] {
                for len in 0..=bytes.len() {
                    let result = parse_bytes(kind, &bytes[..len]);
                    if len < moov_end {
                        assert!(result.is_err(), "moov_last={moov_last} prefix {len}");
                    } else {
                        assert!(result.is_ok(), "moov_last={moov_last} prefix {len}");
                    }
                }
            }
        }
    }

    #[test]
    fn truncated_webm_never_panics_and_fails_before_tracks_end() {
        for tail_info in [false, true] {
            for seekhead in [false, true] {
                let built = WebmSpec {
                    tail_info,
                    seekhead,
                    ..WebmSpec::default()
                }
                .build();
                for kind in [MediaKind::WebM, MediaKind::Mkv] {
                    for len in 0..=built.bytes.len() {
                        let result = parse_bytes(kind, &built.bytes[..len]);
                        if len < built.essential_len {
                            assert!(
                                result.is_err(),
                                "tail={tail_info} seekhead={seekhead} prefix {len}"
                            );
                        }
                    }
                    assert!(parse_bytes(kind, &built.bytes).is_ok());
                }
            }
        }
    }

    #[test]
    fn the_total_read_budget_is_enforced() {
        // 300,000 empty 8-byte boxes (2.4 MB) with a moov at the very end.
        let mut bytes = Vec::new();
        for _ in 0..300_000 {
            bytes.extend_from_slice(&8u32.to_be_bytes());
            bytes.extend_from_slice(b"free");
        }
        bytes.extend_from_slice(&Mp4Spec::default().moov());
        let mut source = Source::new(Cursor::new(&bytes), bytes.len() as u64);
        let result = mp4::read(&mut source);
        assert!(result.is_err(), "moov beyond the read budget is not found");
        assert!(source.bytes_read() <= READ_BUDGET);
    }

    #[test]
    fn a_normal_file_reads_a_few_hundred_bytes() {
        let bytes = Mp4Spec::default().build();
        let mut source = Source::new(Cursor::new(&bytes), bytes.len() as u64);
        mp4::read(&mut source).expect("read");
        assert!(source.bytes_read() < 2048, "{}", source.bytes_read());

        let built = WebmSpec::default().build();
        let mut source = Source::new(Cursor::new(&built.bytes), built.bytes.len() as u64);
        ebml::read(&mut source).expect("read");
        assert!(source.bytes_read() < 2048, "{}", source.bytes_read());
    }

    #[test]
    fn random_bytes_never_panic() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        let seeds: Vec<Vec<u8>> = vec![
            Mp4Spec::default().build(),
            Mp4Spec {
                moov_last: true,
                big_boxes: true,
                version: 1,
                ..Mp4Spec::default()
            }
            .build(),
            WebmSpec::default().build().bytes,
            WebmSpec {
                tail_info: true,
                unknown_sizes: true,
                ..WebmSpec::default()
            }
            .build()
            .bytes,
        ];
        let mut ok_count = 0usize;
        for iteration in 0..10_000 {
            let kind = KINDS[iteration % KINDS.len()];
            let mut bytes = if iteration % 2 == 0 {
                // Pure noise, sometimes behind a plausible signature.
                let len = rng.below(400);
                let mut noise: Vec<u8> = (0..len).map(|_| rng.next() as u8).collect();
                match iteration % 8 {
                    0 if noise.len() >= 8 => noise[4..8].copy_from_slice(b"ftyp"),
                    2 if noise.len() >= 4 => noise[..4].copy_from_slice(&[0x1A, 0x45, 0xDF, 0xA3]),
                    _ => {}
                }
                noise
            } else {
                // A valid file with a few bytes flipped, or cut short.
                let mut seed = seeds[rng.below(seeds.len())].clone();
                for _ in 0..1 + rng.below(6) {
                    let at = rng.below(seed.len());
                    seed[at] = if rng.below(3) == 0 {
                        0xFF
                    } else {
                        rng.next() as u8
                    };
                }
                if rng.below(4) == 0 {
                    seed.truncate(rng.below(seed.len() + 1));
                }
                seed
            };
            bytes.shrink_to_fit();
            if parse_bytes(kind, &bytes).is_ok() {
                ok_count += 1;
            }
        }
        // Mutations of valid files often survive; pure noise essentially never does.
        assert!(ok_count < 10_000);
    }

    #[test]
    fn hostile_lengths_are_errors() {
        // moov claiming 4 GB.
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&0xFFFF_FFFFu32.to_be_bytes());
        bytes.extend_from_slice(b"moov");
        bytes.extend_from_slice(&[0u8; 64]);
        assert!(parse_bytes(MediaKind::Mp4, &bytes).is_err());

        // largesize of u64::MAX.
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&1u32.to_be_bytes());
        bytes.extend_from_slice(b"moov");
        bytes.extend_from_slice(&u64::MAX.to_be_bytes());
        bytes.extend_from_slice(&[0u8; 64]);
        assert!(parse_bytes(MediaKind::Mp4, &bytes).is_err());

        // EBML header followed by a Segment whose first child claims 2^56 - 2 bytes.
        let mut bytes = ebml_header();
        bytes.extend_from_slice(&[
            0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
        ]);
        bytes.extend_from_slice(&[
            0x15, 0x49, 0xA9, 0x66, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE,
        ]);
        bytes.extend_from_slice(&[0u8; 32]);
        assert!(parse_bytes(MediaKind::WebM, &bytes).is_err());
    }

    #[test]
    #[ignore = "timing measurement; run with --ignored --nocapture"]
    fn read_time_for_1000_generated_files() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut files = Vec::new();
        for index in 0..1000usize {
            let (name, kind, bytes) = match index % 4 {
                0 => (
                    format!("{index}.mp4"),
                    MediaKind::Mp4,
                    Mp4Spec::default().build(),
                ),
                1 => (
                    format!("{index}.mov"),
                    MediaKind::Mov,
                    Mp4Spec {
                        moov_last: true,
                        rotation: 90,
                        ..Mp4Spec::default()
                    }
                    .build(),
                ),
                2 => (
                    format!("{index}.webm"),
                    MediaKind::WebM,
                    WebmSpec::default().build().bytes,
                ),
                _ => (
                    format!("{index}.mkv"),
                    MediaKind::Mkv,
                    WebmSpec {
                        tail_info: true,
                        ..WebmSpec::default()
                    }
                    .build()
                    .bytes,
                ),
            };
            let path = temp.path().join(name);
            std::fs::write(&path, bytes).expect("write");
            files.push((path, kind));
        }
        let started = std::time::Instant::now();
        for (path, kind) in &files {
            read_video_info(path, *kind).expect("read");
        }
        let elapsed = started.elapsed();
        println!(
            "read_video_info: {} files in {:?}, {:?} per file",
            files.len(),
            elapsed,
            elapsed / files.len() as u32
        );
    }
}
