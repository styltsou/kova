//! Color T6 calibration: what color search finds in a set of folders, under the new matching
//! (share of the photo) beside today's, as an HTML page for the human to pick the numbers by eye.
//! Reads the photos; never writes next to them.
//!
//! ```text
//! cargo run --release -p gallery-core --example color_calibration -- <out-dir> <folder>...
//! ```
//!
//! Writes `<out-dir>/index.html` and the thumbnails it shows under `<out-dir>/t/`.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use gallery_core::MediaKind;
use gallery_core::color::ranking::{Matching, QueryColor};
use gallery_core::color::{Oklab, PaletteColor, compute_palette, hex};
use gallery_core::thumbs::photo_thumbnail_image;
use image::DynamicImage;

/// What the report asks about: hex codes a user might paste, and every name.
const HEX_CODES: [&str; 6] = [
    "#3a74d4", "#87ceeb", "#4aa356", "#c0392b", "#e9c43c", "#e8812c",
];
const NAMES: [&str; 9] = [
    "red", "orange", "yellow", "green", "blue", "purple", "pink", "black", "white",
];
/// Minimum shares the report marks, largest first.
const MINIMUMS: [f32; 5] = [0.30, 0.20, 0.10, 0.05, 0.02];
/// Photos covering less than this are not shown at all.
const SHOWN_FROM: f32 = 0.01;
const MAX_CARDS: usize = 90;

struct Photo {
    thumb: String,
    name: String,
    palette: Vec<PaletteColor>,
}

fn photos_under(folder: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if path.is_dir() {
            photos_under(&path, found);
        } else if path
            .extension()
            .and_then(|extension| extension.to_str())
            .and_then(MediaKind::from_extension)
            .is_some_and(|kind| !kind.is_video())
        {
            found.push(path);
        }
    }
}

fn jpeg(image: &DynamicImage) -> Vec<u8> {
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 80)
        .encode_image(&DynamicImage::ImageRgb8(image.to_rgb8()))
        .expect("encode thumbnail");
    bytes
}

/// Today's rule (until T6) for one hex code: the closest palette color within 0.12, scored by
/// closeness and prominence, kept above max(0.24, 0.4 × best).
fn today_scores(code: Oklab, photos: &[Photo]) -> Vec<Option<f32>> {
    let scores: Vec<Option<f32>> = photos
        .iter()
        .map(|photo| {
            photo
                .palette
                .iter()
                .map(|color| (color.oklab.distance(code), color))
                .filter(|(distance, _)| *distance <= 0.12)
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .map(|(distance, color)| {
                    (-0.5 * (distance / 0.075).powi(2)).exp()
                        * (0.7 + 0.15 * color.coverage.sqrt() + 0.15 * color.salience)
                })
        })
        .collect();
    let best = scores.iter().flatten().copied().fold(0.0, f32::max);
    let floor = 0.24_f32.max(0.4 * best);
    scores
        .into_iter()
        .map(|score| score.filter(|score| *score >= floor))
        .collect()
}

fn count(shares: &[f32], minimum: f32) -> usize {
    shares.iter().filter(|share| **share >= minimum).count()
}

