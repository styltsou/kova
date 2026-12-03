//! Builders for tiny synthetic MP4 and WebM headers used by the tests. Nothing here decodes
//! or needs ffmpeg: the files are boxes and elements with no real media in them.

// ---- ISO BMFF ----

#[derive(Clone)]
pub(crate) struct Mp4Spec {
    /// Version of `mvhd`, `tkhd` and `mdhd`: 0 (32-bit fields) or 1 (64-bit fields).
    pub version: u8,
    pub timescale: u32,
    pub duration: u64,
    /// Seconds since 1904-01-01.
    pub created_secs: u64,
    pub width: u32,
    pub height: u32,
    pub rotation: u16,
    pub tag: [u8; 4],
    pub moov_last: bool,
    /// Every box uses a 64-bit `largesize`.
    pub big_boxes: bool,
    pub audio_first: bool,
    pub video: bool,
    /// Overrides the `tkhd` size (for example `(0, 0)`).
    pub tkhd_size: Option<(u32, u32)>,
    /// The size in the video sample entry.
    pub stsd_size: (u16, u16),
}

impl Default for Mp4Spec {
    fn default() -> Self {
        Self {
            version: 0,
            timescale: 600,
            duration: 3000,
            created_secs: 3_786_912_000, // 2024-01-01T00:00:00Z
            width: 1920,
            height: 1080,
            rotation: 0,
            tag: *b"avc1",
            moov_last: false,
            big_boxes: false,
            audio_first: false,
            video: true,
            tkhd_size: None,
            stsd_size: (1920, 1080),
        }
    }
}

fn be32(value: u32) -> [u8; 4] {
    value.to_be_bytes()
}

impl Mp4Spec {
    fn boxed(&self, kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::new();
        if self.big_boxes {
            bytes.extend_from_slice(&be32(1));
            bytes.extend_from_slice(kind);
            bytes.extend_from_slice(&(payload.len() as u64 + 16).to_be_bytes());
        } else {
            bytes.extend_from_slice(&be32(payload.len() as u32 + 8));
            bytes.extend_from_slice(kind);
        }
        bytes.extend_from_slice(payload);
        bytes
    }

    pub fn ftyp(&self) -> Vec<u8> {
        self.boxed(b"ftyp", b"isom\0\0\x02\0isomiso2mp41")
    }

    /// `creation, modification, timescale, duration` in the layout shared by mvhd and mdhd.
    fn time_fields(&self, timescale: u32, duration: u64) -> Vec<u8> {
        let mut bytes = vec![self.version, 0, 0, 0];
        if self.version == 1 {
            bytes.extend_from_slice(&self.created_secs.to_be_bytes());
            bytes.extend_from_slice(&self.created_secs.to_be_bytes());
            bytes.extend_from_slice(&be32(timescale));
            bytes.extend_from_slice(&duration.to_be_bytes());
        } else {
            bytes.extend_from_slice(&be32(self.created_secs as u32));
            bytes.extend_from_slice(&be32(self.created_secs as u32));
            bytes.extend_from_slice(&be32(timescale));
            bytes.extend_from_slice(&be32(duration as u32));
        }
        bytes
    }

    fn mvhd(&self) -> Vec<u8> {
        let mut payload = self.time_fields(self.timescale, self.duration);
        payload.extend_from_slice(&[0u8; 80]); // rate, volume, matrix, next track id, ...
        self.boxed(b"mvhd", &payload)
    }

    fn mdhd(&self) -> Vec<u8> {
        let mut payload = self.time_fields(self.timescale, self.duration);
        payload.extend_from_slice(&[0x55, 0xC4, 0, 0]); // language "und", quality
        self.boxed(b"mdhd", &payload)
    }

    fn matrix(&self) -> [i32; 9] {
        const ONE: i32 = 0x0001_0000;
        let (a, b, c, d) = match self.rotation {
            90 => (0, ONE, -ONE, 0),
            180 => (-ONE, 0, 0, -ONE),
            270 => (0, -ONE, ONE, 0),
            _ => (ONE, 0, 0, ONE),
        };
        [a, b, 0, c, d, 0, 0, 0, 0x4000_0000]
    }

