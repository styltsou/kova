//! HTTP `Range` header parsing for streamed media.

/// A satisfiable byte range, resolved against a file size: both ends are offsets inside the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end_inclusive: u64,
}

/// A `Range` header that names no byte of the file (answer `416`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unsatisfiable;

/// Parse an HTTP `Range` header value against a file of `total` bytes.
///
/// Accepts `bytes=a-b`, `bytes=a-` and `bytes=-n`. `b` past the end is clamped, `-n` larger than
/// the file means the whole file, and numbers too large for `u64` saturate. A range that starts at
/// or after the end, `bytes=-0`, or any range on an empty file is [`Unsatisfiable`]. A header that
/// is malformed (another unit, `a > b`, junk, several ranges) is treated as `bytes=0-`.
pub fn parse_range(header: &str, total: u64) -> Result<ByteRange, Unsatisfiable> {
    if total == 0 {
        return Err(Unsatisfiable);
    }
    let last = total - 1;
    let whole = ByteRange {
        start: 0,
        end_inclusive: last,
    };

    let Some((unit, spec)) = header.trim().split_once('=') else {
        return Ok(whole);
    };
    if !unit.trim().eq_ignore_ascii_case("bytes") || spec.contains(',') {
        return Ok(whole);
    }
    let Some((first, end)) = spec.split_once('-') else {
        return Ok(whole);
    };
    let (first, end) = (first.trim(), end.trim());

    match (first.is_empty(), end.is_empty()) {
        (true, true) => Ok(whole),
        (true, false) => match parse_digits(end) {
            None => Ok(whole),
            Some(0) => Err(Unsatisfiable),
            Some(count) => Ok(ByteRange {
                start: total.saturating_sub(count),
                end_inclusive: last,
            }),
        },
        (false, true) => match parse_digits(first) {
            None => Ok(whole),
            Some(start) if start >= total => Err(Unsatisfiable),
            Some(start) => Ok(ByteRange {
                start,
                end_inclusive: last,
            }),
        },
        (false, false) => match (parse_digits(first), parse_digits(end)) {
            (Some(start), Some(end)) if start <= end => {
                if start >= total {
                    Err(Unsatisfiable)
                } else {
                    Ok(ByteRange {
                        start,
                        end_inclusive: end.min(last),
                    })
                }
            }
            _ => Ok(whole),
        },
    }
}

/// Decimal digits only; a value too large for `u64` saturates instead of failing.
fn parse_digits(text: &str) -> Option<u64> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some(text.parse::<u64>().unwrap_or(u64::MAX))
}
