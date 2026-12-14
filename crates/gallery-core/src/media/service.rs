//! The service the protocol handlers share: a small rendition cache and one decode at a time.

use std::fs;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use lru::LruCache;

use crate::error::{CoreError, CoreResult};
use crate::meta::modified_at_ms;

use super::photo::{MediaFile, needs_rendition, render};
use super::validate::{refuse_whole_video, validate};

/// Decoded renditions kept for quick back-and-forth stepping.
const RENDITION_CACHE_ENTRIES: usize = 3;
type RenditionKey = (PathBuf, u64, u64);

/// Serves viewer media with a small cache of renditions and at most one decode in flight, so
/// stepping through a folder of 100 MP photos cannot exhaust memory.
pub struct MediaService {
    renditions: Mutex<LruCache<RenditionKey, Arc<MediaFile>>>,
    decode: Mutex<()>,
}

impl Default for MediaService {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaService {
    pub fn new() -> Self {
        Self {
            renditions: Mutex::new(LruCache::new(
                NonZeroUsize::new(RENDITION_CACHE_ENTRIES).expect("non-zero"),
            )),
            decode: Mutex::new(()),
        }
    }

    pub fn get(&self, path: &Path) -> CoreResult<Arc<MediaFile>> {
        let file = validate(path)?;
        refuse_whole_video(&file)?;

        if !needs_rendition(&file) {
            let bytes = fs::read(&file.path)?;
            return Ok(Arc::new(MediaFile {
                bytes,
                mime: file.kind.mime_type(),
            }));
        }

        let key = (
            file.path.clone(),
            fs::metadata(&file.path)
                .map(|m| modified_at_ms(&m))
                .unwrap_or(0),
            file.size,
        );
        if let Some(hit) = self.cached(&key) {
            return Ok(hit);
        }

        // Serialize decodes; whoever waited may find the rendition already made.
        let _decoding = self
            .decode
            .lock()
            .map_err(|_| CoreError::Internal("decode lock poisoned".into()))?;
        if let Some(hit) = self.cached(&key) {
            return Ok(hit);
        }

        let rendition = Arc::new(render(&file.path, file.kind)?);
        if let Ok(mut cache) = self.renditions.lock() {
            cache.put(key, Arc::clone(&rendition));
        }
        Ok(rendition)
    }

    fn cached(&self, key: &RenditionKey) -> Option<Arc<MediaFile>> {
        self.renditions.lock().ok()?.get(key).cloned()
    }
}
