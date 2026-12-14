//! Opening a video for positioned reads, with no shared cursor.

use std::fs::File;
use std::path::Path;

use crate::error::CoreResult;

use super::validate::validate_video;

/// Positioned read that does not move a shared cursor.
#[cfg(unix)]
fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(buffer, offset)
}

#[cfg(windows)]
fn read_exact_at(file: &File, mut buffer: &mut [u8], mut offset: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buffer.is_empty() {
        let read = file.seek_read(buffer, offset)?;
        if read == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        buffer = &mut buffer[read..];
        offset += read as u64;
    }
    Ok(())
}

#[cfg(not(any(unix, windows)))]
fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = file;
    file.seek(SeekFrom::Start(offset))?;
    file.read_exact(buffer)
}
/// An open video for positioned reads. It holds one file handle and no cursor, so many
/// requests may read through one `Arc<VideoReader>` at once. A video is never read whole.
#[derive(Debug)]
pub struct VideoReader {
    file: File,
    total: u64,
    mime: &'static str,
}

impl VideoReader {
    /// Size of the opened file, in bytes.
    pub fn total(&self) -> u64 {
        self.total
    }

    pub fn mime(&self) -> &'static str {
        self.mime
    }

    /// Read exactly `len` bytes at `offset`. A read that reaches past the end of the file is an
    /// `UnexpectedEof` error, so a file that shrank while streaming surfaces as an error instead
    /// of a short body.
    pub fn read_at(&self, offset: u64, len: usize) -> std::io::Result<Vec<u8>> {
        let mut bytes = vec![0u8; len];
        read_exact_at(&self.file, &mut bytes, offset)?;
        Ok(bytes)
    }
}

/// Validate `path` as a video and open it for positioned reads.
pub fn open_video(path: &Path) -> CoreResult<VideoReader> {
    let video = validate_video(path)?;
    let file = File::open(&video.path)?;
    let total = file.metadata()?.len();
    Ok(VideoReader {
        file,
        total,
        mime: video.mime,
    })
}
