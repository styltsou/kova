//! Color T1 evaluation: palettes and timings for every photo in a folder, as an HTML page for
//! review and a Markdown table on stdout. Reads the photos; never writes next to them.
//!
//! ```text
//! cargo run --release -p gallery-core --example palette_report -- <photos> <report.html> [mnemee.tsv]
//! ```
//!
//! `mnemee.tsv` holds mnemee's own palettes for the same files, one line per file:
//! `name<TAB>milliseconds<TAB>#hex:coverage:accent,...`.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::Instant;

use base64::Engine;
use gallery_core::MediaKind;
use gallery_core::color::{
    Oklab, PALETTE_BUCKET, PaletteColor, PaletteOptions, Snap, display_colors, extract_palette,
    extract_palette_with,
};
use gallery_core::thumbs::photo_thumbnail_image;
use image::DynamicImage;

const RUNS: usize = 5;

/// A palette color reduced to what the report draws.
struct Swatch {
    hex: String,
    coverage: f32,
    accent: bool,
}

impl From<&PaletteColor> for Swatch {
    fn from(color: &PaletteColor) -> Self {
        Self {
            hex: color.hex(),
            coverage: color.coverage,
            accent: color.accent,
        }
    }
}

struct Row {
    label: &'static str,
    millis: Option<f64>,
    swatches: Vec<Swatch>,
}

fn median_millis<T>(mut run: impl FnMut() -> T) -> (f64, T) {
    let mut times = Vec::with_capacity(RUNS);
    let mut last = None;
    for _ in 0..RUNS {
        let start = Instant::now();
        last = Some(run());
        times.push(start.elapsed().as_secs_f64() * 1_000.0);
    }
    times.sort_by(f64::total_cmp);
    (times[RUNS / 2], last.expect("at least one run"))
}

fn read_mnemee(path: Option<&Path>) -> HashMap<String, (f64, Vec<Swatch>)> {
    let Some(path) = path else {
        return HashMap::new();
    };
    let text = std::fs::read_to_string(path).expect("read mnemee palettes");
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            let name = fields.next()?.to_string();
            let millis = fields.next()?.parse().ok()?;
            let swatches = fields
                .next()?
                .split(',')
                .filter_map(|entry| {
                    let mut parts = entry.split(':');
                    Some(Swatch {
                        hex: parts.next()?.to_string(),
                        coverage: parts.next()?.parse().ok()?,
                        accent: parts.next()? == "1",
                    })
                })
                .collect();
            Some((name, (millis, swatches)))
        })
        .collect()
}

fn jpeg(image: &DynamicImage) -> Vec<u8> {
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 82)
        .encode_image(&DynamicImage::ImageRgb8(image.to_rgb8()))
        .expect("encode thumbnail");
    bytes
}

/// The largest OKLab distance from a broad color (coverage over 5 %) of `fresh` to the nearest
/// color of `cached`.
fn largest_shift(fresh: &[PaletteColor], cached: &[PaletteColor]) -> f32 {
    fresh
        .iter()
        .filter(|color| color.coverage > 0.05)
        .map(|color| {
            cached
                .iter()
                .map(|other| other.oklab.distance(color.oklab))
                .fold(f32::INFINITY, f32::min)
        })
        .fold(0.0, f32::max)
}

