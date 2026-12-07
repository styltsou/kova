//! Exact (brute-force) search over vectors held in memory, sorted by path, so a folder scope is a
//! contiguous slice found by binary search.

use std::ops::Range;
use std::str::FromStr;

use anyhow::{Result, bail};
use rusqlite::{Connection, params};

use crate::{DIM, subtree_end};

#[derive(Clone, Copy, PartialEq)]
pub enum Encoding {
    /// 768 little-endian f32: 3,072 bytes.
    F32,
    /// One f32 scale, then 768 i8 (value = i8 × scale): 772 bytes.
    I8,
    /// 768 little-endian IEEE half floats: 1,536 bytes.
    F16,
}

/// f32 → IEEE 754 half, round to nearest even. Embedding values are small and finite.
pub fn f32_to_f16(x: f32) -> u16 {
    let bits = x.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32 - 127 + 15;
    let mant = bits & 0x7f_ffff;
    if exp >= 31 {
        return sign | 0x7c00;
    }
    if exp <= 0 {
        if exp < -10 {
            return sign;
        }
        let m = (mant | 0x80_0000) >> (1 - exp);
        let half = m >> 13;
        let rest = m & 0x1fff;
        let round = (rest > 0x1000 || (rest == 0x1000 && half & 1 == 1)) as u32;
        return sign | (half + round) as u16;
    }
    let half = ((exp as u32) << 10) | (mant >> 13);
    let rest = mant & 0x1fff;
    let round = (rest > 0x1000 || (rest == 0x1000 && half & 1 == 1)) as u32;
    sign | (half + round) as u16
}

pub fn f16_to_f32(h: u16) -> f32 {
    let sign = ((h & 0x8000) as u32) << 16;
    let exp = ((h >> 10) & 0x1f) as u32;
    let mant = (h & 0x3ff) as u32;
    let bits = if exp == 0 {
        if mant == 0 {
            sign
        } else {
            // Subnormal: normalize.
            let mut e = 127 - 15 + 1;
            let mut m = mant;
            while m & 0x400 == 0 {
                m <<= 1;
                e -= 1;
            }
            sign | ((e as u32) << 23) | ((m & 0x3ff) << 13)
        }
    } else if exp == 31 {
        sign | 0x7f80_0000 | (mant << 13)
    } else {
        sign | ((exp + 127 - 15) << 23) | (mant << 13)
    };
    f32::from_bits(bits)
}

impl FromStr for Encoding {
    type Err = anyhow::Error;
    fn from_str(s: &str) -> Result<Self> {
        match s {
            "f32" => Ok(Self::F32),
            "i8" => Ok(Self::I8),
            "f16" => Ok(Self::F16),
            _ => bail!("encoding is f32 or i8"),
        }
    }
}

impl Encoding {
    pub fn name(self) -> &'static str {
        match self {
            Self::F32 => "f32",
            Self::I8 => "i8",
            Self::F16 => "f16",
        }
    }

    pub fn encode(self, v: &[f32]) -> Vec<u8> {
        match self {
            Self::F32 => v.iter().flat_map(|x| x.to_le_bytes()).collect(),
            Self::F16 => v
                .iter()
                .flat_map(|&x| f32_to_f16(x).to_le_bytes())
                .collect(),
            Self::I8 => {
                let max = v
                    .iter()
                    .fold(0f32, |m, x| m.max(x.abs()))
                    .max(f32::MIN_POSITIVE);
                let scale = max / 127.0;
                let mut out = scale.to_le_bytes().to_vec();
                out.extend(
                    v.iter()
                        .map(|x| (x / scale).round().clamp(-127.0, 127.0) as i8 as u8),
                );
                out
            }
        }
    }

    pub fn decode(self, bytes: &[u8]) -> Vec<f32> {
        match self {
            Self::F32 => bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|b| f32::from_le_bytes(*b))
                .collect(),
            Self::F16 => bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| f16_to_f32(u16::from_le_bytes(*b)))
                .collect(),
            Self::I8 => {
                let scale = f32::from_le_bytes(bytes[..4].try_into().unwrap());
                bytes[4..].iter().map(|&b| b as i8 as f32 * scale).collect()
            }
        }
    }
}

/// Vectors of one profile, ordered by path.
pub struct Matrix {
    paths: Vec<Vec<u8>>,
    ids: Vec<i64>,
    encoding: Encoding,
    f32s: Vec<f32>,
    i8s: Vec<i8>,
    scales: Vec<f32>,
    f16s: Vec<u16>,
}