    fn tkhd(&self) -> Vec<u8> {
        let mut payload = vec![self.version, 0, 0, 3];
        if self.version == 1 {
            payload.extend_from_slice(&[0u8; 8 + 8]); // creation, modification
            payload.extend_from_slice(&be32(1)); // track id
            payload.extend_from_slice(&[0u8; 4 + 8]); // reserved, duration
        } else {
            payload.extend_from_slice(&[0u8; 4 + 4]);
            payload.extend_from_slice(&be32(1));
            payload.extend_from_slice(&[0u8; 4 + 4]);
        }
        payload.extend_from_slice(&[0u8; 8 + 8]); // reserved, layer, group, volume, reserved
        for value in self.matrix() {
            payload.extend_from_slice(&value.to_be_bytes());
        }
        let (width, height) = self.tkhd_size.unwrap_or((self.width, self.height));
        payload.extend_from_slice(&be32(width << 16));
        payload.extend_from_slice(&be32(height << 16));
        self.boxed(b"tkhd", &payload)
    }

    fn hdlr(&self, handler: &[u8; 4]) -> Vec<u8> {
        let mut payload = vec![0u8; 8];
        payload.extend_from_slice(handler);
        payload.extend_from_slice(&[0u8; 12]);
        payload.extend_from_slice(b"Handler\0");
        self.boxed(b"hdlr", &payload)
    }

    fn video_stsd(&self) -> Vec<u8> {
        let mut entry = Vec::new();
        entry.extend_from_slice(&be32(86));
        entry.extend_from_slice(&self.tag);
        entry.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]); // reserved, data reference index
        entry.extend_from_slice(&[0u8; 16]); // predefined, reserved
        entry.extend_from_slice(&self.stsd_size.0.to_be_bytes());
        entry.extend_from_slice(&self.stsd_size.1.to_be_bytes());
        entry.resize(86, 0);
        let mut payload = vec![0, 0, 0, 0];
        payload.extend_from_slice(&be32(1));
        payload.extend_from_slice(&entry);
        self.boxed(b"stsd", &payload)
    }

    fn audio_stsd(&self) -> Vec<u8> {
        let mut entry = Vec::new();
        entry.extend_from_slice(&be32(36));
        entry.extend_from_slice(b"mp4a");
        entry.resize(36, 0);
        let mut payload = vec![0, 0, 0, 0];
        payload.extend_from_slice(&be32(1));
        payload.extend_from_slice(&entry);
        self.boxed(b"stsd", &payload)
    }

    fn trak(&self, video: bool) -> Vec<u8> {
        let stsd = if video {
            self.video_stsd()
        } else {
            self.audio_stsd()
        };
        let stts = self.boxed(b"stts", &[0u8; 8]);
        let stbl = self.boxed(b"stbl", &[stsd, stts].concat());
        let media_header = self.boxed(b"vmhd", &[0u8; 12]);
        let minf = self.boxed(b"minf", &[media_header, stbl].concat());
        let handler = if video { b"vide" } else { b"soun" };
        let mdia = self.boxed(b"mdia", &[self.mdhd(), self.hdlr(handler), minf].concat());
        let edts = self.boxed(b"edts", &[0u8; 20]);
        self.boxed(b"trak", &[self.tkhd(), edts, mdia].concat())
    }

    pub fn moov(&self) -> Vec<u8> {
        let mut payload = self.mvhd();
        if self.audio_first || !self.video {
            payload.extend_from_slice(&self.trak(false));
        }
        if self.video {
            payload.extend_from_slice(&self.trak(true));
        }
        payload.extend_from_slice(&self.boxed(b"udta", &[0u8; 24]));
        self.boxed(b"moov", &payload)
    }

    pub fn build(&self) -> Vec<u8> {
        let mut bytes = self.ftyp();
        bytes.extend_from_slice(&self.boxed(b"free", &[0u8; 16]));
        if !self.moov_last {
            bytes.extend_from_slice(&self.moov());
        }
        bytes.extend_from_slice(&self.boxed(b"mdat", &[0xA5u8; 300]));
        if self.moov_last {
            bytes.extend_from_slice(&self.moov());
        }
        bytes
    }

    /// Offset just past the `moov` box in a file built by [`Self::build`].
    pub fn moov_end(&self, bytes: &[u8]) -> usize {
        let mut position = 0usize;
        loop {
            let size = u32::from_be_bytes(bytes[position..position + 4].try_into().expect("size"));
            let kind = &bytes[position + 4..position + 8];
            let len = if size == 1 {
                u64::from_be_bytes(
                    bytes[position + 8..position + 16]
                        .try_into()
                        .expect("large"),
                ) as usize
            } else {
                size as usize
            };
            position += len;
            if kind == b"moov" {
                return position;
            }
        }
    }
}

