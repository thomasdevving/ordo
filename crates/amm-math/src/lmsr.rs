//! Anchored LMSR over up to 256 states.
//!
//! p_w = base_w * e^(lean_w) / sum_j base_j * e^(lean_j)
//! cost(x) = b * ln(1 - P(S) + P(S) * e^(x / b))
//!
//! `lean` is the pool's tilt away from what it owes, in natural-log units:
//! every trade of x shares on S at depth b(t) adds x / b(t) to each state in
//! S. With a fixed base and fixed b this is exactly LMSR (lean = L / b). When
//! b shrinks toward kickoff, prices stay where they are and only the depth of
//! later trades changes, which is the stretch-by-stretch model the loss bound
//! in the appendix assumes. Recomputing from L / b(t) instead would move prices
//! on its own as b decays and hand a riskless profit to anyone holding what
//! the pool owes.
//!
//! Prices are u64 fixed point summing to 2^63. Share and USDC amounts are in
//! base units (1 share = 1_000_000 units = 1 USDC at settlement).

use crate::fixed::{self, ONE, ONE_I, SHIFT};
use crate::set::OutcomeSet;
use crate::tables::LOG2_E;

pub const PRICE_ONE: u64 = 1 << 63;
pub const MAX_STATES: usize = 256;

/// Lean is stored as i64 in Q40: resolution 9e-13, range +-8 million.
pub const LEAN_SHIFT: u32 = 40;
pub const LEAN_ONE: i64 = 1 << LEAN_SHIFT;

/// States whose lean is more than this far below the top get weight zero.
const CUTOFF: u64 = 44 << LEAN_SHIFT;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    ZeroLiquidity,
    EmptyBook,
    Unreachable,
}

/// Lean added to every state in S by a trade of x shares at depth b,
/// rounded away from zero so the traded set always moves at least as far as
/// the exact LMSR update.
pub fn lean_delta(x: i64, b: u64) -> Result<i64, MathError> {
    if b == 0 {
        return Err(MathError::ZeroLiquidity);
    }
    let num = (x as i128) << LEAN_SHIFT;
    let b = b as i128;
    let q = if num >= 0 { (num + b - 1) / b } else { (num - b + 1) / b };
    i64::try_from(q).map_err(|_| MathError::Overflow)
}

fn lean_max(base: &[u64], lean: &[i64], valid: &OutcomeSet) -> Result<i64, MathError> {
    let mut m = i64::MIN;
    for (w, (&bw, &l)) in base.iter().zip(lean).enumerate() {
        if bw > 0 && valid.contains(w) && l > m {
            m = l;
        }
    }
    if m == i64::MIN {
        return Err(MathError::EmptyBook);
    }
    Ok(m)
}

