use amm_math::fixed::ONE;
use amm_math::lmsr::{quote, set_probability, shares_for_cost, trade_cost, PRICE_ONE};
use amm_math::OutcomeSet;
use proptest::prelude::*;

fn base_from(weights: &[u32]) -> Vec<u64> {
    let total: u128 = weights.iter().map(|&w| w as u128 + 1).sum();
    weights.iter().map(|&w| ((w as u128 + 1) * PRICE_ONE as u128 / total) as u64).collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// Buying x shares and selling them straight back never makes money.
    #[test]
    fn round_trip_never_profits(p in 1u64..999, x in 1_000_000i64..200_000_000, b in 10_000_000u64..10_000_000_000) {
        let p = ONE * p as u128 / 1000;
        let x = x.min((b / 4) as i64);
        let buy = trade_cost(p, x, b).unwrap();
        // Price after the buy: p' = p e^{x/b} / (1 - p + p e^{x/b}).
        let pf = p as f64 / ONE as f64;
        let e = (x as f64 / b as f64).exp();
        let p2 = (pf * e / (1.0 - pf + pf * e) * ONE as f64) as u128;
        let sell = trade_cost(p2.min(ONE - 1), -x, b).unwrap();
        prop_assert!(buy + sell >= 0, "buy {} sell {}", buy, sell);
    }

    /// Cost grows with size, and is never below the linear price.
    #[test]
    fn cost_is_monotone_and_convex(p in 1u64..999, x in 1i64..100_000_000, b in 10_000_000u64..1_000_000_000) {
        let p = ONE * p as u128 / 1000;
        let c1 = trade_cost(p, x, b).unwrap();
        let c2 = trade_cost(p, x * 2, b).unwrap();
        prop_assert!(c2 >= c1);
        let linear = (x as u128 * p / ONE) as i64;
        prop_assert!(c1 >= linear);
    }

    /// Spending c buys shares whose cost is at most c (plus rounding).
    #[test]
    fn amount_never_overfills(p in 1u64..999, c in 1_000_000i64..500_000_000, b in 10_000_000u64..10_000_000_000) {
        let p = ONE * p as u128 / 1000;
        if let Some(x) = shares_for_cost(p, c, b).unwrap() {
            let cost = trade_cost(p, x, b).unwrap();
            prop_assert!(cost <= c + 2, "c {} cost {}", c, cost);
        }
    }

    /// Prices are non-negative, invalid states get nothing, and they sum to one.
    #[test]
    fn quotes_are_a_distribution(
        weights in prop::collection::vec(0u32..1000, 16),
        liab in prop::collection::vec(0i64..5_000_000_000, 16),
        mask in 1u64..0xffff,
        b in 1_000_000u64..10_000_000_000,
    ) {
        let valid = OutcomeSet([mask, 0, 0, 0]);
        let mut base = base_from(&weights);
        for (w, v) in base.iter_mut().enumerate() {
            if !valid.contains(w) { *v = 0; }
        }
        let mut out = [0u64; 16];
        let sum = quote(&base, &liab, &valid, b, &mut out).unwrap();
        prop_assert!(sum <= PRICE_ONE && sum > PRICE_ONE - 64);
        for w in 0..16 {
            if !valid.contains(w) { prop_assert_eq!(out[w], 0); }
        }
        let set = OutcomeSet([mask & 0x5555, 0, 0, 0]);
        let direct = set_probability(&base, &liab, &valid, &set, b).unwrap() as f64 / ONE as f64;
        let summed: f64 = (0..16).filter(|&w| set.contains(w)).map(|w| out[w] as f64).sum::<f64>() / sum as f64;
        prop_assert!((direct - summed).abs() < 1e-9);
    }
}
