//! Image metadata, progress counters and the viewer's info panel.

use gallery_core::MediaKind;
use gallery_core::color::{ColorCoverage, ColorHit, ColorResults, PaletteColor, hex};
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

/// A photo that has the searched colors: what a grid tile needs, and how well it matches.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorHitDto {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: &'static str,
    /// 0 to 1.
    pub relevance: f32,
}

fn color_hit_dto(hit: ColorHit) -> Option<ColorHitDto> {
    let path = hit.path.to_str()?.to_owned();
    let name = hit.path.file_name()?.to_str()?.to_owned();
    let kind = MediaKind::from_extension(hit.path.extension()?.to_str()?)?;
    Some(ColorHitDto {
        path,
        name,
        size: hit.size,
        modified_at_ms: hit.modified_at_ms,
        kind: super::common::kind_str(kind),
        relevance: hit.relevance,
    })
}

/// How much of the searched folder could be searched.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorCoverageDto {
    /// Photos in the folder and its subfolders.
    pub photos: usize,
    /// Photos whose colors are known.
    pub ready: usize,
    /// Photos whose colors are still being read; searching again later finds more.
    pub waiting: usize,
    /// The folder was too large to list whole.
    pub truncated: bool,
}

impl From<ColorCoverage> for ColorCoverageDto {
    fn from(coverage: ColorCoverage) -> Self {
        Self {
            photos: coverage.photos,
            ready: coverage.ready,
            waiting: coverage.waiting,
            truncated: coverage.truncated,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorResultsDto {
    pub request: u64,
    /// The colors searched, `#rrggbb`, after near-duplicates were merged.
    pub colors: Vec<String>,
    pub hits: Vec<ColorHitDto>,
    pub coverage: ColorCoverageDto,
}

impl From<ColorResults> for ColorResultsDto {
    fn from(results: ColorResults) -> Self {
        Self {
            request: results.request,
            colors: results.colors.into_iter().map(hex).collect(),
            hits: results.hits.into_iter().filter_map(color_hit_dto).collect(),
            coverage: results.coverage.into(),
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

    #[test]
    fn color_results_are_sent_with_hex_colors_and_tile_fields() {
        let results = ColorResults {
            request: 7,
            colors: vec![[200, 30, 30], [0, 0, 255]],
            hits: vec![
                ColorHit {
                    path: "/photos/a/red.jpg".into(),
                    size: 10,
                    modified_at_ms: 20,
                    relevance: 0.75,
                },
                // Not a media file: a hit the grid could not show is left out.
                ColorHit {
                    path: "/photos/a/notes.txt".into(),
                    size: 1,
                    modified_at_ms: 1,
                    relevance: 0.5,
                },
            ],
            coverage: ColorCoverage {
                photos: 9,
                ready: 6,
                waiting: 3,
                truncated: false,
            },
        };
        let value = serde_json::to_value(ColorResultsDto::from(results)).expect("json");
        assert_eq!(value["request"], 7);
        assert_eq!(value["colors"], serde_json::json!(["#c81e1e", "#0000ff"]));
        assert_eq!(value["hits"].as_array().map(Vec::len), Some(1));
        assert_eq!(value["hits"][0]["name"], "red.jpg");
        assert_eq!(value["hits"][0]["kind"], "jpeg");
        assert_eq!(value["hits"][0]["modifiedAtMs"], 20);
        assert_eq!(value["hits"][0]["relevance"], 0.75);
        assert_eq!(
            value["coverage"],
            serde_json::json!({"photos": 9, "ready": 6, "waiting": 3, "truncated": false})
        );
    }
}