impl Matrix {
    pub fn load(conn: &Connection, profile: i64, encoding: Encoding) -> Result<Self> {
        let mut stmt = conn.prepare(
            "SELECT f.id, f.path, e.vector FROM file f
             JOIN embedding e ON e.content_id = f.content_id AND e.profile_id = ?1
             WHERE f.state = 2
             ORDER BY f.path",
        )?;
        let mut m = Self {
            paths: Vec::new(),
            ids: Vec::new(),
            encoding,
            f32s: Vec::new(),
            i8s: Vec::new(),
            scales: Vec::new(),
            f16s: Vec::new(),
        };
        let mut rows = stmt.query(params![profile])?;
        while let Some(row) = rows.next()? {
            m.ids.push(row.get(0)?);
            m.paths.push(row.get(1)?);
            let blob = row.get_ref(2)?.as_blob()?;
            match encoding {
                Encoding::F32 => m.f32s.extend(Encoding::F32.decode(blob)),
                Encoding::F16 => m.f16s.extend(
                    blob.as_chunks::<2>()
                        .0
                        .iter()
                        .map(|b| u16::from_le_bytes(*b)),
                ),
                Encoding::I8 => {
                    m.scales
                        .push(f32::from_le_bytes(blob[..4].try_into().unwrap()));
                    m.i8s.extend(blob[4..].iter().map(|&b| b as i8));
                }
            }
        }
        Ok(m)
    }

    pub fn len(&self) -> usize {
        self.ids.len()
    }

    pub fn row_id(&self, row: usize) -> i64 {
        self.ids[row]
    }

    /// Rows under the folder `prefix` (which ends with `/`).
    pub fn range(&self, prefix: &[u8]) -> Range<usize> {
        let end = subtree_end(prefix);
        let start = self.paths.partition_point(|p| p.as_slice() < prefix);
        let stop = self
            .paths
            .partition_point(|p| p.as_slice() < end.as_slice());
        start..stop
    }

    fn score(&self, query: &[f32], row: usize) -> f32 {
        match self.encoding {
            Encoding::F32 => dot(query, &self.f32s[row * DIM..(row + 1) * DIM]),
            Encoding::I8 => self.scales[row] * dot_i8(query, &self.i8s[row * DIM..(row + 1) * DIM]),
            Encoding::F16 => dot_f16(query, &self.f16s[row * DIM..(row + 1) * DIM]),
        }
    }
}

/// Eight independent accumulators so the compiler vectorizes the loop.
pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut acc = [0f32; 8];
    for (x, y) in a.as_chunks::<8>().0.iter().zip(b.as_chunks::<8>().0) {
        for l in 0..8 {
            acc[l] += x[l] * y[l];
        }
    }
    acc.iter().sum()
}

fn dot_i8(a: &[f32], b: &[i8]) -> f32 {
    let mut acc = [0f32; 8];
    for (x, y) in a.as_chunks::<8>().0.iter().zip(b.as_chunks::<8>().0) {
        for l in 0..8 {
            acc[l] += x[l] * y[l] as f32;
        }
    }
    acc.iter().sum()
}

fn dot_f16(a: &[f32], b: &[u16]) -> f32 {
    #[cfg(target_arch = "x86_64")]
    {
        if std::arch::is_x86_feature_detected!("f16c")
            && std::arch::is_x86_feature_detected!("avx")
            && std::arch::is_x86_feature_detected!("fma")
        {
            // SAFETY: the features the function needs were detected just above.
            return unsafe { dot_f16_f16c(a, b) };
        }
    }
    dot_f16_table(a, b)
}

