mod common;

use amm_math::OutcomeSet;
use combo_amm::instructions::Side;
use combo_amm::state::{status, void_reason};
use common::*;
use anchor_lang::prelude::Pubkey;
use solana_signer::Signer;

/// Two legs: A = Arsenal win (bit 0), B = over 2.5 goals (bit 1).
/// States: 0 = neither, 1 = A only, 2 = B only, 3 = both.
const PRIOR: [f64; 4] = [0.30, 0.20, 0.15, 0.35];

fn two_leg_env() -> (Env, ClusterHandle) {
    let mut env = Env::new();
    let kickoff = START + 48 * HOUR;
    env.register_leg("KXEPLGAME-ARS", kickoff).unwrap();
    env.register_leg("KXEPLTOTAL-O25", kickoff).unwrap();
    let c = env.create_cluster(&[0, 1], OutcomeSet::full(4), &PRIOR);
    (env, c)
}

fn funded(env: &mut Env, c: &ClusterHandle, deposit: u64) -> (solana_keypair::Keypair, Pubkey) {
    let (lp, lp_ta) = env.user(deposit);
    env.deposit(c, &lp, &lp_ta, deposit).unwrap();
    env.open(c).unwrap();
    (lp, lp_ta)
}

#[test]
fn full_lifecycle_settles_and_pays() {
    let (mut env, c) = two_leg_env();
    let (lp, lp_ta) = funded(&mut env, &c, 5_000 * USDC);
    let cl = env.cluster(&c.key);
    assert_eq!(cl.status, status::OPEN);
    let want_b0 = 5.0 * 5_000e6 / 1000f64.ln();
    assert!((cl.b0 as f64 - want_b0).abs() < 2.0);

    let both = OutcomeSet::from_states(&[3]);
    let a_only = OutcomeSet::from_states(&[1]);
    let not_a = OutcomeSet::from_states(&[0, 2]);

    // Trader 1 buys 100 shares of "A and B".
    let (t1, t1_ta) = env.user(1_000 * USDC);
    let before = env.prices(&c);
    env.buy(&c, &t1, &t1_ta, both, 100 * USDC).unwrap();
    env.check_invariants(&c);
    let after = env.prices(&c);
    assert!(after[3] > before[3]);
    // Nobody traded A or B alone, yet both marginals move up.
    assert!(after[1] + after[3] > before[1] + before[3]);
    assert!(after[2] + after[3] > before[2] + before[3]);
    let paid = 1_000 * USDC - env.balance(&t1_ta);
    let pos = env.position(&c, &t1.pubkey(), both);
    assert_eq!(pos.shares, 100 * USDC);
    assert!(paid > pos.net_cost as u64, "fees are charged on top");

    // Trader 2 spends 50 USDC on "A only" through an integrator.
    let (t2, t2_ta) = env.user(1_000 * USDC);
    let integrator_owner = Pubkey::new_unique();
    let integrator = env.token_account(&integrator_owner, 0);
    env.trade(&c, &t2, &t2_ta, a_only, Side::Buy, true, 50 * USDC, 60 * USDC, Some(integrator)).unwrap();
    env.check_invariants(&c);
    let p2 = env.position(&c, &t2.pubkey(), a_only);
    assert!((p2.net_cost - 50 * USDC as i64).abs() <= 2, "spent {}", p2.net_cost);
    let treasury = env.balance(&env.treasury.clone());
    let integ = env.balance(&integrator);
    assert!(integ > 0 && integ <= treasury, "integrator {integ} treasury {treasury}");

    // Trader 3 bets against A and cashes half out later.
    let (t3, t3_ta) = env.user(1_000 * USDC);
    env.buy(&c, &t3, &t3_ta, not_a, 200 * USDC).unwrap();
    env.warp(START + 24 * HOUR);
    let before_sell = env.balance(&t3_ta);
    env.sell(&c, &t3, &t3_ta, not_a, 100 * USDC).unwrap();
    env.check_invariants(&c);
    assert!(env.balance(&t3_ta) > before_sell);
    assert_eq!(env.position(&c, &t3.pubkey(), not_a).shares, 100 * USDC);

    // Kickoff: trading stops.
    env.warp(START + 48 * HOUR);
    expect_err(env.buy(&c, &t1, &t1_ta, both, 10 * USDC), "TradingClosed");
    expect_err(env.resolve(&c), "NotResolved");
    env.close(&c).unwrap();

    // Arsenal win, over 2.5: realized state 3.
    env.set_ledger(0, b'Y', 1);
    env.set_ledger(1, b'Y', 1);
    env.resolve(&c).unwrap();
    let cl = env.cluster(&c.key);
    assert_eq!(cl.status, status::SETTLED);
    assert_eq!(cl.realized_state, 3);
    assert_eq!(cl.reserved, 100 * USDC);

    let b1 = env.balance(&t1_ta);
    env.claim(&c, &t1, &t1_ta, both).unwrap();
    assert_eq!(env.balance(&t1_ta) - b1, 100 * USDC);
    let b2 = env.balance(&t2_ta);
    env.claim(&c, &t2, &t2_ta, a_only).unwrap();
    assert_eq!(env.balance(&t2_ta), b2);
    env.claim(&c, &t3, &t3_ta, not_a).unwrap();

    let lp_before = env.balance(&lp_ta);
    env.withdraw_lp(&c, &lp, &lp_ta).unwrap();
    let lp_got = env.balance(&lp_ta) - lp_before;
    assert_eq!(env.balance(&c.vault), 0, "vault drained exactly");
    println!("LP deposit 5000, withdrew {:.2}", lp_got as f64 / 1e6);
}

