mod common;

use amm_math::OutcomeSet;
use anchor_lang::prelude::Pubkey;
use combo_amm::instructions::Side;
use combo_amm::state::ClusterParams;
use common::*;
use solana_signer::Signer;

const PRIOR: [f64; 4] = [0.30, 0.20, 0.15, 0.35];

fn open_cluster(deposit: u64) -> (Env, ClusterHandle) {
    let mut env = Env::new();
    env.register_leg("A", START + 48 * HOUR).unwrap();
    env.register_leg("B", START + 48 * HOUR).unwrap();
    let c = env.create_cluster(&[0, 1], OutcomeSet::full(4), &PRIOR);
    let (lp, lp_ta) = env.user(deposit);
    env.deposit(&c, &lp, &lp_ta, deposit).unwrap();
    env.open(&c).unwrap();
    (env, c)
}

#[test]
fn trade_size_is_clipped_to_quarter_b() {
    let (mut env, c) = open_cluster(10_000 * USDC);
    let b = env.cluster(&c.key).b0;
    let (t, ta) = env.user(100_000 * USDC);
    let set = OutcomeSet::from_states(&[0, 1, 2]);
    env.buy(&c, &t, &ta, set, 10 * b).unwrap();
    assert_eq!(env.position(&c, &t.pubkey(), set).shares, b / 4);
    env.check_invariants(&c);
}

#[test]
fn exposure_limit_clips_then_refuses() {
    let (mut env, c) = open_cluster(1_000 * USDC);
    let (t, ta) = env.user(100_000 * USDC);
    let set = OutcomeSet::from_states(&[3]);
    let mut last = 0;
    let mut refused = String::new();
    for _ in 0..40 {
        let res = env.buy(&c, &t, &ta, set, 200 * USDC);
        if res.is_err() {
            refused = error_name(&res);
            break;
        }
        env.check_invariants(&c);
        let cl = env.cluster(&c.key);
        let owed = cl.liability[3];
        assert!(owed as u128 * 10_000 <= cl.cash as u128 * 3_500 + 10_000, "owed {owed} cash {}", cl.cash);
        last = owed;
    }
    assert!(last > 0);
    // Near the cap the remaining room is below the minimum trade.
    assert!(refused.contains("ExposureLimit") || refused.contains("TradeTooSmall"), "{refused}");
    let cl = env.cluster(&c.key);
    assert!(cl.liability[3] as u128 * 10_000 > cl.cash as u128 * 3_000, "filled close to the cap");
}

#[test]
fn minimum_trade_and_slippage() {
    let (mut env, c) = open_cluster(1_000 * USDC);
    let (t, ta) = env.user(1_000 * USDC);
    let set = OutcomeSet::from_states(&[3]);
    expect_err(env.buy(&c, &t, &ta, set, USDC / 2), "TradeTooSmall");
    expect_err(env.trade(&c, &t, &ta, set, Side::Buy, false, 10 * USDC, USDC, None), "SlippageExceeded");
    env.buy(&c, &t, &ta, set, 10 * USDC).unwrap();
    expect_err(env.trade(&c, &t, &ta, set, Side::Sell, false, 10 * USDC, 10 * USDC, None), "SlippageExceeded");
    // Closing a whole small position is allowed even below the minimum.
    let zero = OutcomeSet::from_states(&[0]);
    env.buy(&c, &t, &ta, zero, 4 * USDC).unwrap();
    env.sell(&c, &t, &ta, zero, 7 * USDC / 2).unwrap();
    expect_err(env.sell(&c, &t, &ta, zero, USDC / 4), "TradeTooSmall");
    env.sell(&c, &t, &ta, zero, USDC / 2).unwrap();
    assert_eq!(env.position(&c, &t.pubkey(), zero).shares, 0);
}

#[test]
fn cannot_sell_more_than_held() {
    let (mut env, c) = open_cluster(1_000 * USDC);
    let (t, ta) = env.user(1_000 * USDC);
    let set = OutcomeSet::from_states(&[1, 2]);
    expect_err(env.sell(&c, &t, &ta, set, 5 * USDC), "NothingToSell");
    env.buy(&c, &t, &ta, set, 20 * USDC).unwrap();
    env.sell(&c, &t, &ta, set, 500 * USDC).unwrap();
    assert_eq!(env.position(&c, &t.pubkey(), set).shares, 0);
    env.check_invariants(&c);
}

#[test]
fn sell_by_amount_receives_requested_proceeds() {
    let (mut env, c) = open_cluster(2_000 * USDC);
    let (t, ta) = env.user(1_000 * USDC);
    let set = OutcomeSet::from_states(&[1, 3]);
    env.buy(&c, &t, &ta, set, 100 * USDC).unwrap();
    let before = env.position(&c, &t.pubkey(), set);
    env.trade(&c, &t, &ta, set, Side::Sell, true, 20 * USDC, 0, None).unwrap();
    let after = env.position(&c, &t.pubkey(), set);
    let got = before.net_cost - after.net_cost;
    assert!((got - 20 * USDC as i64).abs() <= 3, "{got}");
}

