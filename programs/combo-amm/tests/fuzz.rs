//! Solvency fuzz: random buys, sells, cash-outs, b decay and keeper updates.
//! After every instruction the vault must hold exactly `cash` and cover the
//! worst valid state. With a fixed base, the LP's loss must also respect the
//! v0.1 bound b0 * ln(1 / p0(w*)) from the appendix.
//!
//! FUZZ_SEEDS and FUZZ_STEPS override the defaults.

mod common;

use amm_math::OutcomeSet;
use anchor_lang::prelude::Pubkey;
use combo_amm::instructions::Side;
use combo_amm::state::status;
use common::*;
use solana_keypair::Keypair;
use solana_signer::Signer;

fn env_num(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

struct Trader {
    kp: Keypair,
    ta: Pubkey,
    sets: Vec<OutcomeSet>,
}

fn random_set(rng: &mut Rng, valid: &OutcomeSet, n: usize) -> OutcomeSet {
    loop {
        let mut s = OutcomeSet::EMPTY;
        let p = 0.15 + 0.6 * rng.unit();
        for w in 0..n {
            if valid.contains(w) && rng.unit() < p {
                s.insert(w);
            }
        }
        if !s.is_empty() && !valid.and_not(&s).is_empty() {
            return s;
        }
    }
}

fn run(seed: u64, steps: u64, keeper_moves: bool) {
    let mut rng = Rng(seed.wrapping_mul(0x2545F4914F6CDD1D) | 1);
    let mut env = Env::new();
    let legs = 3;
    let kickoff = START + 72 * HOUR;
    for i in 0..legs {
        env.register_leg(&format!("L{i}"), kickoff).unwrap();
    }
    // Legs 0 and 1 are home win and away win: both YES is impossible.
    let n = 1usize << legs;
    let mut valid = OutcomeSet::EMPTY;
    for w in 0..n {
        if w & 0b11 != 0b11 {
            valid.insert(w);
        }
    }
    let probs: Vec<f64> = (0..n).map(|w| if valid.contains(w) { 0.02 + rng.unit() } else { 0.0 }).collect();
    let c = env.create_cluster(&[0, 1, 2], valid, &probs);
    let p0 = env.cluster(&c.key).base;
    let p0_total: f64 = p0[..n].iter().map(|&v| v as f64).sum();

    let deposit = (500 + rng.below(4_500)) * USDC;
    let (lp, lp_ta) = env.user(deposit);
    env.deposit(&c, &lp, &lp_ta, deposit).unwrap();
    env.open(&c).unwrap();
    let b0 = env.cluster(&c.key).b0;

    let mut traders: Vec<Trader> = (0..4)
        .map(|_| {
            let (kp, ta) = env.user(50_000 * USDC);
            Trader { kp, ta, sets: vec![] }
        })
        .collect();

    let span = kickoff - START;
    let mut t = START;
    let mut ok = 0;
    for _ in 0..steps {
        // Time only moves forward, so b only shrinks.
        if rng.below(4) == 0 {
            t = (t + (rng.below(span as u64 / 20) as i64)).min(kickoff - 1);
            env.warp(t);
        }
        let i = rng.below(traders.len() as u64) as usize;
        let op = rng.below(10);
        let res = if keeper_moves && op == 9 {
            let cl = env.cluster(&c.key);
            let mut vals: Vec<u64> = cl.base[..n].to_vec();
            for v in vals.iter_mut() {
                if *v > 0 {
                    let f = 0.9 + 0.2 * rng.unit();
                    *v = ((*v as f64) * f) as u64;
                }
            }
            let keeper = c.keeper.insecure_clone();
            env.update_base(&c.key, &keeper, 0, vals)
        } else if op < 6 || traders[i].sets.is_empty() {
            let set = random_set(&mut rng, &valid, n);
            let by_amount = rng.below(2) == 0;
            let qty = (1 + rng.below(400)) * USDC / (1 + rng.below(4));
            let tr = &traders[i];
            let (kp, ta) = (tr.kp.insecure_clone(), tr.ta);
            let r = env.trade(&c, &kp, &ta, set, Side::Buy, by_amount, qty, u64::MAX, None);
            if r.is_ok() && !traders[i].sets.contains(&set) {
                traders[i].sets.push(set);
            }
            r
        } else {
            let k = rng.below(traders[i].sets.len() as u64) as usize;
            let set = traders[i].sets[k];
            let held = env.position(&c, &traders[i].kp.pubkey(), set).shares;
            let qty = if rng.below(3) == 0 { held } else { 1 + rng.below(held.max(1)) };
            let by_amount = rng.below(4) == 0;
            let tr = &traders[i];
            let (kp, ta) = (tr.kp.insecure_clone(), tr.ta);
            env.trade(&c, &kp, &ta, set, Side::Sell, by_amount, qty.max(1), 0, None)
        };
        if res.is_ok() {
            ok += 1;
        } else {
            // Refusals are fine (limits, minimum size); failures must be clean errors.
            let name = error_name(&res);
            assert!(
                [
                    "TradeTooSmall",
                    "ExposureLimit",
                    "NothingToSell",
                    "BaseMoveTooLarge",
                    "InvalidPrior",
                    "Insolvent",
                    "SlippageExceeded"
                ]
                .iter()
                .any(|e| name.contains(e)),
                "seed {seed}: unexpected failure {name}"
            );
        }
        env.check_invariants(&c);
    }
    assert!(ok > steps / 3, "seed {seed}: too few fills ({ok})");

    // Settle on a random valid state and pay everyone.
    env.warp(kickoff);
    env.close(&c).unwrap();
    let valid_states: Vec<usize> = (0..n).filter(|&w| valid.contains(w)).collect();
    let realized = valid_states[rng.below(valid_states.len() as u64) as usize];
    for leg in 0..legs {
        env.set_ledger(leg, if (realized >> leg) & 1 == 1 { b'Y' } else { b'N' }, 1);
    }
    env.resolve(&c).unwrap();
    let cl = env.cluster(&c.key);
    assert_eq!(cl.status, status::SETTLED);
    assert_eq!(cl.realized_state as usize, realized);

    for tr in &traders {
        for set in &tr.sets {
            let kp = tr.kp.insecure_clone();
            env.claim(&c, &kp, &tr.ta, *set).unwrap();
        }
    }
    assert_eq!(env.cluster(&c.key).reserved, 0, "every winning share was paid");
    let before = env.balance(&lp_ta);
    env.withdraw_lp(&c, &lp, &lp_ta).unwrap();
    let back = env.balance(&lp_ta) - before;
    assert_eq!(env.balance(&c.vault), 0);

    let loss = deposit as f64 - back as f64;
    if !keeper_moves {
        let p0w = p0[realized] as f64 / p0_total;
        let bound = b0 as f64 * (1.0 / p0w).ln();
        assert!(loss <= bound + 1.0, "seed {seed}: LP lost {loss}, bound {bound}");
    }
    assert!(loss <= deposit as f64, "an LP can never lose more than the deposit");
}

#[test]
fn solvency_fuzz_fixed_base() {
    let seeds = env_num("FUZZ_SEEDS", 8);
    let steps = env_num("FUZZ_STEPS", 120);
    for seed in 1..=seeds {
        run(seed, steps, false);
    }
}

#[test]
fn solvency_fuzz_with_keeper_updates() {
    let seeds = env_num("FUZZ_SEEDS", 8);
    let steps = env_num("FUZZ_STEPS", 120);
    for seed in 101..101 + seeds {
        run(seed, steps, true);
    }
}