#[test]
fn quotes_match_spec_example_shape() {
    let (mut env, c) = two_leg_env();
    funded(&mut env, &c, 5_000 * USDC);
    let p = env.prices(&c);
    for (got, want) in p.iter().zip(PRIOR) {
        assert!((got - want).abs() < 1e-9);
    }
}

#[test]
fn scalar_result_voids_and_refunds_net_cost() {
    let (mut env, c) = two_leg_env();
    let (lp, lp_ta) = funded(&mut env, &c, 2_000 * USDC);
    let set = OutcomeSet::from_states(&[1, 3]);
    let (t, ta) = env.user(500 * USDC);
    env.buy(&c, &t, &ta, set, 80 * USDC).unwrap();
    let net = env.position(&c, &t.pubkey(), set).net_cost as u64;

    env.warp(START + 49 * HOUR);
    env.set_ledger(0, b'S', 1);
    env.set_ledger(1, b'N', 1);
    env.resolve(&c).unwrap();
    let cl = env.cluster(&c.key);
    assert_eq!(cl.status, status::VOIDED);
    assert_eq!(cl.void_reason, void_reason::SCALAR_OR_UNKNOWN);

    let before = env.balance(&ta);
    env.claim(&c, &t, &ta, set).unwrap();
    assert_eq!(env.balance(&ta) - before, net, "refund is net cost, fees excluded");
    env.withdraw_lp(&c, &lp, &lp_ta).unwrap();
    assert_eq!(env.balance(&c.vault), 0);
}

#[test]
fn impossible_state_voids() {
    let mut env = Env::new();
    let kickoff = START + 10 * HOUR;
    env.register_leg("HOME", kickoff).unwrap();
    env.register_leg("AWAY", kickoff).unwrap();
    // Home and away cannot both win: state 3 is invalid.
    let valid = OutcomeSet::from_states(&[0, 1, 2]);
    let c = env.create_cluster(&[0, 1], valid, &[0.3, 0.4, 0.3, 0.0]);
    funded(&mut env, &c, 1_000 * USDC);
    let (u, uta) = env.user(10 * USDC);
    expect_err(env.buy(&c, &u, &uta, OutcomeSet::from_states(&[3]), USDC), "InvalidOutcomeSet");
    env.warp(kickoff);
    env.set_ledger(0, b'Y', 1);
    env.set_ledger(1, b'Y', 1);
    env.resolve(&c).unwrap();
    let cl = env.cluster(&c.key);
    assert_eq!(cl.status, status::VOIDED);
    assert_eq!(cl.void_reason, void_reason::IMPOSSIBLE_STATE);
}

