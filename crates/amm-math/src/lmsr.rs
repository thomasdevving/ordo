//! Anchored LMSR over up to 256 states.
//!
//! p_w = base_w * e^(L_w / b) / sum_j base_j * e^(L_j / b)
//! cost(x) = b * ln(1 - P(S) + P(S) * e^(x / b))
//!
//! Prices are u64 fixed point summing to 2^63. Share and USDC amounts are in
//! base units (1 share = 1_000_000 units = 1 USDC at settlement).

use crate::fixed::{self, ONE, ONE_I, SHIFT};
use crate::set::OutcomeSet;
use crate::tables::LOG2_E;

pub const PRICE_ONE: u64 = 1 << 63;
pub const MAX_STATES: usize = 256;

/// States more than this many b below the most-owed state get weight zero.
const CUTOFF_B: u128 = 44;
const K_SHIFT: u32 = 56;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    ZeroLiquidity,
    EmptyBook,
    Unreachable,
}

/// Fill `out` with the current price of every state. Invalid states get 0.
/// Returns the sum of the written prices (at most 2^63).
pub fn quote(
    base: &[u64],
    liability: &[i64],
    valid: &OutcomeSet,
    b: u64,
    out: &mut [u64],
) -> Result<u64, MathError> {
    let n = base.len();
    if b == 0 {
        return Err(MathError::ZeroLiquidity);
    }
    let mut l_max = i64::MIN;
    for (w, &l) in liability.iter().enumerate().take(n) {
        if valid.contains(w) && base[w] > 0 && l > l_max {
            l_max = l;
        }
    }
    if l_max == i64::MIN {
        return Err(MathError::EmptyBook);
    }

    // y = (l_max - L) / b * log2(e), computed as d * k >> K_SHIFT.
    let k = (LOG2_E << K_SHIFT) / b as u128;
    let cutoff = CUTOFF_B * b as u128;
    let mut cache = ExpCache::new();
    let mut total: u128 = 0;
    for w in 0..n {
        let weight = if valid.contains(w) && base[w] > 0 {
            let d = (l_max as i128 - liability[w] as i128) as u128;
            if d > cutoff {
                0
            } else {
                let e = cache.get(d as u64, k);
                // base < 2^64 and e <= 2^62, so the weight fits in u64.
                ((base[w] as u128 * e) >> SHIFT) as u64
            }
        } else {
            0
        };
        out[w] = weight;
        total += weight as u128;
    }
    if total == 0 {
        return Err(MathError::EmptyBook);
    }
    // weight * inv <= total * 2^127 / total, so this never overflows.
    let inv = (1u128 << 127) / total;
    let mut sum: u64 = 0;
    for slot in out.iter_mut().take(n) {
        let p = ((*slot as u128 * inv) >> 64) as u64;
        *slot = p;
        sum += p;
    }
    Ok(sum)
}

/// Liabilities take few distinct values in practice (each trade adds the same
/// amount to every state in its set), so exp results are memoised in a small
/// direct-mapped table keyed by the distance from the most-owed state.
struct ExpCache {
    keys: [u64; 16],
    vals: [u128; 16],
}

impl ExpCache {
    fn new() -> Self {
        Self { keys: [u64::MAX; 16], vals: [0; 16] }
    }

    #[inline(always)]
    fn get(&mut self, d: u64, k: u128) -> u128 {
        let slot = ((d ^ (d >> 21) ^ (d >> 42)) & 15) as usize;
        if self.keys[slot] == d {
            return self.vals[slot];
        }
        let e = fixed::exp2_neg((d as u128 * k) >> K_SHIFT);
        self.keys[slot] = d;
        self.vals[slot] = e;
        e
    }
}

/// P(S) as Q62 straight from base and liabilities, without materialising the
/// full price vector. This is the onchain hot path: one exp per valid state.
pub fn set_probability(
    base: &[u64],
    liability: &[i64],
    valid: &OutcomeSet,
    set: &OutcomeSet,
    b: u64,
) -> Result<u128, MathError> {
    let mut l_max = i64::MIN;
    for (w, (&bw, &l)) in base.iter().zip(liability).enumerate() {
        if bw > 0 && valid.contains(w) && l > l_max {
            l_max = l;
        }
    }
    if l_max == i64::MIN {
        return Err(MathError::EmptyBook);
    }
    set_probability_with_max(base, liability, valid, set, b, l_max)
}