fn section(html: &mut String, query: QueryColor, photos: &[Photo]) {
    let m = Matching::DEFAULT;
    let shares: Vec<f32> = photos
        .iter()
        .map(|photo| query.share(&photo.palette, &m))
        .collect();
    let today = query
        .named
        .is_none()
        .then(|| today_scores(query.oklab, photos));
    let suggested = m.min_share_for(&query);
    let label = query.label();
    let anchor = label.trim_start_matches('#');
    let _ = write!(
        html,
        "<section id=\"q-{anchor}\"><h2><span class=dot style=\"background:{swatch}\"></span>{title}</h2>",
        swatch = hex(query.rgb),
        title = if query.named.is_some() {
            format!("#{label}")
        } else {
            label.clone()
        },
    );

    html.push_str("<table><tr><th></th>");
    for minimum in MINIMUMS {
        let _ = write!(html, "<th>≥ {:.0}%</th>", minimum * 100.0);
    }
    html.push_str("</tr><tr><td>Shown</td>");
    for minimum in MINIMUMS {
        let _ = write!(html, "<td>{}</td>", count(&shares, minimum));
    }
    html.push_str("</tr>");
    // How the counts move if the area is set wider or narrower.
    let variants: Vec<(String, Matching)> = if query.named.is_some() {
        [15.0, 25.0, 35.0]
            .into_iter()
            .map(|margin| {
                (
                    format!("hue margin {margin:.0}°"),
                    Matching {
                        hue_margin: margin,
                        ..m
                    },
                )
            })
            .collect()
    } else {
        [0.06, 0.08, 0.10]
            .into_iter()
            .map(|edge| {
                (
                    format!("edge {edge:.2}"),
                    Matching {
                        hex_edge: edge,
                        ..m
                    },
                )
            })
            .collect()
    };
    for (name, variant) in &variants {
        let variant_shares: Vec<f32> = photos
            .iter()
            .map(|photo| query.share(&photo.palette, variant))
            .collect();
        let _ = write!(html, "<tr class=variant><td>{name}</td>");
        for minimum in MINIMUMS {
            let _ = write!(html, "<td>{}</td>", count(&variant_shares, minimum));
        }
        html.push_str("</tr>");
    }
    if let Some(today) = &today {
        let shown = today.iter().flatten().count();
        let thin = today
            .iter()
            .zip(&shares)
            .filter(|(score, share)| score.is_some() && **share < 0.05)
            .count();
        let _ = write!(
            html,
            "<tr class=today><td>Shown today</td><td colspan=5>{shown}, of which {thin} have the color in under 5% of the photo</td></tr>"
        );
    }
    let _ = write!(
        html,
        "<tr class=pick><td>Minimum</td><td colspan=5>{:.0}%: {} photos</td></tr></table>",
        suggested * 100.0,
        count(&shares, suggested)
    );

    let mut order: Vec<usize> = (0..photos.len())
        .filter(|&index| {
            shares[index] >= SHOWN_FROM
                || today.as_ref().is_some_and(|today| today[index].is_some())
        })
        .collect();
    order.sort_by(|&a, &b| shares[b].total_cmp(&shares[a]));
    order.truncate(MAX_CARDS);

    html.push_str("<div class=cards>");
    let mut marks = MINIMUMS.iter().peekable();
    for index in order {
        let share = shares[index];
        while let Some(&&minimum) = marks.peek() {
            if share >= minimum {
                break;
            }
            if (minimum - suggested).abs() < 1e-6 {
                let _ = write!(
                    html,
                    "<div class=\"line pick\">below {:.0}%: the minimum, nothing below is shown</div>",
                    minimum * 100.0
                );
            } else {
                let _ = write!(html, "<div class=line>below {:.0}%</div>", minimum * 100.0);
            }
            marks.next();
        }
        let photo = &photos[index];
        let today_mark = match &today {
            Some(today) if today[index].is_some() => "<span class=was>shown today</span>",
            Some(_) => "<span class=wasnt>not shown today</span>",
            None => "",
        };
        let _ = write!(
            html,
            "<figure class=\"{dim}\"><img src=\"t/{thumb}\" loading=lazy title=\"{name}\"><figcaption><b>{share:.1}%</b>{today_mark}</figcaption><div class=strip>",
            dim = if share < suggested { "low" } else { "" },
            thumb = photo.thumb,
            name = photo.name,
            share = share * 100.0,
        );
        for color in &photo.palette {
            let weight = query.membership(color.oklab, &m);
            let _ = write!(
                html,
                "<i style=\"background:{hex};flex-grow:{grow}\" class=\"{counted}\" title=\"{hex} · {cov:.1}% of the photo · counts {weight:.0}%\"></i>",
                hex = color.hex(),
                grow = color.coverage.max(0.015),
                counted = if weight > 0.0 { "in" } else { "" },
                cov = color.coverage * 100.0,
                weight = weight * 100.0,
            );
        }
        html.push_str("</div></figure>");
    }
    html.push_str("</div></section>");
}