#[test]
fn outcome_sets_are_validated() {
    let (mut env, c) = open_cluster(1_000 * USDC);
    let (t, ta) = env.user(1_000 * USDC);
    expect_err(env.buy(&c, &t, &ta, OutcomeSet::EMPTY, 5 * USDC), "InvalidOutcomeSet");
    expect_err(env.buy(&c, &t, &ta, OutcomeSet::full(4), 5 * USDC), "InvalidOutcomeSet");
    expect_err(env.buy(&c, &t, &ta, OutcomeSet::from_states(&[0, 9]), 5 * USDC), "InvalidOutcomeSet");
}

#[test]
fn base_updates_are_bounded_and_keeper_only() {
    let (mut env, c) = open_cluster(1_000 * USDC);
    let cl = env.cluster(&c.key);
    let base: Vec<u64> = cl.base[..4].to_vec();
    let mut nudged = base.clone();
    nudged[0] = (base[0] as u128 * 11 / 10) as u64;
    nudged[3] = (base[3] as u128 * 95 / 100) as u64;
    let creator = c.creator.insecure_clone();
    expect_err(env.update_base(&c.key, &creator, 0, nudged.clone()), "Unauthorized");
    let keeper = c.keeper.insecure_clone();
    env.update_base(&c.key, &keeper, 0, nudged).unwrap();
    let mut wild = base.clone();
    wild[1] = (base[1] as u128 * 2) as u64;
    expect_err(env.update_base(&c.key, &keeper, 0, wild), "BaseMoveTooLarge");
}

#[test]
fn prior_must_respect_floor_and_sum() {
    let mut env = Env::new();
    env.register_leg("A", START + 48 * HOUR).unwrap();
    env.register_leg("B", START + 48 * HOUR).unwrap();
    let (_, res) = env.create_cluster_with(
        rand_id(),
        &[0, 1],
        OutcomeSet::full(4),
        &to_base(&[0.5, 0.4999, 0.0001, 0.0]),
        ClusterParams::default(),
        64,
    );
    expect_err(res, "InvalidPrior");
    let mut short = to_base(&PRIOR);
    short[0] -= 1 << 50;
    let (_, res) = env.create_cluster_with(rand_id(), &[0, 1], OutcomeSet::full(4), &short, ClusterParams::default(), 64);
    expect_err(res, "InvalidPrior");
}

#[test]
fn leg_registration_checks_ledger() {
    let mut env = Env::new();
    let kickoff = START + HOUR;

    let ledger = Pubkey::new_unique();
    let mint = Pubkey::new_unique();
    let leg = |l: &Pubkey| Pubkey::find_program_address(&[b"leg", l.as_ref()], &combo_amm::ID).0;

    // Wrong owner.
    env.set_raw(ledger, Pubkey::new_unique(), ledger_bytes(&mint, 0, 0));
    expect_err(env.register_leg_raw(ledger, leg(&ledger), mint, "X", kickoff), "LedgerLayout");
    // Wrong mint.
    env.set_raw(ledger, DFLOW, ledger_bytes(&Pubkey::new_unique(), 0, 0));
    expect_err(env.register_leg_raw(ledger, leg(&ledger), mint, "X", kickoff), "LedgerLayout");
    // Already settled.
    env.set_raw(ledger, DFLOW, ledger_bytes(&mint, b'Y', 1));
    expect_err(env.register_leg_raw(ledger, leg(&ledger), mint, "X", kickoff), "LedgerAlreadySettled");
    // Wrong size.
    env.set_raw(ledger, DFLOW, ledger_bytes(&mint, 0, 0)[..560].to_vec());
    expect_err(env.register_leg_raw(ledger, leg(&ledger), mint, "X", kickoff), "LedgerLayout");
    // Good.
    env.set_raw(ledger, DFLOW, ledger_bytes(&mint, 0, 0));
    env.register_leg_raw(ledger, leg(&ledger), mint, "X", kickoff).unwrap();
}

#[test]
fn integrator_gets_half_of_protocol_share() {
    let (mut env, c) = open_cluster(5_000 * USDC);
    let (t, ta) = env.user(1_000 * USDC);
    let integ = env.token_account(&Pubkey::new_unique(), 0);
    let treasury = env.treasury;
    env.trade(&c, &t, &ta, OutcomeSet::from_states(&[3]), Side::Buy, false, 100 * USDC, u64::MAX, Some(integ))
        .unwrap();
    let (i, p) = (env.balance(&integ), env.balance(&treasury));
    assert!(i > 0 && p >= i && p - i <= 1, "integrator {i} protocol {p}");
    let cl = env.cluster(&c.key);
    assert_eq!(cl.protocol_fees, p);
    assert_eq!(cl.integrator_fees, i);
}