#[test]
fn layout_change_voids_but_wrong_account_errors() {
    let (mut env, c) = two_leg_env();
    funded(&mut env, &c, 1_000 * USDC);
    env.warp(START + 49 * HOUR);
    env.set_ledger(0, b'Y', 1);
    env.set_ledger(1, b'N', 1);

    // Passing a different ledger is rejected outright.
    let mut accounts = anchor_lang::ToAccountMetas::to_account_metas(
        &combo_amm::accounts::ResolveCluster { event_authority: common::event_authority(), program: combo_amm::ID, config: env.config, cluster: c.key, book: common::hedge_book(&c.key) },
        None,
    );
    let fake = Pubkey::new_unique();
    let mint = env.legs[0].yes_mint;
    env.set_raw(fake, DFLOW, ledger_bytes(&mint, b'N', 1));
    accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new_readonly(env.legs[0].leg, false));
    accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new_readonly(fake, false));
    accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new_readonly(env.legs[1].leg, false));
    accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new_readonly(env.legs[1].ledger, false));
    expect_err(env.resolve_with(&c, accounts), "LedgerMismatch");

    // The registered ledger changing shape sends the cluster to refunds.
    let ledger = env.legs[1].ledger;
    let mut bytes = ledger_bytes(&env.legs[1].yes_mint, b'N', 1);
    bytes[0] = 17;
    env.set_raw(ledger, DFLOW, bytes);
    env.resolve(&c).unwrap();
    let cl = env.cluster(&c.key);
    assert_eq!(cl.status, status::VOIDED);
    assert_eq!(cl.void_reason, void_reason::LAYOUT);
}

#[test]
fn unresolved_cluster_voids_after_grace() {
    let (mut env, c) = two_leg_env();
    let (lp, lp_ta) = funded(&mut env, &c, 1_000 * USDC);
    let (t, ta) = env.user(100 * USDC);
    let set = OutcomeSet::from_states(&[0]);
    env.buy(&c, &t, &ta, set, 20 * USDC).unwrap();
    env.warp(START + 48 * HOUR + 13 * 24 * HOUR);
    expect_err(env.resolve(&c), "NotResolved");
    env.warp(START + 48 * HOUR + 14 * 24 * HOUR);
    // An opened pool only voids through resolve, which reads the ledgers first.
    expect_err(env.void(&c), "WrongStatus");
    env.resolve(&c).unwrap();
    assert_eq!(env.cluster(&c.key).void_reason, void_reason::TIMEOUT);
    env.claim(&c, &t, &ta, set).unwrap();
    env.withdraw_lp(&c, &lp, &lp_ta).unwrap();
    assert_eq!(env.balance(&c.vault), 0);
}

#[test]
fn never_opened_cluster_returns_deposits() {
    let (mut env, c) = two_leg_env();
    let (lp, lp_ta) = env.user(300 * USDC);
    env.deposit(&c, &lp, &lp_ta, 300 * USDC).unwrap();
    expect_err(env.void(&c), "TooEarly");
    env.warp(START + 48 * HOUR);
    env.void(&c).unwrap();
    env.withdraw_lp(&c, &lp, &lp_ta).unwrap();
    assert_eq!(env.balance(&lp_ta), 300 * USDC);
}

#[test]
fn lp_withdrawals_wait_for_settlement() {
    let (mut env, c) = two_leg_env();
    let (lp, lp_ta) = funded(&mut env, &c, 1_000 * USDC);
    expect_err(env.withdraw_lp(&c, &lp, &lp_ta), "WrongStatus");
    let (lp2, lp2_ta) = env.user(100 * USDC);
    expect_err(env.deposit(&c, &lp2, &lp2_ta, 100 * USDC), "WrongStatus");
}

#[test]
fn several_lps_share_pro_rata() {
    let (mut env, c) = two_leg_env();
    let (a, a_ta) = env.user(3_000 * USDC);
    let (b, b_ta) = env.user(1_000 * USDC);
    env.deposit(&c, &a, &a_ta, 3_000 * USDC).unwrap();
    env.deposit(&c, &b, &b_ta, 1_000 * USDC).unwrap();
    env.open(&c).unwrap();
    let (t, ta) = env.user(1_000 * USDC);
    env.buy(&c, &t, &ta, OutcomeSet::from_states(&[0, 1]), 150 * USDC).unwrap();
    env.warp(START + 48 * HOUR);
    env.set_ledger(0, b'N', 1);
    env.set_ledger(1, b'Y', 1);
    env.resolve(&c).unwrap();
    assert_eq!(env.cluster(&c.key).realized_state, 2);
    env.withdraw_lp(&c, &a, &a_ta).unwrap();
    env.withdraw_lp(&c, &b, &b_ta).unwrap();
    let (ga, gb) = (env.balance(&a_ta), env.balance(&b_ta));
    assert!((ga as i64 - 3 * gb as i64).abs() <= 3, "{ga} vs {gb}");
    assert!(ga > 3_000 * USDC, "losing bet plus fees go to LPs");
}
