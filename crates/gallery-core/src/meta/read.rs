//! Reading a file's metadata: dimensions, EXIF orientation and date taken, video info.

use std::fs::File;
use std::io::BufReader;
use std::path::Path;

use exif::{In, Reader, Tag};
use time::{Date, Month, PrimitiveDateTime, Time};

use crate::error::{CoreError, CoreResult};
use crate::model::{ImageMeta, MediaKind};
use crate::video::read_video_info;

/// Read dimensions and the small subset of EXIF Kova needs for browsing.
///
/// Dimensions are returned in display orientation: orientations 5–8 rotate the
/// source by 90°, so width and height are swapped.
pub fn read_meta(path: &Path) -> CoreResult<ImageMeta> {
    if let Some(kind) = path
        .extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .filter(|kind| kind.is_video())
    {
        let info = read_video_info(path, kind)?;
        return Ok(ImageMeta {
            path: path.to_path_buf(),
            width: info.width,
            height: info.height,
            orientation: 1,
            date_taken_ms: info.created_ms,
            duration_ms: info.duration_ms,
            codec: info.codec,
        });
    }

    let dimensions =
        imagesize::size(path).map_err(|error| CoreError::MetadataFailed(error.to_string()))?;

    let mut orientation = 1u8;
    let mut date_taken_ms = None;

    if let Ok(file) = File::open(path) {
        let mut reader = BufReader::new(file);
        if let Ok(exif) = Reader::new().read_from_container(&mut reader) {
            if let Some(field) = exif.get_field(Tag::Orientation, In::PRIMARY) {
                orientation = field.value.get_uint(0).unwrap_or(1).clamp(1, 8) as u8;
            }

            for tag in [Tag::DateTimeOriginal, Tag::DateTimeDigitized, Tag::DateTime] {
                if let Some(field) = exif.get_field(tag, In::PRIMARY) {
                    let value = field.display_value().to_string();
                    if let Some(parsed) = parse_exif_datetime(&value) {
                        date_taken_ms = Some(parsed);
                        break;
                    }
                }
            }
        }
    }

    let (width, height) = if orientation >= 5 {
        (dimensions.height as u32, dimensions.width as u32)
    } else {
        (dimensions.width as u32, dimensions.height as u32)
    };

    Ok(ImageMeta {
        path: path.to_path_buf(),
        width,
        height,
        orientation,
        date_taken_ms,
        duration_ms: None,
        codec: None,
    })
}

/// Parse the EXIF `YYYY:MM:DD HH:MM:SS` form as UTC milliseconds.
fn parse_exif_datetime(value: &str) -> Option<i64> {
    let value =
        value.trim_matches(|character: char| character == '\0' || character.is_whitespace());
    if value.len() < 19 {
        return None;
    }

    let year = value.get(0..4)?.parse::<i32>().ok()?;
    let month = value.get(5..7)?.parse::<u8>().ok()?;
    let day = value.get(8..10)?.parse::<u8>().ok()?;
    let hour = value.get(11..13)?.parse::<u8>().ok()?;
    let minute = value.get(14..16)?.parse::<u8>().ok()?;
    let second = value.get(17..19)?.parse::<u8>().ok()?;

    let date = Date::from_calendar_date(year, Month::try_from(month).ok()?, day).ok()?;
    let time = Time::from_hms(hour, minute, second).ok()?;
    let timestamp = PrimitiveDateTime::new(date, time)
        .assume_utc()
        .unix_timestamp();

    Some(timestamp.saturating_mul(1000))
}