/// As `set_probability`, with the largest valid liability already known.
pub fn set_probability_with_max(
    base: &[u64],
    liability: &[i64],
    valid: &OutcomeSet,
    set: &OutcomeSet,
    b: u64,
    l_max: i64,
) -> Result<u128, MathError> {
    if b == 0 {
        return Err(MathError::ZeroLiquidity);
    }
    let k = (LOG2_E << K_SHIFT) / b as u128;
    let cutoff = CUTOFF_B as u64 * b;
    let mut cache = ExpCache::new();
    let mut total: u128 = 0;
    let mut inside: u128 = 0;
    for (w, (&bw, &l)) in base.iter().zip(liability).enumerate() {
        if bw == 0 || !valid.contains(w) {
            continue;
        }
        let d = l_max.wrapping_sub(l) as u64;
        if d > cutoff {
            continue;
        }
        let e = cache.get(d, k);
        let weight = (bw as u128 * e) >> SHIFT;
        total += weight;
        if set.contains(w) {
            inside += weight;
        }
    }
    if total == 0 {
        return Err(MathError::EmptyBook);
    }
    Ok((inside << SHIFT) / total)
}

/// P(S) as Q62, normalised by the actual price sum.
pub fn set_price(prices: &[u64], price_sum: u64, set: &OutcomeSet) -> u128 {
    let mut s: u128 = 0;
    for (w, &p) in prices.iter().enumerate() {
        if set.contains(w) {
            s += p as u128;
        }
    }
    (s << SHIFT) / price_sum as u128
}

/// LMSR cost of x shares (x < 0 sells) at set price `p` (Q62) and depth b.
/// Rounded toward +infinity plus one unit, so buys never pay less and sells
/// never receive more than the exact cost.
pub fn trade_cost(p: u128, x: i64, b: u64) -> Result<i64, MathError> {
    if x == 0 {
        return Ok(0);
    }
    let arg = ((x as i128) << SHIFT) / b as i128;
    let e = fixed::exp(arg).ok_or(MathError::Overflow)?;
    let inner = (ONE - p).checked_add(fixed::mul_wide(p, e).ok_or(MathError::Overflow)?).ok_or(MathError::Overflow)?;
    let l = fixed::ln(inner).ok_or(MathError::Overflow)?;
    let raw = b as i128 * l;
    let c = (raw + ONE_I - 1) >> SHIFT; // ceil
    i64::try_from(c + 1).map_err(|_| MathError::Overflow)
}

/// Shares obtained for a pre-fee LMSR cost c (c > 0 buys, c < 0 sells and
/// receives |c|). Rounded toward the vault (floor). Returns None when a sell
/// asks for more than the position could ever return.
pub fn shares_for_cost(p: u128, c: i64, b: u64) -> Result<Option<i64>, MathError> {
    if c == 0 || p == 0 {
        return Ok(Some(0));
    }
    let arg = ((c as i128) << SHIFT) / b as i128;
    let e = fixed::exp(arg).ok_or(MathError::Overflow)? as i128;
    let num = e - ONE_I + p as i128;
    if num <= 0 {
        return Ok(None);
    }
    let ratio = fixed::div_wide(num as u128, p);
    let l = fixed::ln(ratio).ok_or(MathError::Overflow)?;
    let x = (b as i128 * l) >> SHIFT; // floor
    Ok(Some(i64::try_from(x).map_err(|_| MathError::Overflow)?))
}

/// Liquidity at time t: b0 * max(beta_min, sqrt((close - t) / (close - open))).
/// Non-increasing in t, which the LP loss bound relies on.
pub fn liquidity_at(b0: u64, open: i64, close: i64, now: i64, beta_min_bps: u16) -> u64 {
    let floor = (b0 as u128 * beta_min_bps as u128 / 10_000) as u64;
    if now <= open || close <= open {
        return b0;
    }
    if now >= close {
        return floor;
    }
    let rem = (close - now) as u128;
    let span = (close - open) as u128;
    let scaled = isqrt(b0 as u128 * b0 as u128 / span * rem) as u64;
    scaled.max(floor).min(b0)
}

/// Opening depth: b0 = depth_mult * deposit / ln(1 / p_min).
pub fn opening_liquidity(deposit: u64, depth_mult: u16, p_min_ppm: u32) -> Result<u64, MathError> {
    let inv = fixed::ratio(1_000_000, p_min_ppm as u128);
    let ln_inv = fixed::ln(inv).ok_or(MathError::Overflow)?;
    if ln_inv <= 0 {
        return Err(MathError::Unreachable);
    }
    let b0 = ((deposit as u128 * depth_mult as u128) << SHIFT) / ln_inv as u128;
    u64::try_from(b0).map_err(|_| MathError::Overflow)
}

