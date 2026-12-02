//! Camera and exposure details for the viewer's info panel.
//!
//! Read on demand for the one image being inspected; never part of listing or browsing. Missing
//! or unreadable EXIF is not an error: it simply yields no fields.

use std::fs::File;
use std::io::BufReader;
use std::path::Path;

use exif::{In, Reader, Tag, Value};

use crate::error::CoreResult;
use crate::scan::canonicalize_file;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ExifDetails {
    pub make: Option<String>,
    pub model: Option<String>,
    pub lens: Option<String>,
    pub focal_length_mm: Option<f64>,
    pub aperture: Option<f64>,
    /// Exposure time as a fraction of a second: `(numerator, denominator)`.
    pub exposure_time: Option<(u32, u32)>,
    pub iso: Option<u32>,
}

impl ExifDetails {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

fn text(exif: &exif::Exif, tag: Tag) -> Option<String> {
    let field = exif.get_field(tag, In::PRIMARY)?;
    let Value::Ascii(values) = &field.value else {
        return None;
    };
    let value = String::from_utf8_lossy(values.first()?)
        .trim_matches(|c: char| c.is_whitespace() || c == '\0')
        .to_string();
    (!value.is_empty()).then_some(value)
}

fn rational(exif: &exif::Exif, tag: Tag) -> Option<(u32, u32)> {
    let field = exif.get_field(tag, In::PRIMARY)?;
    let Value::Rational(values) = &field.value else {
        return None;
    };
    let value = values.first()?;
    (value.denom != 0 && value.num != 0).then_some((value.num, value.denom))
}

fn decimal(exif: &exif::Exif, tag: Tag) -> Option<f64> {
    rational(exif, tag).map(|(num, denom)| f64::from(num) / f64::from(denom))
}

pub fn read_details(path: &Path) -> CoreResult<ExifDetails> {
    let canonical = canonicalize_file(path)?;
    let file = File::open(&canonical)?;
    let mut reader = BufReader::new(file);

    let Ok(exif) = Reader::new().read_from_container(&mut reader) else {
        return Ok(ExifDetails::default());
    };

    Ok(ExifDetails {
        make: text(&exif, Tag::Make),
        model: text(&exif, Tag::Model),
        lens: text(&exif, Tag::LensModel),
        focal_length_mm: decimal(&exif, Tag::FocalLength),
        aperture: decimal(&exif, Tag::FNumber),
        exposure_time: rational(&exif, Tag::ExposureTime),
        iso: exif
            .get_field(Tag::PhotographicSensitivity, In::PRIMARY)
            .and_then(|field| field.value.get_uint(0))
            .filter(|iso| *iso > 0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ErrorCode;
    use little_exif::exif_tag::ExifTag;
    use little_exif::metadata::Metadata;
    use little_exif::rational::uR64;

    fn jpeg(path: &Path) {
        image::RgbImage::from_pixel(8, 8, image::Rgb([10, 20, 30]))
            .save(path)
            .expect("jpeg fixture");
    }

    #[test]
    fn reads_camera_lens_and_exposure_fields() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("shot.jpg");
        jpeg(&path);

        let mut metadata = Metadata::new();
        metadata.set_tag(ExifTag::Make("Fujifilm".into()));
        metadata.set_tag(ExifTag::Model("X-T5".into()));
        metadata.set_tag(ExifTag::LensModel("XF35mmF1.4 R".into()));
        metadata.set_tag(ExifTag::FocalLength(vec![uR64 {
            nominator: 35,
            denominator: 1,
        }]));
        metadata.set_tag(ExifTag::FNumber(vec![uR64 {
            nominator: 14,
            denominator: 10,
        }]));
        metadata.set_tag(ExifTag::ExposureTime(vec![uR64 {
            nominator: 1,
            denominator: 250,
        }]));
        metadata.set_tag(ExifTag::ISO(vec![400]));
        metadata.write_to_file(&path).expect("write exif");

        let details = read_details(&path).expect("details");

        assert_eq!(details.make.as_deref(), Some("Fujifilm"));
        assert_eq!(details.model.as_deref(), Some("X-T5"));
        assert_eq!(details.lens.as_deref(), Some("XF35mmF1.4 R"));
        assert_eq!(details.focal_length_mm, Some(35.0));
        assert_eq!(details.aperture, Some(1.4));
        assert_eq!(details.exposure_time, Some((1, 250)));
        assert_eq!(details.iso, Some(400));
    }

    #[test]
    fn images_without_exif_yield_no_fields_instead_of_an_error() {
        let temp = tempfile::tempdir().expect("tempdir");
        let jpeg_path = temp.path().join("plain.jpg");
        jpeg(&jpeg_path);
        let png_path = temp.path().join("plain.png");
        image::RgbImage::from_pixel(4, 4, image::Rgb([1, 2, 3]))
            .save(&png_path)
            .expect("png fixture");

        assert!(read_details(&jpeg_path).expect("jpeg").is_empty());
        assert!(read_details(&png_path).expect("png").is_empty());
    }

    #[test]
    fn partial_exif_only_fills_what_exists() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("partial.jpg");
        jpeg(&path);
        let mut metadata = Metadata::new();
        metadata.set_tag(ExifTag::Model("Pixel 8".into()));
        metadata.write_to_file(&path).expect("write exif");

        let details = read_details(&path).expect("details");

        assert_eq!(details.model.as_deref(), Some("Pixel 8"));
        assert_eq!(details.make, None);
        assert_eq!(details.iso, None);
        assert_eq!(details.exposure_time, None);
    }

    #[test]
    fn corrupt_and_missing_files_do_not_panic() {
        let temp = tempfile::tempdir().expect("tempdir");
        let corrupt = temp.path().join("corrupt.jpg");
        std::fs::write(&corrupt, b"not a jpeg at all").expect("fixture");

        assert!(read_details(&corrupt).expect("corrupt is empty").is_empty());
        assert_eq!(
            read_details(&temp.path().join("missing.jpg"))
                .expect_err("missing")
                .code(),
            ErrorCode::NotFound
        );
    }
}