#[test]
fn liquidity_decays_toward_kickoff() {
    let (mut env, c) = open_cluster(5_000 * USDC);
    let (t, ta) = env.user(10_000 * USDC);
    let set = OutcomeSet::from_states(&[3]);
    let early = env.prices(&c)[3];
    env.buy(&c, &t, &ta, set, 50 * USDC).unwrap();
    let early_move = env.prices(&c)[3] - early;
    env.sell(&c, &t, &ta, set, 50 * USDC).unwrap();

    env.warp(START + 47 * HOUR);
    let late = env.prices(&c)[3];
    env.buy(&c, &t, &ta, set, 50 * USDC).unwrap();
    let late_move = env.prices(&c)[3] - late;
    assert!(late_move > early_move * 1.5, "early {early_move} late {late_move}");
    let cl = env.cluster(&c.key);
    assert!(cl.liquidity(env.now()) >= cl.b0 * 35 / 100);
}

#[test]
fn decay_alone_does_not_pay_a_holder() {
    // Buy the most allowed at the open and sell it all just before kickoff
    // with no news and no other flow: the trader must not come out ahead.
    let (mut env, c) = open_cluster(5_000 * USDC);
    let (t, ta) = env.user(100_000 * USDC);
    let set = OutcomeSet::from_states(&[3]);
    let start = env.balance(&ta);
    let before = env.prices(&c)[3];
    env.buy(&c, &t, &ta, set, 10_000 * USDC).unwrap();
    let after_buy = env.prices(&c)[3];
    env.warp(START + 48 * HOUR - 60);
    assert!((env.prices(&c)[3] - after_buy).abs() < 1e-12, "prices hold still as b decays");
    let held = env.position(&c, &t.pubkey(), set).shares;
    while env.position(&c, &t.pubkey(), set).shares > 0 {
        env.sell(&c, &t, &ta, set, held).unwrap();
    }
    assert!(env.balance(&ta) < start, "round trip across the decay must cost the trader");
    assert!(env.prices(&c)[3] <= before + 1e-9);
    env.check_invariants(&c);
}

#[test]
fn clipped_sale_of_a_whole_position_skips_the_minimum() {
    // A position bigger than 0.25 b(t) on a cheap state: near kickoff each
    // allowed chunk is worth under $1, yet the holder can still wind it down.
    let (mut env, c) = open_cluster(50 * USDC);
    let (t, ta) = env.user(1_000 * USDC);
    let cheap = OutcomeSet::from_states(&[2]);
    let b = env.cluster(&c.key).b0;
    env.buy(&c, &t, &ta, cheap, b / 4).unwrap();
    env.warp(START + 47 * HOUR);
    let held = env.position(&c, &t.pubkey(), cheap).shares;
    assert!(held > env.cluster(&c.key).liquidity(env.now()) / 4, "position bigger than one chunk");
    expect_err(env.sell(&c, &t, &ta, cheap, USDC / 4), "TradeTooSmall");
    let mut rounds = 0;
    while env.position(&c, &t.pubkey(), cheap).shares > 0 {
        env.sell(&c, &t, &ta, cheap, held).unwrap();
        rounds += 1;
        assert!(rounds < 50);
    }
    assert!(rounds > 1);
    env.check_invariants(&c);
}

#[test]
fn set_admin_moves_leg_registration_to_the_new_key() {
    use anchor_lang::{InstructionData, ToAccountMetas};
    use anchor_lang::solana_program::instruction::Instruction;
    use solana_keypair::Keypair;

    let mut env = Env::new();
    let next = Keypair::new();
    env.svm.airdrop(&next.pubkey(), 1_000_000_000).unwrap();
    let set_admin = |by: &Keypair, to: Pubkey, config: Pubkey| Instruction {
        program_id: combo_amm::ID,
        accounts: combo_amm::accounts::SetAdmin { event_authority: common::event_authority(), program: combo_amm::ID, admin: by.pubkey(), config }.to_account_metas(None),
        data: combo_amm::instruction::SetAdmin { new_admin: to }.data(),
    };

    // A stranger cannot take the admin role.
    let ix = set_admin(&next, next.pubkey(), env.config);
    expect_err(env.send(&[ix], &[&next]), "Unauthorized");

    let old = env.admin.insecure_clone();
    let ix = set_admin(&old, next.pubkey(), env.config);
    env.send(&[ix], &[&old]).unwrap();
    assert_eq!(env.config_account().admin, next.pubkey());

    // The old admin can no longer register legs; the new one can.
    expect_err(env.register_leg("OLD", START + HOUR), "Unauthorized");
    env.admin = next;
    env.register_leg("NEW", START + HOUR).unwrap();
}

#[test]
fn a_trader_cannot_route_the_integrator_cut_to_themselves() {
    let (mut env, c) = open_cluster(5_000 * USDC);
    let (t, ta) = env.user(1_000 * USDC);
    let own = env.token_account(&t.pubkey(), 0);
    let r = env.trade(&c, &t, &ta, OutcomeSet::from_states(&[3]), Side::Buy, false, 100 * USDC, u64::MAX, Some(own));
    expect_err(r, "SelfReferral");
}