// ---- EBML ----

#[derive(Clone)]
pub(crate) struct WebmSpec {
    pub seekhead: bool,
    /// Put `Info` and `Tracks` after the `Cluster`.
    pub tail_info: bool,
    /// `Segment` and `Cluster` have unknown sizes.
    pub unknown_sizes: bool,
    pub info: bool,
    pub timestamp_scale: Option<u64>,
    pub duration: Option<f64>,
    pub wide_float: bool,
    /// Nanoseconds since 2001-01-01.
    pub date_ns: Option<i64>,
    pub codec_id: String,
    pub width: u64,
    pub height: u64,
    pub audio_first: bool,
    pub video: bool,
    pub cluster_bytes: usize,
}

impl Default for WebmSpec {
    fn default() -> Self {
        Self {
            seekhead: true,
            tail_info: false,
            unknown_sizes: false,
            info: true,
            timestamp_scale: Some(1_000_000),
            duration: Some(12_500.0),
            wide_float: true,
            date_ns: Some(725_760_000_000_000_000), // 2024-01-01T00:00:00Z
            codec_id: "V_VP9".into(),
            width: 1280,
            height: 720,
            audio_first: false,
            video: true,
            cluster_bytes: 256,
        }
    }
}

pub(crate) struct BuiltWebm {
    pub bytes: Vec<u8>,
    /// Every prefix shorter than this cannot contain the video track.
    pub essential_len: usize,
}

const UNKNOWN_SIZE: [u8; 8] = [0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF];

fn id_bytes(id: u32) -> Vec<u8> {
    let bytes = id.to_be_bytes();
    let skip = bytes.iter().take_while(|byte| **byte == 0).count();
    bytes[skip..].to_vec()
}

fn size_bytes(len: u64) -> Vec<u8> {
    let width = (1..=8usize)
        .find(|width| len < (1u64 << (7 * width)) - 1)
        .expect("size fits in 8 bytes");
    let value = len | (1u64 << (7 * width));
    value.to_be_bytes()[8 - width..].to_vec()
}

pub(crate) fn ebml_elem(id: u32, payload: &[u8]) -> Vec<u8> {
    let mut bytes = id_bytes(id);
    bytes.extend_from_slice(&size_bytes(payload.len() as u64));
    bytes.extend_from_slice(payload);
    bytes
}

fn ebml_unknown(id: u32, payload: &[u8]) -> Vec<u8> {
    let mut bytes = id_bytes(id);
    bytes.extend_from_slice(&UNKNOWN_SIZE);
    bytes.extend_from_slice(payload);
    bytes
}

fn uint_bytes(value: u64) -> Vec<u8> {
    let bytes = value.to_be_bytes();
    let skip = bytes.iter().take_while(|byte| **byte == 0).count().min(7);
    bytes[skip..].to_vec()
}

fn ebml_uint(id: u32, value: u64) -> Vec<u8> {
    ebml_elem(id, &uint_bytes(value))
}

fn ebml_text(id: u32, text: &str) -> Vec<u8> {
    ebml_elem(id, text.as_bytes())
}

pub(crate) fn ebml_header() -> Vec<u8> {
    ebml_elem(
        0x1A45_DFA3,
        &[ebml_text(0x4282, "webm"), ebml_uint(0x4287, 4)].concat(),
    )
}

impl WebmSpec {
    fn info_element(&self) -> Vec<u8> {
        let mut payload = Vec::new();
        if let Some(scale) = self.timestamp_scale {
            payload.extend_from_slice(&ebml_uint(0x2A_D7B1, scale));
        }
        if let Some(duration) = self.duration {
            let bytes = if self.wide_float {
                duration.to_be_bytes().to_vec()
            } else {
                (duration as f32).to_be_bytes().to_vec()
            };
            payload.extend_from_slice(&ebml_elem(0x4489, &bytes));
        }
        if let Some(date) = self.date_ns {
            payload.extend_from_slice(&ebml_elem(0x4461, &date.to_be_bytes()));
        }
        payload.extend_from_slice(&ebml_text(0x4D80, "kova-test"));
        payload.extend_from_slice(&ebml_text(0x5741, "kova-test"));
        ebml_elem(0x1549_A966, &payload)
    }