fn strip(html: &mut String, swatches: &[Swatch], by_coverage: bool) {
    html.push_str("<div class=strip>");
    for swatch in swatches {
        let grow = if by_coverage {
            swatch.coverage.max(0.02)
        } else {
            1.0
        };
        let _ = write!(
            html,
            "<div style=\"background:{hex};flex-grow:{grow}\" title=\"{hex} · {cov:.1}%{accent}\">{mark}</div>",
            hex = swatch.hex,
            cov = swatch.coverage * 100.0,
            accent = if swatch.accent { " · accent" } else { "" },
            mark = if swatch.accent { "•" } else { "" },
        );
    }
    html.push_str("</div><div class=hexes>");
    for swatch in swatches {
        let _ = write!(html, "<span>{}</span>", swatch.hex);
    }
    html.push_str("</div>");
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [photos, report, rest @ ..] = args.as_slice() else {
        eprintln!("usage: palette_report <photos> <report.html> [mnemee.tsv]");
        std::process::exit(2);
    };
    let mnemee = read_mnemee(rest.first().map(Path::new));

    let mut files: Vec<PathBuf> = std::fs::read_dir(photos)
        .expect("read photos folder")
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| {
            path.extension()
                .and_then(|extension| extension.to_str())
                .and_then(MediaKind::from_extension)
                .is_some_and(|kind| !kind.is_video())
        })
        .collect();
    files.sort();

    let variants: [(&str, PaletteOptions); 4] = [
        (
            "mnemee sample counts, cluster means",
            PaletteOptions::mnemee(),
        ),
        (
            "Kova sample counts, cluster means",
            PaletteOptions {
                snap: Snap::Mean,
                ..PaletteOptions::default()
            },
        ),
        (
            "Kova default: snapped to nearest pixel",
            PaletteOptions::default(),
        ),
        (
            "Kova, snapped to most vivid nearby pixel",
            PaletteOptions {
                snap: Snap::Vivid,
                ..PaletteOptions::default()
            },
        ),
    ];

    let mut html = String::from(
        "<!doctype html><meta charset=utf-8><title>Kova color T1</title><style>\
         body{font:13px system-ui;margin:24px;background:#f4f4f2;color:#222}\
         section{display:grid;grid-template-columns:320px 1fr;gap:20px;background:#fff;padding:16px;margin-bottom:16px;border-radius:8px}\
         img{width:320px;border-radius:4px}h2{font-size:14px;margin:0 0 8px}\
         .row{margin-bottom:10px}.label{color:#666;margin-bottom:3px}\
         .strip{display:flex;height:28px;border-radius:4px;overflow:hidden}\
         .strip div{min-width:10px;display:flex;align-items:center;justify-content:center;color:#fff;text-shadow:0 0 2px #000}\
         .hexes{display:flex;gap:8px;font:11px ui-monospace,monospace;color:#888;margin-top:2px;flex-wrap:wrap}\
         </style><h1>Color palettes, T1</h1><p>Strips are sized by coverage; • marks an accent. \
         The display row is what the info panel would show (top six by salience, equal widths).</p>",
    );
    let mut table = String::from(
        "| Photo | Size | Thumbnail pixels | mnemee counts | Kova default | Vivid | 8k samples | Colors | Δ 4k | Δ 8k | Cache shift | mnemee (TS) |\n\
         |---|---|---|---|---|---|---|---|---|---|---|---|\n",
    );

    for path in &files {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let (width, height) = image::image_dimensions(path).unwrap_or((0, 0));
        let (thumb_millis, thumbnail) =
            median_millis(|| photo_thumbnail_image(path, PALETTE_BUCKET).expect("thumbnail"));

        let mut rows = Vec::new();
        let mut millis = Vec::new();
        for (label, options) in &variants {
            let (time, palette) = median_millis(|| extract_palette_with(&thumbnail, options));
            millis.push(time);
            rows.push(Row {
                label,
                millis: Some(time),
                swatches: palette.iter().map(Swatch::from).collect(),
            });
        }
        // How far the cheaper sample counts move the palette from mnemee's counts (both unsnapped).
        let full = extract_palette_with(&thumbnail, &variants[0].1);
        let reduced = extract_palette_with(&thumbnail, &variants[1].1);
        let (millis_8k, doubled) = median_millis(|| {
            extract_palette_with(
                &thumbnail,
                &PaletteOptions {
                    coverage_samples: 8_000,
                    accent_samples: 10_667,
                    snap: Snap::Mean,
                    ..PaletteOptions::default()
                },
            )
        });
        let fresh = extract_palette(&thumbnail);
        let encoded = jpeg(&thumbnail);
        let cached = image::load(Cursor::new(&encoded), image::ImageFormat::Jpeg).expect("decode");
        let shift = largest_shift(&fresh, &extract_palette(&cached));
        let mnemee_entry = mnemee.get(&name);
        if let Some((time, swatches)) = mnemee_entry {
            rows.insert(
                0,
                Row {
                    label: "mnemee itself (TypeScript, from the original file)",
                    millis: Some(*time),
                    swatches: swatches
                        .iter()
                        .map(|s| Swatch {
                            hex: s.hex.clone(),
                            coverage: s.coverage,
                            accent: s.accent,
                        })
                        .collect(),
                },
            );
        }
        rows.push(Row {
            label: "Info panel (Kova default, top six)",
            millis: None,
            swatches: display_colors(&fresh).iter().map(Swatch::from).collect(),
        });

        let _ = writeln!(
            table,
            "| {name} | {width}×{height} | {thumb_millis:.1} ms | {:.1} ms | {:.1} ms | {:.1} ms | {millis_8k:.1} ms | {} | {:.3} | {:.3} | {shift:.3} | {} |",
            millis[0],
            millis[2],
            millis[3],
            fresh.len(),
            largest_shift(&full, &reduced),
            largest_shift(&full, &doubled),
            mnemee_entry.map_or("–".into(), |(time, _)| format!("{time:.0} ms")),
        );

        let _ = write!(
            html,
            "<section><div><img src=\"data:image/jpeg;base64,{}\"><h2>{name}</h2>{width}×{height} · thumbnail {thumb_millis:.1} ms · cache shift {shift:.3}</div><div>",
            base64::engine::general_purpose::STANDARD.encode(&encoded),
        );
        let last = rows.len() - 1;
        for (index, row) in rows.iter().enumerate() {
            let _ = write!(
                html,
                "<div class=row><div class=label>{}{}</div>",
                row.label,
                row.millis
                    .map_or(String::new(), |time| format!(" · {time:.1} ms")),
            );
            strip(&mut html, &row.swatches, index != last);
            html.push_str("</div>");
        }
        html.push_str("</div></section>");
    }

    std::fs::write(report, html).expect("write report");
    print!("{table}");
    // A reference point for OKLab distances in the table.
    let jnd = Oklab::from_srgb([128, 128, 128]).distance(Oklab::from_srgb([133, 128, 128]));
    println!("\nOKLab distance of a 5-step red change on mid gray: {jnd:.3}");
}
