//! The model interface, and turning a catalog entry into pixels a model may see.
//!
//! The model runtime lives in its own crate (`search-model`) so gallery-core builds and tests
//! without ONNX Runtime. It implements [`Embedder`] for each model family and [`EmbedderLoader`]
//! to create one from an installed bundle.

use std::io::{Cursor, Read};
use std::path::Path;

use image::{ImageDecoder, ImageReader, RgbImage};

use super::catalog::EmbeddingWork;
use super::identify::{open_read_only, opened_path_is};
use super::models::ModelSpec;
use super::pathkey;
use crate::error::{CoreError, CoreResult};
use crate::media::MAX_MEDIA_BYTES;
use crate::model::MediaKind;

/// A loaded model. Owned by one worker; not shared between threads.
pub trait Embedder: Send {
    fn spec(&self) -> &'static ModelSpec;
    /// The smallest size, on both sides, worth decoding a photo at. Pixels beyond it are thrown
    /// away by the model's own resize, so decoding stops there (JPEG DCT scaling).
    fn decode_side(&self) -> u32;
    /// A unit-length vector of `spec().dims` values for one upright RGB image.
    fn embed_image(&mut self, image: &RgbImage) -> CoreResult<Vec<f32>>;
    /// A unit-length vector for a search query, comparable with image vectors.
    fn embed_query(&mut self, text: &str) -> CoreResult<Vec<f32>>;
}

/// Creates embedders from installed bundles.
pub trait EmbedderLoader: Send + Sync {
    /// Load `spec` from `dir`. `threads` caps the runtime's own parallelism.
    fn load(
        &self,
        spec: &'static ModelSpec,
        dir: &Path,
        threads: usize,
    ) -> CoreResult<Box<dyn Embedder>>;
}

/// What reading one catalog entry for the model produced.
#[derive(Debug)]
pub enum Prepared {
    /// Upright RGB pixels of exactly the content the catalog recorded.
    Image(RgbImage),
    /// The bytes no longer match the recorded content: the file changed since it was hashed. The
    /// next check requeues it; nothing should be stored.
    Changed,
    /// The file could not be read just now (gone, permission). Not the content's fault.
    Unreadable,
    /// The content is not a usable image (corrupt or unsupported). Recorded as a failure.
    Unusable,
}

/// Read, verify and decode the file for `work`, which must lie inside searchable folder `root`
/// (canonical). The same bytes are hashed and decoded, so the pixels always belong to the
/// content the vector will be stored under.
pub fn prepare(root: &Path, work: &EmbeddingWork, decode_side: u32) -> Prepared {
    match read_verified(root, work) {
        Ok(Some(bytes)) => match decode_upright(&work.path, &bytes, decode_side) {
            Ok(image) => Prepared::Image(image),
            Err(_) => Prepared::Unusable,
        },
        Ok(None) => Prepared::Changed,
        Err(CoreError::UnsupportedFormat(_)) => Prepared::Unusable,
        Err(_) => Prepared::Unreadable,
    }
}

fn read_verified(root: &Path, work: &EmbeddingWork) -> CoreResult<Option<Vec<u8>>> {
    let outside =
        || CoreError::InvalidPath("file is no longer inside its searchable folder".into());
    let root_key = pathkey::key(root).ok_or_else(outside)?;
    let key = pathkey::key(&work.path).ok_or_else(outside)?;
    if !pathkey::is_under(&pathkey::dir_prefix(&root_key), &key) {
        return Err(outside());
    }
    if !std::fs::symlink_metadata(&work.path)?.file_type().is_file() {
        return Err(CoreError::InvalidPath("not a regular file".into()));
    }
    let mut file = open_read_only(&work.path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || !opened_path_is(&file, &work.path)? {
        return Err(outside());
    }
    if metadata.len() > MAX_MEDIA_BYTES {
        return Err(CoreError::UnsupportedFormat("photo is too large".into()));
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    (&mut file)
        .take(MAX_MEDIA_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if super::identify::content_hash(&bytes) != work.hash {
        return Ok(None);
    }
    Ok(Some(bytes))
}

fn decode_upright(path: &Path, bytes: &[u8], side: u32) -> CoreResult<RgbImage> {
    let kind = path
        .extension()
        .and_then(|e| e.to_str())
        .and_then(MediaKind::from_extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("not a photo".into()))?;
    let orientation = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()
        .and_then(|reader| reader.into_decoder().ok())
        .and_then(|mut decoder| decoder.orientation().ok());
    let mut image = crate::fastdecode::decode_bytes_at_least(bytes, kind, side, side)?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    Ok(image.to_rgb8())
}