    fn tracks_element(&self) -> Vec<u8> {
        let audio = ebml_elem(
            0xAE,
            &[
                ebml_uint(0xD7, 2),
                ebml_uint(0x83, 2),
                ebml_text(0x86, "A_OPUS"),
                ebml_elem(0xE1, &ebml_elem(0xB5, &48_000f64.to_be_bytes())),
            ]
            .concat(),
        );
        let video = ebml_elem(
            0xAE,
            &[
                ebml_uint(0xD7, 1),
                ebml_uint(0x83, 1),
                ebml_text(0x86, &self.codec_id),
                ebml_elem(0x63A2, &[0x5Au8; 300]),
                ebml_elem(
                    0xE0,
                    &[ebml_uint(0xB0, self.width), ebml_uint(0xBA, self.height)].concat(),
                ),
            ]
            .concat(),
        );
        let mut entries = Vec::new();
        if self.audio_first || !self.video {
            entries.extend_from_slice(&audio);
        }
        if self.video {
            entries.extend_from_slice(&video);
        }
        if !self.audio_first && self.video {
            entries.extend_from_slice(&audio);
        }
        ebml_elem(0x1654_AE6B, &entries)
    }

    fn cluster_element(&self) -> Vec<u8> {
        let mut payload = ebml_uint(0xE7, 0);
        let mut remaining = self.cluster_bytes;
        while remaining > 0 {
            let chunk = remaining.min(1000);
            payload.extend_from_slice(&ebml_elem(0xA3, &vec![0x11u8; chunk]));
            remaining -= chunk;
        }
        if self.unknown_sizes {
            ebml_unknown(0x1F43_B675, &payload)
        } else {
            ebml_elem(0x1F43_B675, &payload)
        }
    }

    fn seek_head(&self, info_at: u64, tracks_at: u64, cluster_at: u64) -> Vec<u8> {
        let seek = |id: u32, at: u64| {
            let position = ebml_elem(0x53AC, &(at as u32).to_be_bytes());
            ebml_elem(
                0x4DBB,
                &[ebml_elem(0x53AB, &id.to_be_bytes()), position].concat(),
            )
        };
        let mut entries = Vec::new();
        if self.info {
            entries.extend_from_slice(&seek(0x1549_A966, info_at));
        }
        entries.extend_from_slice(&seek(0x1654_AE6B, tracks_at));
        entries.extend_from_slice(&seek(0x1F43_B675, cluster_at));
        ebml_elem(0x114D_9B74, &entries)
    }

    pub fn build(&self) -> BuiltWebm {
        let info = if self.info {
            self.info_element()
        } else {
            Vec::new()
        };
        let tracks = self.tracks_element();
        let cluster = self.cluster_element();
        let void = ebml_elem(0xEC, &[0u8; 50]);
        let head_len = if self.seekhead {
            self.seek_head(0, 0, 0).len() + void.len()
        } else {
            0
        } as u64;

        let (info_at, tracks_at, cluster_at) = if self.tail_info {
            let cluster_at = head_len;
            let info_at = cluster_at + cluster.len() as u64;
            (info_at, info_at + info.len() as u64, cluster_at)
        } else {
            let info_at = head_len;
            let tracks_at = info_at + info.len() as u64;
            (info_at, tracks_at, tracks_at + tracks.len() as u64)
        };

        let mut segment = Vec::new();
        if self.seekhead {
            segment.extend_from_slice(&self.seek_head(info_at, tracks_at, cluster_at));
            segment.extend_from_slice(&void);
        }
        let essential_in_segment;
        if self.tail_info {
            segment.extend_from_slice(&cluster);
            segment.extend_from_slice(&info);
            segment.extend_from_slice(&tracks);
            essential_in_segment = segment.len();
        } else {
            segment.extend_from_slice(&info);
            segment.extend_from_slice(&tracks);
            essential_in_segment = segment.len();
            segment.extend_from_slice(&cluster);
        }

        let mut bytes = ebml_header();
        let segment_header_len;
        if self.unknown_sizes {
            let element = ebml_unknown(0x1853_8067, &segment);
            segment_header_len = element.len() - segment.len();
            bytes.extend_from_slice(&element);
        } else {
            let element = ebml_elem(0x1853_8067, &segment);
            segment_header_len = element.len() - segment.len();
            bytes.extend_from_slice(&element);
        }
        let essential_len = bytes.len() - segment.len() + essential_in_segment;
        debug_assert!(segment_header_len > 0);
        BuiltWebm {
            bytes,
            essential_len,
        }
    }
}
