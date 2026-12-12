//! A photo's color palette, used both for display and as its color-search index.
//!
//! Ported from mnemee's palette worker (`services/image-palette`, extraction version 2), with two
//! changes for Kova: far fewer clustered samples (the palette barely changes and clustering gets
//! an order of magnitude cheaper), and swatch snapping (each color becomes a real pixel of the
//! photo instead of a cluster average). See `docs/proposals/color/color.md`, section 4.
//!
//! 1. Cluster an even sample of the whole image (up to six colors), and separately the saturated
//!    pixels only (up to four), so small vivid accents survive next to large backgrounds.
//! 2. Merge near-identical candidates, then snap each to a real pixel.
//! 3. Measure each color's coverage on an unbiased sample, and score its salience.
//!
//! Deterministic: the same pixels always give the same palette.

use image::DynamicImage;

use super::cluster::{nearest, x_means};
use super::oklab::{Oklab, hex};

/// Stored with every palette. Bump it whenever anything here changes what a palette contains,
/// so cached palettes are recomputed.
pub const PALETTE_VERSION: u32 = 1;
/// Palettes are computed from the 512 px thumbnail bucket's pixels, so every path that produces a
/// palette (thumbnail generation, the info panel, a search filling its scope) agrees.
pub const PALETTE_BUCKET: u32 = 512;
/// At most this many colors are kept per photo. Search uses all of them.
pub const MAX_COLORS: usize = 10;
/// The info panel shows this many, the most salient first.
pub const DISPLAY_COLORS: usize = 6;

const COVERAGE_CLUSTERS: usize = 6;
const ACCENT_CLUSTERS: usize = 4;
/// OKLab chroma a pixel needs to take part in accent discovery.
const ACCENT_CHROMA: f32 = 0.05;
/// Candidates closer than this (OKLab distance 0.04) are one color.
const MERGE_DISTANCE_SQUARED: f32 = 0.0016;
/// Colors covering less of the image are dropped unless they are accents.
const MINIMUM_COVERAGE: f32 = 0.002;
/// Chroma at which a color's chroma contributes fully to its salience.
const CHROMA_NORMALIZATION: f32 = 0.28;
const SALIENCE_COVERAGE_WEIGHT: f32 = 0.55;
const SALIENCE_CHROMA_WEIGHT: f32 = 0.3;
const SALIENCE_ACCENT_BONUS: f32 = 0.15;
/// [`Snap::Vivid`] looks this far (OKLab distance) from a cluster's mean for a more saturated pixel.
const VIVID_RADIUS_SQUARED: f32 = 0.03 * 0.03;
/// Pixels with less alpha than this are ignored.
const OPAQUE_ALPHA: u8 = 128;

/// How a cluster's color becomes the palette color.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Snap {
    /// The cluster's mean, as mnemee does. It may be a color found nowhere in the photo.
    Mean,
    /// The sampled pixel nearest to the mean.
    Nearest,
    /// The most saturated sampled pixel near the mean, else the nearest one.
    Vivid,
}

/// Sampling and snapping choices. The defaults are what Kova stores; the rest exists so the T1
/// evaluation can compare variants on the same photos.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PaletteOptions {
    /// Evenly spread pixels clustered for the broad colors.
    pub coverage_samples: usize,
    /// Pixels considered for accents, before keeping only the saturated ones.
    pub accent_candidates: usize,
    /// Saturated pixels clustered for the accents.
    pub accent_samples: usize,
    /// Evenly spread pixels on which coverage is measured.
    pub measurement_samples: usize,
    pub snap: Snap,
}

impl Default for PaletteOptions {
    fn default() -> Self {
        Self {
            coverage_samples: 4_000,
            accent_candidates: 65_536,
            accent_samples: 5_333,
            measurement_samples: 24_000,
            snap: Snap::Nearest,
        }
    }
}

impl PaletteOptions {
    /// mnemee's sample counts and plain cluster means, for comparison.
    pub fn mnemee() -> Self {
        Self {
            coverage_samples: 18_000,
            accent_candidates: usize::MAX,
            accent_samples: 24_000,
            measurement_samples: 24_000,
            snap: Snap::Mean,
        }
    }
}