/// Fill `out` with the current price of every state. Invalid states get 0.
/// Returns the sum of the written prices (at most 2^63).
pub fn quote(base: &[u64], lean: &[i64], valid: &OutcomeSet, out: &mut [u64]) -> Result<u64, MathError> {
    let n = base.len();
    let top = lean_max(base, lean, valid)?;
    let mut cache = ExpCache::new();
    let mut total: u128 = 0;
    for w in 0..n {
        let weight = if valid.contains(w) && base[w] > 0 {
            let d = top.wrapping_sub(lean[w]) as u64;
            if d > CUTOFF {
                0
            } else {
                // base < 2^64 and e <= 2^62, so the weight fits in u64.
                ((base[w] as u128 * cache.get(d)) >> SHIFT) as u64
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

/// Leans take few distinct values in practice (each trade adds the same
/// amount to every state in its set), so exp results are memoised in a small
/// direct-mapped table keyed by the distance from the top.
struct ExpCache {
    keys: [u64; 16],
    vals: [u128; 16],
}

impl ExpCache {
    fn new() -> Self {
        Self { keys: [u64::MAX; 16], vals: [0; 16] }
    }

    /// e^(-d) for d in Q40, as Q62.
    #[inline(always)]
    fn get(&mut self, d: u64) -> u128 {
        let slot = ((d ^ (d >> 21) ^ (d >> 42)) & 15) as usize;
        if self.keys[slot] == d {
            return self.vals[slot];
        }
        // log2 units in Q62: d * log2(e) >> 40.
        let e = fixed::exp2_neg((d as u128 * LOG2_E) >> LEAN_SHIFT);
        self.keys[slot] = d;
        self.vals[slot] = e;
        e
    }
}

/// P(S) as Q62 straight from base and lean, without materialising the full
/// price vector. This is the onchain hot path: at most one exp per state.
pub fn set_probability(base: &[u64], lean: &[i64], valid: &OutcomeSet, set: &OutcomeSet) -> Result<u128, MathError> {
    let top = lean_max(base, lean, valid)?;
    set_probability_with_max(base, lean, valid, set, top)
}

/// As `set_probability`, with the largest valid lean already known.
pub fn set_probability_with_max(
    base: &[u64],
    lean: &[i64],
    valid: &OutcomeSet,
    set: &OutcomeSet,
    top: i64,
) -> Result<u128, MathError> {
    let mut cache = ExpCache::new();
    let mut total: u128 = 0;
    let mut inside: u128 = 0;
    for (w, (&bw, &l)) in base.iter().zip(lean).enumerate() {
        if bw == 0 || !valid.contains(w) {
            continue;
        }
        let d = top.wrapping_sub(l) as u64;
        if d > CUTOFF {
            continue;
        }
        let weight = (bw as u128 * cache.get(d)) >> SHIFT;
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
        let sum = quote(&base, &[0; 4], &valid, &mut prices).unwrap();
        let p = set_price(&prices, sum, &both);
        let cost = trade_cost(p, 20_000_000, b).unwrap();
        assert!((cost - 7_940_000).abs() < 10_000, "cost {cost}");

        let lean = [0, 0, 0, lean_delta(20_000_000, b).unwrap()];
        let sum = quote(&base, &lean, &valid, &mut prices).unwrap();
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
        let sum = quote(&base, &[0; 4], &valid, &mut prices).unwrap();
        let p = set_price(&prices, sum, &set) as f64 / ONE as f64;
        let x = 13.0f64;
        let d = 1.0 - p + p * (x / 80.0).exp();
        let mut after = [0u64; 4];
        let dl = lean_delta(13_000_000, b).unwrap();
        let sum2 = quote(&base, &[0, dl, 0, dl], &valid, &mut after).unwrap();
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
        let lean = [LEAN_ONE / 12, -LEAN_ONE / 30, 0, LEAN_ONE / 2];
        let set = OutcomeSet::from_states(&[0, 3]);
        let mut prices = [0u64; 4];
        let sum = quote(&base, &lean, &valid, &mut prices).unwrap();
        let a = set_price(&prices, sum, &set) as i128;
        let b = set_probability(&base, &lean, &valid, &set).unwrap() as i128;
        assert!((a - b).abs() < 1 << 12);
    }

    #[test]
    fn lean_rounds_away_from_zero() {
        assert_eq!(lean_delta(1, 3).unwrap(), (LEAN_ONE + 2) / 3);
        assert_eq!(lean_delta(-1, 3).unwrap(), -((LEAN_ONE + 2) / 3));
        assert_eq!(lean_delta(50, 50).unwrap(), LEAN_ONE);
    }

    #[test]
    fn decay_does_not_move_prices() {
        // Same lean, any depth: prices only depend on base and lean.
        let base = two_leg_prior();
        let valid = OutcomeSet::full(4);
        let lean = [0, 0, 0, lean_delta(20_000_000, 50_000_000).unwrap()];
        let mut a = [0u64; 4];
        let sa = quote(&base, &lean, &valid, &mut a).unwrap();
        let mut b = [0u64; 4];
        let sb = quote(&base, &lean, &valid, &mut b).unwrap();
        assert_eq!((a, sa), (b, sb));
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
        quote(&base, &[0, 30 * LEAN_ONE, 0, 0], &valid, &mut prices).unwrap();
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
