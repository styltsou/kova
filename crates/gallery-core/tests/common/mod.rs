//! Shared fixtures for the editing integration tests.
//!
//! Every fixture lives in a temporary directory under `/tmp`, which is its own mount, so anything
//! these tests trash lands in `/tmp/.Trash-<uid>` and never in the user's home Trash. Whatever a
//! test leaves in that Trash is purged when its [`Fixture`] is dropped.
#![allow(dead_code)]

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use gallery_core::{Faults, Stage};
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, ImageEncoder, Rgb, RgbImage, Rgba, RgbaImage};

pub struct Fixture {
    dir: tempfile::TempDir,
}

impl Fixture {
    pub fn new() -> Self {
        Self {
            dir: tempfile::tempdir().expect("tempdir"),
        }
    }

    pub fn root(&self) -> PathBuf {
        self.dir.path().canonicalize().expect("canonical root")
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.root().join(name)
    }

    /// Every entry in the fixture directory, hidden ones included, sorted.
    pub fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(self.root())
            .expect("read_dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        names.sort();
        names
    }

    pub fn temp_files(&self) -> Vec<String> {
        self.names()
            .into_iter()
            .filter(|name| name.contains(".folio-tmp"))
            .collect()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let root = self.dir.path().canonicalize().unwrap_or_default();
        if let Ok(items) = trash::os_limited::list() {
            let ours: Vec<_> = items
                .into_iter()
                .filter(|item| item.original_path().starts_with(&root))
                .collect();
            if !ours.is_empty() {
                let _ = trash::os_limited::purge_all(ours);
            }
        }
    }
}

/// How many trashed items came from this fixture directory.
pub fn trashed_from(root: &Path) -> Vec<PathBuf> {
    trash::os_limited::list()
        .expect("list trash")
        .into_iter()
        .map(|item| item.original_path())
        .filter(|path| path.starts_with(root))
        .collect()
}

/// A colour per quadrant, so any orientation or crop mistake is visible: red top-left, green
/// top-right, blue bottom-left, yellow bottom-right.
pub fn quadrants(width: u32, height: u32) -> RgbImage {
    RgbImage::from_fn(width, height, |x, y| {
        match (x < width / 2, y < height / 2) {
            (true, true) => Rgb([220, 20, 20]),
            (false, true) => Rgb([20, 200, 20]),
            (true, false) => Rgb([20, 20, 220]),
            (false, false) => Rgb([230, 230, 20]),
        }
    })
}

pub fn write_png(path: &Path, image: &RgbImage) {
    image.save(path).expect("png fixture");
}

pub fn write_jpeg(path: &Path, image: &RgbImage, icc: Option<&[u8]>) {
    let mut bytes = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut bytes, 95);
    if let Some(profile) = icc {
        encoder.set_icc_profile(profile.to_vec()).expect("icc");
    }
    encoder
        .write_image(
            image.as_raw(),
            image.width(),
            image.height(),
            image::ExtendedColorType::Rgb8,
        )
        .expect("jpeg fixture");
    fs::write(path, bytes).expect("write jpeg");
}

pub fn alpha_png(path: &Path, width: u32, height: u32) {
    RgbaImage::from_fn(width, height, |x, y| {
        Rgba([
            (x * 7) as u8,
            (y * 9) as u8,
            100,
            if (x + y) % 2 == 0 { 255 } else { 90 },
        ])
    })
    .save(path)
    .expect("alpha png");
}

pub fn decode(path: &Path) -> DynamicImage {
    image::open(path).expect("decodes")
}

/// Whether `pixel` is within `tolerance` of `expected` on every channel (JPEG is lossy).
pub fn near(pixel: [u8; 3], expected: [u8; 3], tolerance: i16) -> bool {
    pixel
        .iter()
        .zip(expected)
        .all(|(actual, wanted)| (i16::from(*actual) - i16::from(wanted)).abs() <= tolerance)
}

/// Fails exactly one stage with an injected I/O error.
pub struct FailAt(pub Stage);

impl Faults for FailAt {
    fn at(&self, stage: Stage) -> io::Result<()> {
        if stage == self.0 {
            Err(io::Error::other("injected failure"))
        } else {
            Ok(())
        }
    }
}