pub fn isqrt(v: u128) -> u128 {
    if v < 2 {
        return v;
    }
    let mut x = 1u128 << ((128 - v.leading_zeros()).div_ceil(2));
    loop {
        let y = (x + v / x) >> 1;
        if y >= x {
            return x;
        }
        x = y;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn price_f(p: u64, sum: u64) -> f64 {
        p as f64 / sum as f64
    }

    fn two_leg_prior() -> Vec<u64> {
        // state bit0 = A (Arsenal win), bit1 = B (over 2.5)
        // 0 = neither, 1 = A only, 2 = B only, 3 = both
        let pct = [0.30, 0.20, 0.15, 0.35];
        pct.iter().map(|p| (p * PRICE_ONE as f64) as u64).collect()
    }

    #[test]
    fn worked_example_from_spec() {
        let base = two_leg_prior();
        let valid = OutcomeSet::full(4);
        let b = 50_000_000u64; // b = 50 shares
        let both = OutcomeSet::from_states(&[3]);
        let mut prices = [0u64; 4];
        let sum = quote(&base, &[0; 4], &valid, b, &mut prices).unwrap();
        let p = set_price(&prices, sum, &both);
        let cost = trade_cost(p, 20_000_000, b).unwrap();
        assert!((cost - 7_940_000).abs() < 10_000, "cost {cost}");

        let liability = [0, 0, 0, 20_000_000];
        let sum = quote(&base, &liability, &valid, b, &mut prices).unwrap();
        let want = [0.256, 0.171, 0.128, 0.445];
        for w in 0..4 {
            assert!((price_f(prices[w], sum) - want[w]).abs() < 0.001, "state {w}");
        }
        let a = price_f(prices[1] + prices[3], sum);
        let bm = price_f(prices[2] + prices[3], sum);
        assert!((a - 0.616).abs() < 0.001 && (bm - 0.573).abs() < 0.001);
    }

    #[test]
    fn price_update_matches_requote() {
        let base = two_leg_prior();
        let valid = OutcomeSet::full(4);
        let b = 80_000_000u64;
        let set = OutcomeSet::from_states(&[1, 3]);
        let mut prices = [0u64; 4];
        let sum = quote(&base, &[0; 4], &valid, b, &mut prices).unwrap();
        let p = set_price(&prices, sum, &set) as f64 / ONE as f64;
        let x = 13.0f64;
        let d = 1.0 - p + p * (x / 80.0).exp();
        let mut after = [0u64; 4];
        let sum2 = quote(&base, &[0, 13_000_000, 0, 13_000_000], &valid, b, &mut after).unwrap();
        for w in 0..4 {
            let before = price_f(prices[w], sum);
            let expect = if set.contains(w) { before * (x / 80.0).exp() / d } else { before / d };
            assert!((price_f(after[w], sum2) - expect).abs() < 1e-12);
        }
    }

    #[test]
    fn direct_set_probability_matches_quote() {
        let base = two_leg_prior();
        let valid = OutcomeSet::full(4);
        let liability = [5_000_000, -2_000_000, 0, 31_000_000];
        let set = OutcomeSet::from_states(&[0, 3]);
        let mut prices = [0u64; 4];
        let sum = quote(&base, &liability, &valid, 60_000_000, &mut prices).unwrap();
        let a = set_price(&prices, sum, &set) as i128;
        let b = set_probability(&base, &liability, &valid, &set, 60_000_000).unwrap() as i128;
        assert!((a - b).abs() < 1 << 12);
    }

    #[test]
    fn amount_inverts_cost() {
        let p = ONE * 3 / 10;
        let b = 1_000_000_000u64;
        for c in [1_000_000i64, 50_000_000, 200_000_000, -1_000_000, -80_000_000] {
            let x = shares_for_cost(p, c, b).unwrap().unwrap();
            let back = trade_cost(p, x, b).unwrap();
            assert!((back - c).abs() <= 3, "c={c} x={x} back={back}");
        }
    }

    #[test]
    fn impossible_sell_amount() {
        // Selling for more than 1 - P ... can never be filled.
        let p = ONE / 10;
        let b = 1_000_000u64;
        assert_eq!(shares_for_cost(p, -10_000_000, b).unwrap(), None);
    }

    #[test]
    fn invalid_states_price_zero() {
        let base = vec![PRICE_ONE / 2, 0, PRICE_ONE / 2, 0];
        let valid = OutcomeSet::from_states(&[0, 2]);
        let mut prices = [0u64; 4];
        quote(&base, &[0, 1_000_000_000, 0, 0], &valid, 1_000_000, &mut prices).unwrap();
        assert_eq!(prices[1], 0);
        assert_eq!(prices[3], 0);
    }

    #[test]
    fn liquidity_schedule() {
        let b0 = 1_000_000_000;
        assert_eq!(liquidity_at(b0, 0, 100, 0, 3500), b0);
        let quarter = liquidity_at(b0, 0, 100, 75, 3500);
        assert!((quarter as i64 - 500_000_000).abs() <= 1);
        assert_eq!(liquidity_at(b0, 0, 100, 99, 3500), 350_000_000);
        let mut last = b0;
        for t in 0..=100 {
            let b = liquidity_at(b0, 0, 100, t, 3500);
            assert!(b <= last);
            last = b;
        }
    }

    #[test]
    fn opening_liquidity_formula() {
        let b0 = opening_liquidity(5_000_000_000, 6, 1000).unwrap();
        let want = 6.0 * 5_000_000_000.0 / 1000f64.ln();
        assert!((b0 as f64 - want).abs() < 2.0);
    }
}