/// One color of a palette.
#[derive(Debug, Clone, PartialEq)]
pub struct PaletteColor {
    /// The color as displayed. With snapping, a pixel value found in the photo.
    pub rgb: [u8; 3],
    /// The same color in OKLab, for search.
    pub oklab: Oklab,
    /// Share of the photo's visible pixels nearest to this color, 0 to 1. Used for search ranking.
    pub coverage: f32,
    /// 0 to 1: how much the color stands out (coverage, saturation, and whether it is an accent).
    /// Orders the palette.
    pub salience: f32,
    /// Found among the saturated pixels: a small vivid detail rather than a broad area.
    pub accent: bool,
}

impl PaletteColor {
    pub fn hex(&self) -> String {
        hex(self.rgb)
    }
}

/// The colors the info panel shows: the most salient [`DISPLAY_COLORS`].
pub fn display_colors(palette: &[PaletteColor]) -> &[PaletteColor] {
    &palette[..palette.len().min(DISPLAY_COLORS)]
}

#[derive(Debug, Clone, Copy)]
struct Sample {
    rgb: [u8; 3],
    oklab: Oklab,
}

impl Sample {
    fn new(rgb: [u8; 3]) -> Self {
        Self {
            rgb,
            oklab: Oklab::from_srgb(rgb),
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Candidate {
    oklab: Oklab,
    rgb: [u8; 3],
    accent: bool,
}

/// `limit` items spread evenly over `items` (all of them when there are fewer).
fn evenly<T: Copy>(items: &[T], limit: usize) -> Vec<T> {
    if items.len() <= limit {
        return items.to_vec();
    }
    let step = items.len() as f64 / limit as f64;
    (0..limit)
        .map(|index| items[(index as f64 * step) as usize])
        .collect()
}

fn opaque_pixels(image: &DynamicImage) -> Vec<[u8; 3]> {
    if image.color().has_alpha() {
        image
            .to_rgba8()
            .pixels()
            .filter(|pixel| pixel.0[3] >= OPAQUE_ALPHA)
            .map(|pixel| [pixel.0[0], pixel.0[1], pixel.0[2]])
            .collect()
    } else {
        image.to_rgb8().pixels().map(|pixel| pixel.0).collect()
    }
}

fn merge(candidates: impl IntoIterator<Item = Candidate>) -> Vec<Candidate> {
    let mut merged: Vec<Candidate> = Vec::new();
    for candidate in candidates {
        match merged
            .iter_mut()
            .find(|kept| kept.oklab.distance_squared(candidate.oklab) < MERGE_DISTANCE_SQUARED)
        {
            Some(kept) => kept.accent |= candidate.accent,
            None => merged.push(candidate),
        }
    }
    merged
}

fn snap(candidate: Candidate, pool: &[Sample], mode: Snap) -> Candidate {
    let nearest_sample = || {
        pool.iter().copied().min_by(|x, y| {
            x.oklab
                .distance_squared(candidate.oklab)
                .total_cmp(&y.oklab.distance_squared(candidate.oklab))
        })
    };
    let chosen = match mode {
        Snap::Mean => None,
        Snap::Nearest => nearest_sample(),
        Snap::Vivid => pool
            .iter()
            .copied()
            .filter(|sample| sample.oklab.distance_squared(candidate.oklab) <= VIVID_RADIUS_SQUARED)
            .max_by(|x, y| x.oklab.chroma().total_cmp(&y.oklab.chroma()))
            .or_else(nearest_sample),
    };
    match chosen {
        Some(sample) => Candidate {
            oklab: sample.oklab,
            rgb: sample.rgb,
            accent: candidate.accent,
        },
        None => candidate,
    }
}

/// The palette of an upright image, ideally the [`PALETTE_BUCKET`] thumbnail's pixels. Most
/// salient first, at most [`MAX_COLORS`]; empty for an image with no visible pixels.
pub fn extract_palette(image: &DynamicImage) -> Vec<PaletteColor> {
    extract_palette_with(image, &PaletteOptions::default())
}

/// [`extract_palette`] with explicit sampling and snapping, for evaluation.
pub fn extract_palette_with(image: &DynamicImage, options: &PaletteOptions) -> Vec<PaletteColor> {
    let pixels = opaque_pixels(image);
    if pixels.is_empty() {
        return Vec::new();
    }
    let coverage: Vec<Oklab> = evenly(&pixels, options.coverage_samples)
        .into_iter()
        .map(Oklab::from_srgb)
        .collect();
    let accents: Vec<Sample> = evenly(&pixels, options.accent_candidates)
        .into_iter()
        .map(Sample::new)
        .filter(|sample| sample.oklab.chroma() >= ACCENT_CHROMA)
        .collect();
    let accents = evenly(&accents, options.accent_samples);
    let measurement: Vec<Sample> = evenly(&pixels, options.measurement_samples)
        .into_iter()
        .map(Sample::new)
        .collect();

    let broad = x_means(&coverage, COVERAGE_CLUSTERS).centroids;
    let accent_labs: Vec<Oklab> = accents.iter().map(|sample| sample.oklab).collect();
    let vivid = if accent_labs.is_empty() {
        Vec::new()
    } else {
        x_means(&accent_labs, ACCENT_CLUSTERS).centroids
    };
    let as_candidate = |accent: bool| {
        move |oklab: Oklab| Candidate {
            oklab,
            rgb: oklab.to_srgb(),
            accent,
        }
    };
    let mut candidates = merge(
        broad
            .into_iter()
            .map(as_candidate(false))
            .chain(vivid.into_iter().map(as_candidate(true))),
    );
    candidates.truncate(COVERAGE_CLUSTERS + ACCENT_CLUSTERS);

    if options.snap != Snap::Mean {
        let pool: Vec<Sample> = measurement.iter().chain(&accents).copied().collect();
        // Two colors may snap close together; merge again so neither is a near-duplicate.
        candidates = merge(
            candidates
                .into_iter()
                .map(|candidate| snap(candidate, &pool, options.snap)),
        );
    }

    let centers: Vec<Oklab> = candidates.iter().map(|candidate| candidate.oklab).collect();
    let mut counts = vec![0usize; candidates.len()];
    for sample in &measurement {
        counts[nearest(sample.oklab, &centers)] += 1;
    }

    let mut palette: Vec<PaletteColor> = candidates
        .iter()
        .zip(counts)
        .map(|(candidate, count)| {
            let coverage = count as f32 / measurement.len() as f32;
            let chroma = candidate.oklab.chroma();
            let accent = candidate.accent && chroma >= ACCENT_CHROMA;
            let salience = (SALIENCE_COVERAGE_WEIGHT * coverage.sqrt()
                + SALIENCE_CHROMA_WEIGHT * (chroma / CHROMA_NORMALIZATION).min(1.0)
                + if accent { SALIENCE_ACCENT_BONUS } else { 0.0 })
            .min(1.0);
            PaletteColor {
                rgb: candidate.rgb,
                oklab: candidate.oklab,
                coverage,
                salience,
                accent,
            }
        })
        .filter(|color| color.coverage >= MINIMUM_COVERAGE || color.accent)
        .collect();
    palette.sort_by(|x, y| {
        y.salience
            .total_cmp(&x.salience)
            .then(y.coverage.total_cmp(&x.coverage))
    });
    palette.truncate(MAX_COLORS);
    palette
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(rgb: [u8; 3]) -> Sample {
        Sample::new(rgb)
    }

    #[test]
    fn snapping_picks_a_real_pixel_by_mode() {
        let mean = Oklab::from_srgb([120, 120, 160]);
        let candidate = Candidate {
            oklab: mean,
            rgb: mean.to_srgb(),
            accent: false,
        };
        // Slightly toward gray, slightly more saturated, and much more saturated than the mean.
        let shifted = |scale: f32| {
            sample(
                Oklab {
                    a: mean.a * scale,
                    b: mean.b * scale,
                    ..mean
                }
                .to_srgb(),
            )
        };
        let close_dull = shifted(0.9);
        let close_vivid = shifted(1.4);
        let far_vivid = shifted(3.0);
        let pool = [far_vivid, close_vivid, close_dull];
        assert!(close_vivid.oklab.distance(mean) < 0.03);
        assert!(far_vivid.oklab.distance(mean) > 0.03);

        assert_eq!(snap(candidate, &pool, Snap::Mean).rgb, candidate.rgb);
        assert_eq!(snap(candidate, &pool, Snap::Nearest).rgb, close_dull.rgb);
        assert_eq!(snap(candidate, &pool, Snap::Vivid).rgb, close_vivid.rgb);
        // Nothing within reach: Vivid falls back to the nearest pixel.
        assert_eq!(
            snap(candidate, &[far_vivid], Snap::Vivid).rgb,
            far_vivid.rgb
        );
    }
}
