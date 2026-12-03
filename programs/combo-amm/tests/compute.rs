//! Compute units per trade at 64, 128 and 256 states.
//! Run with `cargo test -p combo-amm --test compute -- --nocapture` for the table.

mod common;

use amm_math::OutcomeSet;
use combo_amm::instructions::Side;
use combo_amm::state::ClusterParams;
use common::*;

const PASS_BAR: u64 = 200_000;

fn independent_prior(legs: usize, rng: &mut Rng) -> Vec<f64> {
    let marg: Vec<f64> = (0..legs).map(|_| 0.2 + 0.6 * rng.unit()).collect();
    (0..1usize << legs)
        .map(|w| (0..legs).map(|i| if (w >> i) & 1 == 1 { marg[i] } else { 1.0 - marg[i] }).product::<f64>())
        .map(|p| p.max(0.002))
        .collect()
}

struct Measured {
    book: &'static str,
    states: usize,
    buy_shares: u64,
    buy_amount: u64,
    sell: u64,
    sell_clipped: u64,
}

/// `scatter` loads the book with many random combos first, so almost every
/// state owes a different amount and no exp result can be reused.
fn measure(legs: usize, scatter: bool) -> Measured {
    let mut env = Env::new();
    for i in 0..legs {
        env.register_leg(&format!("LEG{i}"), START + 48 * HOUR).unwrap();
    }
    let mut rng = Rng(0x9e3779b97f4a7c15 ^ legs as u64);
    let prior = to_base(&independent_prior(legs, &mut rng));
    let leg_idx: Vec<usize> = (0..legs).collect();
    let (c, res) = env.create_cluster_with(rand_id(), &leg_idx, OutcomeSet::full(1 << legs), &prior, ClusterParams::default(), 0);
    res.unwrap();
    let (lp, lp_ta) = env.user(5_000 * USDC);
    env.deposit(&c, &lp, &lp_ta, 5_000 * USDC).unwrap();
    env.open(&c).unwrap();

    let (t, ta) = env.user(100_000 * USDC);
    // A two-leg combo: leg 0 YES and leg 1 YES.
    let set = OutcomeSet::leg(legs, 0, true).and(&OutcomeSet::leg(legs, 1, true));
    // Load the book with some liability so no state sits at zero.
    for i in 0..legs.min(4) {
        env.buy(&c, &t, &ta, OutcomeSet::leg(legs, i, i % 2 == 0), 20 * USDC).unwrap();
    }
    if scatter {
        let n = 1usize << legs;
        for j in 0..24u64 {
            let mut s = OutcomeSet::EMPTY;
            for w in 0..n {
                if rng.below(2) == 1 {
                    s.insert(w);
                }
            }
            if s.is_empty() || s.count() as usize == n {
                continue;
            }
            env.buy(&c, &t, &ta, s, (2 + j % 7) * USDC + rng.below(USDC)).unwrap();
        }
    }
    let buy_shares = env.buy(&c, &t, &ta, set, 50 * USDC).unwrap().compute_units_consumed;
    let buy_amount = env
        .trade(&c, &t, &ta, set, Side::Buy, true, 25 * USDC, u64::MAX, None)
        .unwrap()
        .compute_units_consumed;
    let sell = env.sell(&c, &t, &ta, set, 30 * USDC).unwrap().compute_units_consumed;
    let sell_clipped = env.sell(&c, &t, &ta, set, 1_000 * USDC).unwrap().compute_units_consumed;
    env.check_invariants(&c);
    Measured { book: if scatter { "scattered" } else { "typical" }, states: 1 << legs, buy_shares, buy_amount, sell, sell_clipped }
}

#[test]
fn compute_per_trade() {
    let mut rows = vec![];
    for scatter in [false, true] {
        for k in [6usize, 7, 8] {
            rows.push(measure(k, scatter));
        }
    }
    println!();
    println!("| Book | States | Buy (shares) | Buy (amount) | Sell | Sell (whole position) |");
    println!("|---|---:|---:|---:|---:|---:|");
    for r in &rows {
        // These include the compute-budget instruction (150 CU) and the token CPIs.
        println!("| {} | {} | {} | {} | {} | {} |", r.book, r.states, r.buy_shares, r.buy_amount, r.sell, r.sell_clipped);
    }
    for r in rows.iter().filter(|r| r.states == 256) {
        let max = r.buy_shares.max(r.buy_amount).max(r.sell).max(r.sell_clipped);
        assert!(max < PASS_BAR, "256-state trade ({} book) used {max} CU, over the {PASS_BAR} gate", r.book);
    }
}
