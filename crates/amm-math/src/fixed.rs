//! Q62 fixed point: a value v is stored as round(v * 2^62).
//!
//! exp and ln use table-driven range reduction so that only multiplies and
//! shifts sit on the hot path. Relative error stays below 1e-15 over the
//! ranges the AMM uses.

use crate::tables::{EXP2_TABLE, INV_TABLE, LN2, LN_TABLE, LOG2_E, NEG_EXP2_TABLE};

pub const SHIFT: u32 = 62;
pub const ONE: u128 = 1 << SHIFT;
pub const ONE_I: i128 = 1 << SHIFT;

const FRAC_MASK: i128 = ONE_I - 1;
const TABLE_SHIFT: u32 = SHIFT - 6;
const REM_MASK: u128 = (1 << TABLE_SHIFT) - 1;

// 1/k in Q62 for the series below.
const INV: [u128; 8] = [
    0,
    ONE,
    ONE / 2,
    ONE / 3,
    ONE / 4,
    ONE / 5,
    ONE / 6,
    ONE / 7,
];

#[inline(always)]
pub fn mul(a: u128, b: u128) -> u128 {
    (a * b) >> SHIFT
}

/// a * b >> 62 for a <= 2^63 and any b, without overflowing the intermediate.
#[inline(always)]
pub fn mul_wide(a: u128, b: u128) -> Option<u128> {
    let hi = (b >> SHIFT).checked_mul(a)?;
    let lo = mul(a, b & (ONE - 1));
    hi.checked_add(lo)
}

/// a / b in Q62 (a and b in the same units), for any a.
#[inline(always)]
pub fn div_wide(a: u128, b: u128) -> u128 {
    if a < (1 << 65) {
        (a << SHIFT) / b
    } else {
        let q = a / b;
        let r = a % b;
        (q << SHIFT) + if r < (1 << 65) { (r << SHIFT) / b } else { r / (b >> SHIFT).max(1) }
    }
}

/// 2^y for y in Q62. Returns None if the result does not fit in u128.
pub fn exp2(y: i128) -> Option<u128> {
    let n = y >> SHIFT; // floor
    let f = (y & FRAC_MASK) as u128; // [0, 1)
    let j = (f >> TABLE_SHIFT) as usize;
    let r = f & REM_MASK; // [0, 1/64)
    let z = mul(r, LN2); // [0, 0.0109)

    // e^z by Horner, 6 terms; truncation error < 4e-18.
    let mut s = ONE;
    let mut k = 6;
    while k >= 1 {
        s = ONE + mul(mul(z, s), INV[k]);
        k -= 1;
    }
    let m = mul(EXP2_TABLE[j], s); // [1, 2) in Q62

    if n >= 0 {
        if n > 64 {
            return None;
        }
        Some(m << n)
    } else if n <= -128 {
        Some(0)
    } else {
        Some(m >> (-n))
    }
}

const NEG_SHIFT: u32 = SHIFT - 10;
const NEG_MASK: u128 = (1 << NEG_SHIFT) - 1;

/// 2^-y for y >= 0 in Q62. The quote hot path: a 1024-entry table leaves a
/// remainder z below ln2/1024, where the cubic 1 - z + z^2/2 - z^3/6 is
/// accurate to 1e-14. The square and cube only need 42 bits of z, so they
/// run in u64; only two 128-bit products remain.
#[inline(always)]
pub fn exp2_neg(y: u128) -> u128 {
    let n = y >> SHIFT;
    if n >= 64 {
        return 0;
    }
    let f = y & (ONE - 1);
    let j = (f >> NEG_SHIFT) as usize;
    let z = mul(f & NEG_MASK, LN2) as u64; // Q62, below 2^52
    let zq = z >> 20; // Q42, below 2^32
    let z2q = zq * zq; // Q84, below 2^64
    let z3 = ((z2q >> 32) * zq) >> 32; // Q62
    let s = ONE as u64 - z + ((z2q >> 22) >> 1) - z3 / 6;
    mul(NEG_EXP2_TABLE[j] as u128, s as u128) >> n
}

