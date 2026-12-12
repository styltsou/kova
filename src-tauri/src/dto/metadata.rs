//! Image metadata, progress counters and the viewer's info panel.

use gallery_core::color::PaletteColor;
use gallery_core::{ExifDetails, ImageMeta};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetaDto {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub orientation: u8,
    pub date_taken_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
}

impl ImageMetaDto {
    pub fn from_core(meta: ImageMeta) -> Option<Self> {
        Some(Self {
            path: meta.path.to_str()?.to_string(),
            width: meta.width,
            height: meta.height,
            orientation: meta.orientation,
            date_taken_ms: meta.date_taken_ms,
            duration_ms: meta.duration_ms,
            codec: meta.codec,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataProgressDto {
    pub completed: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbProgressDto {
    pub pending: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExifDetailsDto {
    pub make: Option<String>,
    pub model: Option<String>,
    pub lens: Option<String>,
    pub focal_length_mm: Option<f64>,
    pub aperture: Option<f64>,
    /// `[numerator, denominator]` seconds.
    pub exposure_time: Option<[u32; 2]>,
    pub iso: Option<u32>,
}

impl From<ExifDetails> for ExifDetailsDto {
    fn from(details: ExifDetails) -> Self {
        Self {
            make: details.make,
            model: details.model,
            lens: details.lens,
            focal_length_mm: details.focal_length_mm,
            aperture: details.aperture,
            exposure_time: details.exposure_time.map(|(num, denom)| [num, denom]),
            iso: details.iso,
        }
    }
}

/// One color of a photo's palette. Palettes come most salient first.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteColorDto {
    /// `#rrggbb`, lowercase.
    pub hex: String,
    /// Share of the photo nearest to this color, 0 to 1.
    pub coverage: f32,
    /// How much the color stands out, 0 to 1; the palette is ordered by it.
    pub salience: f32,
    /// A small vivid detail rather than a broad area.
    pub accent: bool,
}

impl From<&PaletteColor> for PaletteColorDto {
    fn from(color: &PaletteColor) -> Self {
        Self {
            hex: color.hex(),
            coverage: color.coverage,
            salience: color.salience,
            accent: color.accent,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_meta_omits_video_fields_when_absent() {
        let meta = |duration_ms, codec| ImageMeta {
            path: "/a/b.jpg".into(),
            width: 1,
            height: 2,
            orientation: 1,
            date_taken_ms: None,
            duration_ms,
            codec,
        };
        let image = ImageMetaDto::from_core(meta(None, None)).expect("dto");
        let value = serde_json::to_value(image).expect("json");
        assert!(value.get("durationMs").is_none() && value.get("codec").is_none());
        let video = ImageMetaDto::from_core(meta(Some(42_000), Some("h264".into()))).expect("dto");
        let value = serde_json::to_value(video).expect("json");
        assert_eq!(value["durationMs"], 42_000);
        assert_eq!(value["codec"], "h264");
    }
}
