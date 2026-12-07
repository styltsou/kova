//! Vector storage: IEEE 754 half floats, little endian (T2: same rankings as f32 on real
//! vectors at half the size).

/// f32 → half, round to nearest even. Overflow saturates to infinity, which validation rejects.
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
        return sign | round_half(m) as u16;
    }
    sign | round_half(((exp as u32) << 23) | mant) as u16
}

/// Drop 13 mantissa bits, rounding to nearest even (a carry may correctly bump the exponent).
fn round_half(value: u32) -> u32 {
    let half = value >> 13;
    let rest = value & 0x1fff;
    half + (rest > 0x1000 || (rest == 0x1000 && half & 1 == 1)) as u32
}

pub fn f16_to_f32(h: u16) -> f32 {
    let sign = ((h & 0x8000) as u32) << 16;
    let exp = ((h >> 10) & 0x1f) as u32;
    let mant = (h & 0x3ff) as u32;
    let bits = if exp == 0 {
        if mant == 0 {
            sign
        } else {
            let mut e: u32 = 127 - 15 + 1;
            let mut m = mant;
            while m & 0x400 == 0 {
                m <<= 1;
                e -= 1;
            }
            sign | (e << 23) | ((m & 0x3ff) << 13)
        }
    } else if exp == 31 {
        sign | 0x7f80_0000 | (mant << 13)
    } else {
        sign | ((exp + 127 - 15) << 23) | (mant << 13)
    };
    f32::from_bits(bits)
}

pub fn encode(vector: &[f32]) -> Vec<u8> {
    vector
        .iter()
        .flat_map(|&x| f32_to_f16(x).to_le_bytes())
        .collect()
}

pub fn decode(bytes: &[u8]) -> Vec<f32> {
    bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| f16_to_f32(u16::from_le_bytes(*b)))
        .collect()
}

/// The stored halves, without converting them (search keeps vectors as 16-bit in memory).
pub fn halves(bytes: &[u8]) -> impl Iterator<Item = u16> + '_ {
    bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| u16::from_le_bytes(*b))
}

/// Dot product of a full-precision query with a stored 16-bit vector of the same length.
///
/// Converting each half in software made search six times slower in T2, so x86-64 uses F16C
/// (eight conversions per instruction) when the CPU has it, and everything else a 256 KB table.
pub fn dot_f16(query: &[f32], stored: &[u16]) -> f32 {
    debug_assert_eq!(query.len(), stored.len());
    #[cfg(target_arch = "x86_64")]
    {
        if std::arch::is_x86_feature_detected!("f16c")
            && std::arch::is_x86_feature_detected!("avx")
            && std::arch::is_x86_feature_detected!("fma")
        {
            // SAFETY: the features the function needs were detected just above.
            return unsafe { dot_f16_f16c(query, stored) };
        }
    }
    dot_f16_table(query, stored)
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx,fma,f16c")]
unsafe fn dot_f16_f16c(a: &[f32], b: &[u16]) -> f32 {
    use std::arch::x86_64::{
        __m128i, _mm_loadu_si128, _mm256_add_ps, _mm256_cvtph_ps, _mm256_fmadd_ps, _mm256_loadu_ps,
        _mm256_setzero_ps, _mm256_storeu_ps,
    };
    let len = a.len().min(b.len());
    let mut acc0 = _mm256_setzero_ps();
    let mut acc1 = _mm256_setzero_ps();
    let chunks = len / 16;
    for i in 0..chunks {
        let o = i * 16;
        // SAFETY: o + 16 <= len, which both slices have; the loads are unaligned.
        unsafe {
            let h0 = _mm_loadu_si128(b.as_ptr().add(o).cast::<__m128i>());
            let h1 = _mm_loadu_si128(b.as_ptr().add(o + 8).cast::<__m128i>());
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
    // SAFETY: stores 8 floats into an 8-float array.
    unsafe { _mm256_storeu_ps(lanes.as_mut_ptr(), _mm256_add_ps(acc0, acc1)) };
    let mut sum: f32 = lanes.iter().sum();
    for i in chunks * 16..len {
        sum += a[i] * f16_to_f32(b[i]);
    }
    sum
}

fn dot_f16_table(a: &[f32], b: &[u16]) -> f32 {
    static TABLE: std::sync::OnceLock<Vec<f32>> = std::sync::OnceLock::new();
    let table = TABLE.get_or_init(|| (0..=u16::MAX).map(f16_to_f32).collect());
    let (a8, a_rest) = a.as_chunks::<8>();
    let (b8, b_rest) = b.as_chunks::<8>();
    let mut acc = [0f32; 8];
    for (x, y) in a8.iter().zip(b8) {
        for lane in 0..8 {
            acc[lane] += x[lane] * table[usize::from(y[lane])];
        }
    }
    let rest: f32 = a_rest
        .iter()
        .zip(b_rest)
        .map(|(x, y)| x * table[usize::from(*y)])
        .sum();
    acc.iter().sum::<f32>() + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_dot_product_path_agrees_with_plain_arithmetic() {
        for len in [768, 770, 5] {
            let a: Vec<f32> = (0..len)
                .map(|i| ((i * 37 % 101) as f32 - 50.0) / 400.0)
                .collect();
            let b: Vec<u16> = (0..len)
                .map(|i| f32_to_f16(((i * 53 % 97) as f32 - 48.0) / 300.0))
                .collect();
            let plain: f32 = a.iter().zip(&b).map(|(x, y)| x * f16_to_f32(*y)).sum();
            assert!((dot_f16(&a, &b) - plain).abs() < 1e-4, "{len}");
            assert!((dot_f16_table(&a, &b) - plain).abs() < 1e-4, "{len}");
        }
    }

    #[test]
    fn typical_embedding_values_round_trip_closely() {
        for &x in &[
            0.0f32, 1.0, -1.0, 0.5, 0.0361, -0.2187, 1e-5, -3e-7, 0.99951,
        ] {
            let back = f16_to_f32(f32_to_f16(x));
            assert!((back - x).abs() <= x.abs() * 1e-3 + 6e-8, "{x} -> {back}");
        }
        assert_eq!(f32_to_f16(1.0), 0x3c00);
        assert_eq!(f32_to_f16(-2.0), 0xc000);
        assert_eq!(f32_to_f16(65520.0), 0x7c00);
    }

    #[test]
    fn rounding_carries_into_the_exponent() {
        // Just below 2.0: rounds up to exactly 2.0.
        assert_eq!(f16_to_f32(f32_to_f16(1.99995)), 2.0);
    }

    #[test]
    fn encode_decode_keeps_length_and_order() {
        let v = [0.25f32, -0.5, 0.125];
        let bytes = encode(&v);
        assert_eq!(bytes.len(), 6);
        assert_eq!(decode(&bytes), v);
    }
}