/// x86: convert 8 halves per instruction (F16C) and multiply-add 8 lanes (FMA).
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx,fma,f16c")]
unsafe fn dot_f16_f16c(a: &[f32], b: &[u16]) -> f32 {
    use std::arch::x86_64::*;
    let mut acc0 = _mm256_setzero_ps();
    let mut acc1 = _mm256_setzero_ps();
    let chunks = a.len() / 16;
    for i in 0..chunks {
        let o = i * 16;
        // SAFETY: o + 16 <= a.len() == b.len(); unaligned loads.
        unsafe {
            let h0 = _mm_loadu_si128(b.as_ptr().add(o) as *const __m128i);
            let h1 = _mm_loadu_si128(b.as_ptr().add(o + 8) as *const __m128i);
            acc0 = _mm256_fmadd_ps(
                _mm256_loadu_ps(a.as_ptr().add(o)),
                _mm256_cvtph_ps(h0),
                acc0,
            );
            acc1 = _mm256_fmadd_ps(
                _mm256_loadu_ps(a.as_ptr().add(o + 8)),
                _mm256_cvtph_ps(h1),
                acc1,
            );
        }
    }
    let mut lanes = [0f32; 8];
    // SAFETY: storing 8 floats into an 8-float array.
    unsafe { _mm256_storeu_ps(lanes.as_mut_ptr(), _mm256_add_ps(acc0, acc1)) };
    let mut sum: f32 = lanes.iter().sum();
    for i in chunks * 16..a.len() {
        sum += a[i] * f16_to_f32(b[i]);
    }
    sum
}

/// Portable fallback: 64K-entry conversion table (256 KB), built once.
fn dot_f16_table(a: &[f32], b: &[u16]) -> f32 {
    static TABLE: std::sync::OnceLock<Vec<f32>> = std::sync::OnceLock::new();
    let table = TABLE.get_or_init(|| (0..=u16::MAX).map(f16_to_f32).collect());
    let mut acc = [0f32; 8];
    for (x, y) in a.as_chunks::<8>().0.iter().zip(b.as_chunks::<8>().0) {
        for l in 0..8 {
            acc[l] += x[l] * table[y[l] as usize];
        }
    }
    acc.iter().sum()
}

#[allow(dead_code)]
fn dot_f16_scalar(a: &[f32], b: &[u16]) -> f32 {
    let mut acc = [0f32; 8];
    for (x, y) in a.as_chunks::<8>().0.iter().zip(b.as_chunks::<8>().0) {
        for l in 0..8 {
            acc[l] += x[l] * f16_to_f32(y[l]);
        }
    }
    acc.iter().sum()
}

/// Top `k` rows of `range` by score, best first; ties broken by row (path order).
pub fn top_k(m: &Matrix, query: &[f32], range: Range<usize>, k: usize) -> Vec<(f32, usize)> {
    let mut scored: Vec<(f32, usize)> = range.map(|row| (m.score(query, row), row)).collect();
    let order = |a: &(f32, usize), b: &(f32, usize)| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1));
    if scored.len() > k {
        scored.select_nth_unstable_by(k, order);
        scored.truncate(k);
    }
    scored.sort_by(order);
    scored
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f16_round_trips_typical_embedding_values() {
        for &x in &[
            0.0f32, 1.0, -1.0, 0.5, 0.0361, -0.2187, 1e-5, -3e-7, 0.99951,
        ] {
            let back = f16_to_f32(f32_to_f16(x));
            assert!((back - x).abs() <= x.abs() * 1e-3 + 6e-8, "{x} -> {back}");
        }
        assert_eq!(f32_to_f16(1.0), 0x3c00);
        assert_eq!(f32_to_f16(-2.0), 0xc000);
    }

    #[test]
    fn f16_dot_paths_agree() {
        let a: Vec<f32> = (0..768)
            .map(|i| ((i * 37 % 101) as f32 - 50.0) / 400.0)
            .collect();
        let b: Vec<u16> = (0..768)
            .map(|i| f32_to_f16(((i * 53 % 97) as f32 - 48.0) / 300.0))
            .collect();
        let reference = dot_f16_scalar(&a, &b);
        assert!((dot_f16(&a, &b) - reference).abs() < 1e-4);
        assert!((dot_f16_table(&a, &b) - reference).abs() < 1e-4);
    }

    #[test]
    fn subtree_range_excludes_sibling_with_shared_prefix() {
        // "/a/b/" must not match "/a/b-old/x".
        let end = crate::subtree_end(b"/a/b/");
        for (path, inside) in [
            (&b"/a/b/x.jpg"[..], true),
            (b"/a/b/c/y.jpg", true),
            (b"/a/b-old/x.jpg", false),
            (b"/a/b0/x.jpg", false),
            (b"/a/bz/x.jpg", false),
        ] {
            assert_eq!(
                path >= &b"/a/b/"[..] && path < end.as_slice(),
                inside,
                "{}",
                String::from_utf8_lossy(path)
            );
        }
    }
}