const STYLE: &str = "
body{font:14px/1.45 system-ui,sans-serif;margin:0;background:#f6f6f4;color:#1d1d1b}
header{background:#fff;padding:10px 24px}
header p{margin:4px 0;max-width:70em;color:#444}
nav{display:flex;flex-wrap:wrap;gap:6px;position:sticky;top:0;z-index:2;background:#fffffff2;border-bottom:1px solid #ddd;padding:8px 24px;backdrop-filter:blur(6px)}
nav a{display:flex;align-items:center;gap:5px;padding:2px 9px 2px 4px;border-radius:99px;background:#ececea;color:inherit;text-decoration:none;font:12px ui-monospace,monospace}
main{padding:8px 24px 60px}
section{margin:28px 0}
h2{display:flex;align-items:center;gap:10px;font:600 18px ui-monospace,monospace;margin:0 0 8px}
.dot{width:16px;height:16px;border-radius:99px;box-shadow:inset 0 0 0 1px #0002;display:inline-block}
table{border-collapse:collapse;margin:0 0 12px;font-size:13px}
td,th{padding:3px 12px 3px 0;text-align:left;font-variant-numeric:tabular-nums}
tr.variant td{color:#666}
tr.today td{color:#8a4b00}
.cards{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start}
figure{margin:0;width:168px;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 2px #0002}
figure.low{opacity:.55}
figure img{width:168px;height:126px;object-fit:cover;display:block;background:#ddd}
figcaption{display:flex;justify-content:space-between;align-items:baseline;padding:4px 7px 2px;font-size:12px}
.was{color:#8a4b00}.wasnt{color:#999}
.strip{display:flex;height:12px;margin:3px 7px 7px;border-radius:3px;overflow:hidden}
.strip i{min-width:2px;opacity:.35}
.strip i.in{opacity:1;box-shadow:inset 0 -3px 0 #000a}
.line{width:100%;border-top:2px dashed #c339;color:#c33a;font-size:12px;padding-top:2px;margin:4px 0}
.line.pick{border-top:3px solid #1a7f37;color:#1a7f37;font-weight:600}
tr.pick td{color:#1a7f37;font-weight:600}
";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [out, folders @ ..] = args.as_slice() else {
        eprintln!("usage: color_calibration <out-dir> <folder>...");
        std::process::exit(2);
    };
    if folders.is_empty() {
        eprintln!("usage: color_calibration <out-dir> <folder>...");
        std::process::exit(2);
    }
    let out = PathBuf::from(out);
    std::fs::create_dir_all(out.join("t")).expect("create the report folder");

    let mut paths = Vec::new();
    for folder in folders {
        photos_under(Path::new(folder), &mut paths);
    }
    paths.sort();
    eprintln!("{} photos", paths.len());

    let workers = std::thread::available_parallelism().map_or(4, |n| n.get());
    let chunk = paths.len().div_ceil(workers).max(1);
    let read: Vec<Option<Photo>> = std::thread::scope(|scope| {
        let handles: Vec<_> = paths
            .chunks(chunk)
            .enumerate()
            .map(|(part, chunk)| {
                let out = &out;
                scope.spawn(move || {
                    chunk
                        .iter()
                        .enumerate()
                        .map(|(offset, path)| {
                            let palette = compute_palette(path).ok()?;
                            let thumb = photo_thumbnail_image(path, 256).ok()?;
                            let thumb = thumb.thumbnail(336, 252);
                            let file = format!("{part}-{offset}.jpg");
                            std::fs::write(out.join("t").join(&file), jpeg(&thumb)).ok()?;
                            Some(Photo {
                                thumb: file,
                                name: path
                                    .file_name()
                                    .map(|name| name.to_string_lossy().into_owned())
                                    .unwrap_or_default(),
                                palette,
                            })
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|handle| handle.join().expect("worker"))
            .collect()
    });
    let photos: Vec<Photo> = read.into_iter().flatten().collect();
    eprintln!("{} palettes", photos.len());

    let queries: Vec<QueryColor> = HEX_CODES
        .iter()
        .chain(NAMES.iter())
        .map(|text| QueryColor::parse(text).expect("a color"))
        .collect();

    let mut html = String::new();
    let _ = write!(
        html,
        "<!doctype html><meta charset=utf-8><title>Kova color search calibration</title><style>{STYLE}</style><header><b>Color search calibration (T6)</b> · {photos} photos from {folders} folder(s)<p>Each photo's number is <b>how much of it is the searched color</b> under the new matching. Dashed lines mark 30%, 20%, 10%, 5% and 2%; the <b style=color:#1a7f37>green line</b> is the minimum for that color: nothing below it is shown, and those photos are faded. The strip under each photo is its palette by area; colors that count for the search are solid and underlined, the rest faded. For hex codes, <span class=was>shown today</span> marks what today's rule shows. The tables show how many photos each minimum keeps, and how that moves if a hex code's area or a name's band is set narrower or wider.</p><p><b>Settled at the gate:</b> hex codes and hued names need 5% of the photo, black and white 20%, with or without words · a hex code holds shades within 0.04 fully and fades out by 0.10 · names keep a 25° hue margin · only basic colors are names: green and blue meet at 190° where teal was; brown, beige and gray are gone · orange is vivid, so tanned skin is not orange.</p></header><nav>",
        photos = photos.len(),
        folders = folders.len(),
    );
    for query in &queries {
        let label = query.label();
        let _ = write!(
            html,
            "<a href=\"#q-{anchor}\"><span class=dot style=\"background:{swatch}\"></span>{title}</a>",
            anchor = label.trim_start_matches('#'),
            swatch = hex(query.rgb),
            title = if query.named.is_some() {
                format!("#{label}")
            } else {
                label.clone()
            },
        );
    }
    html.push_str("</nav><main>");
    for query in &queries {
        section(&mut html, *query, &photos);
    }
    html.push_str("</main>");
    std::fs::write(out.join("index.html"), html).expect("write the report");
    // A Markdown table of the counts, for the results document.
    print!("| Searched | Today | Shown |");
    for minimum in MINIMUMS {
        print!(" ≥ {:.0}% |", minimum * 100.0);
    }
    println!();
    println!("|---|---|---|{}", "---|".repeat(MINIMUMS.len()));
    for query in &queries {
        let shares: Vec<f32> = photos
            .iter()
            .map(|photo| query.share(&photo.palette, &Matching::DEFAULT))
            .collect();
        let today = if query.named.is_none() {
            today_scores(query.oklab, &photos)
                .iter()
                .flatten()
                .count()
                .to_string()
        } else {
            "–".to_owned()
        };
        let label = query.label();
        let label = if query.named.is_some() {
            format!("#{label}")
        } else {
            label
        };
        let suggested = Matching::DEFAULT.min_share_for(query);
        print!(
            "| `{label}` | {today} | {} at {:.0}% |",
            count(&shares, suggested),
            suggested * 100.0
        );
        for minimum in MINIMUMS {
            print!(" {} |", count(&shares, minimum));
        }
        println!();
    }
}