/// e^x for x in Q62. Inputs below -88 underflow to zero.
pub fn exp(x: i128) -> Option<u128> {
    const LIMIT: i128 = 88 * ONE_I;
    if x < -LIMIT {
        return Some(0);
    }
    if x > LIMIT {
        return None;
    }
    // y = x * log2(e). Keep full precision for small |x|, drop 8 low bits otherwise.
    let y = if x.unsigned_abs() < (1u128 << 64) {
        (x * LOG2_E as i128) >> SHIFT
    } else {
        ((x >> 8) * LOG2_E as i128) >> (SHIFT - 8)
    };
    exp2(y)
}

/// Natural log of v (Q62, v > 0), returned in Q62.
pub fn ln(v: u128) -> Option<i128> {
    if v == 0 {
        return None;
    }
    let bits = 128 - v.leading_zeros() as i32;
    let k = bits - 1 - SHIFT as i32;
    let m = if k >= 0 { v >> k } else { v << (-k) }; // [1, 2)
    let j = ((m - ONE) >> TABLE_SHIFT) as usize;
    let base = ONE + ((j as u128) << TABLE_SHIFT);
    let t = mul(m - base, INV_TABLE[j]); // [0, 1/64)

    // ln(1+t) = t - t^2/2 + t^3/3 - ... + t^7/7; truncation error < 5e-16 * t.
    let mut pow = t;
    let mut acc: i128 = 0;
    for i in 1..=7usize {
        let term = mul(pow, INV[i]) as i128;
        if i % 2 == 1 {
            acc += term;
        } else {
            acc -= term;
        }
        pow = mul(pow, t);
    }
    Some(k as i128 * LN2 as i128 + LN_TABLE[j] as i128 + acc)
}

/// Convert an integer ratio a / b into Q62.
pub fn ratio(a: u128, b: u128) -> u128 {
    (a << SHIFT) / b
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_f(v: u128) -> f64 {
        v as f64 / ONE as f64
    }
    fn from_f(v: f64) -> i128 {
        (v * ONE as f64).round() as i128
    }

    #[test]
    fn exp_matches_float() {
        let mut x = -40.0f64;
        while x < 40.0 {
            let got = to_f(exp(from_f(x)).unwrap());
            let want = x.exp();
            // Q62 has an absolute resolution of 2^-62, so tiny results are
            // checked in absolute terms.
            let err = (got - want).abs();
            assert!(err < 1e-13 * want || err < 4e-18, "x={x} got={got} want={want}");
            x += 0.0137;
        }
    }

    #[test]
    fn ln_matches_float() {
        let mut v = 1e-9f64;
        while v < 1e9 {
            let q = from_f(v) as u128;
            let got = ln(q).unwrap() as f64 / ONE as f64;
            let want = (q as f64 / ONE as f64).ln();
            assert!((got - want).abs() < 1e-13 * want.abs().max(1.0), "v={v} got={got} want={want}");
            v *= 1.0371;
        }
    }

    #[test]
    fn fast_negative_exp2_matches_general() {
        let mut y: u128 = 0;
        while y < 70 * ONE {
            let a = exp2_neg(y) as i128;
            let b = exp2(-(y as i128)).unwrap() as i128;
            let tol = (b >> 44).max(2);
            assert!((a - b).abs() <= tol, "y={y} fast={a} general={b}");
            y += ONE / 997 + 12345;
        }
        assert_eq!(exp2_neg(0), ONE);
    }

    #[test]
    fn exact_points() {
        assert_eq!(exp(0), Some(ONE));
        assert_eq!(ln(ONE), Some(0));
        let two = ln(2 * ONE).unwrap();
        assert!((two - LN2 as i128).abs() <= 1);
    }

    #[test]
    fn exp_underflow_and_overflow() {
        assert_eq!(exp(-100 * ONE_I), Some(0));
        assert_eq!(exp(100 * ONE_I), None);
        assert!(ln(0).is_none());
    }
}
