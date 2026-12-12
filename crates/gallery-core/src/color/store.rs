//! Where a photo's palette comes from, and how it is stored in the metadata cache.
//!
//! Every palette is computed from the photo's encoded 512 px thumbnail, decoded again: the bytes
//! the thumbnail cache holds. The thumbnail service, the info panel and the AI Search indexer all
//! end up with exactly the same pixels, so the same file always gets the same palette, whichever
//! path computed it first (`docs/proposals/color/t1-results.md`, finding 4).
//!
//! The cache key is the file's path, size and modification time, like the rest of the metadata
//! cache, plus [`PALETTE_VERSION`].

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, CoreResult};
use crate::meta::{MetadataCache, modified_at_ms};
use crate::model::MediaKind;
use crate::thumbs::{ThumbnailService, render_photo_thumbnail};

use super::oklab::Oklab;
use super::palette::{MAX_COLORS, PALETTE_BUCKET, PaletteColor, extract_palette};

/// Bytes per stored color: red, green, blue, accent flag, coverage and salience (f32, little
/// endian). OKLab is derived from the color again when read.
const RECORD_BYTES: usize = 12;

/// A palette as stored: at most [`MAX_COLORS`] records of [`RECORD_BYTES`].
pub fn encode_palette(palette: &[PaletteColor]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(palette.len() * RECORD_BYTES);
    for color in palette.iter().take(MAX_COLORS) {
        bytes.extend_from_slice(&color.rgb);
        bytes.push(u8::from(color.accent));
        bytes.extend_from_slice(&color.coverage.to_le_bytes());
        bytes.extend_from_slice(&color.salience.to_le_bytes());
    }
    bytes
}

/// The palette stored as `bytes`, or `None` if they are not a palette.
///
/// Each color's OKLab value is computed from its stored sRGB value. With snapping that is exactly
/// the value extraction used, since the color is a real pixel.
pub fn decode_palette(bytes: &[u8]) -> Option<Vec<PaletteColor>> {
    let (records, rest) = bytes.as_chunks::<RECORD_BYTES>();
    if !rest.is_empty() || records.len() > MAX_COLORS {
        return None;
    }
    records
        .iter()
        .map(|&[r, g, b, accent, c0, c1, c2, c3, s0, s1, s2, s3]| {
            let rgb = [r, g, b];
            let accent = match accent {
                0 => false,
                1 => true,
                _ => return None,
            };
            let coverage = f32::from_le_bytes([c0, c1, c2, c3]);
            let salience = f32::from_le_bytes([s0, s1, s2, s3]);
            let unit = 0.0..=1.0;
            if !unit.contains(&coverage) || !unit.contains(&salience) {
                return None;
            }
            Some(PaletteColor {
                rgb,
                oklab: Oklab::from_srgb(rgb),
                coverage,
                salience,
                accent,
            })
        })
        .collect()
}

/// The palette of an encoded 512 px thumbnail (JPEG, or PNG for photos with transparency).
pub fn palette_from_thumbnail(bytes: &[u8]) -> CoreResult<Vec<PaletteColor>> {
    let image = image::load_from_memory(bytes)
        .map_err(|error| CoreError::DecodeFailed(error.to_string()))?;
    Ok(extract_palette(&image))
}

/// A photo's palette, computed now: its 512 px thumbnail is rendered in memory exactly as the
/// thumbnail service renders it, then decoded and analysed. Nothing is written to the thumbnail
/// cache, so background work over many photos does not fill the disk with large thumbnails.
pub fn compute_palette(path: &Path) -> CoreResult<Vec<PaletteColor>> {
    palette_from_thumbnail(&render_photo_thumbnail(path, PALETTE_BUCKET)?)
}

/// Make sure the photo at `path` (canonical) has a cached palette, computing it if it has none.
/// For background work. Returns whether a palette was computed. Videos are skipped.
pub fn ensure_palette(cache: &MetadataCache, path: &Path) -> CoreResult<bool> {
    if photo_kind(path).is_err() {
        return Ok(false);
    }
    let version = file_version(path)?;
    if cache.palette(path, version.0, version.1)?.is_some() {
        return Ok(false);
    }
    let palette = compute_palette(path)?;
    store_if_unchanged(cache, path, version, &palette)?;
    Ok(true)
}

/// One photo's or video's palette, for the info panel: from the cache, or computed from its
/// 512 px thumbnail, which the thumbnail service serves from memory or disk, or renders (the
/// viewer shows that thumbnail anyway). A video's palette is its thumbnail frame's. The palette is
/// cached when `cache` is given. A cache that fails to read or write never fails the request.
pub fn media_palette(
    path: &Path,
    thumbs: &ThumbnailService,
    cache: Option<&MetadataCache>,
) -> CoreResult<Vec<PaletteColor>> {
    let path = canonical_media(path)?;
    let version = file_version(&path)?;
    if let Some(palette) =
        cache.and_then(|cache| cache.palette(&path, version.0, version.1).ok().flatten())
    {
        return Ok(palette);
    }
    let thumbnail = thumbs.get(&path, PALETTE_BUCKET)?;
    let palette = palette_from_thumbnail(&thumbnail.bytes)?;
    if let Some(cache) = cache {
        let _ = store_if_unchanged(cache, &path, version, &palette);
    }
    Ok(palette)
}

/// Store `palette` under `version` only if the file still has that size and date: a file that
/// changed while its palette was computed may have given other pixels.
pub(crate) fn store_if_unchanged(
    cache: &MetadataCache,
    path: &Path,
    version: (u64, u64),
    palette: &[PaletteColor],
) -> CoreResult<()> {
    if file_version(path)? == version {
        cache.put_palette(path, version.0, version.1, palette)?;
    }
    Ok(())
}

/// A file's size and modification time in milliseconds: the cache key besides its path.
pub(crate) fn file_version(path: &Path) -> CoreResult<(u64, u64)> {
    let metadata = fs::metadata(path)?;
    Ok((metadata.len(), modified_at_ms(&metadata)))
}

fn photo_kind(path: &Path) -> CoreResult<MediaKind> {
    path.extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .filter(|kind| !kind.is_video())
        .ok_or_else(|| CoreError::UnsupportedFormat("palettes are computed for photos".into()))
}

fn canonical_media(path: &Path) -> CoreResult<PathBuf> {
    if !path.is_absolute() {
        return Err(CoreError::InvalidPath("path is not absolute".into()));
    }
    let canonical = path.canonicalize()?;
    if !canonical.is_file() {
        return Err(CoreError::InvalidPath("not a regular file".into()));
    }
    canonical
        .extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("not a photo or video".into()))?;
    Ok(canonical)
}
