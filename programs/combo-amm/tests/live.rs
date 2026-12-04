//! In-play trading: the keeper keeps a cluster open past kickoff while it
//! posts fresh prices, can pause it on a price jump, and ends it on time.

mod common;

use amm_math::OutcomeSet;
use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::AccountMeta;
use anchor_lang::{AccountSerialize, Discriminator};
use combo_amm::constants::*;
use combo_amm::instructions::SetLiveArgs;
use combo_amm::state::{status, LiveMarket};
use common::*;
use solana_keypair::Keypair;
use solana_signer::Signer;

const PRIOR: [f64; 4] = [0.30, 0.20, 0.15, 0.35];
const KICKOFF: i64 = START + 48 * HOUR;

fn args(live_until: i64) -> SetLiveArgs {
    SetLiveArgs { live_until, suspended: false, live_fee_bps: 100, max_stale: 20 }
}

/// A funded, open two-leg cluster; close_time is the kickoff.
fn open_env() -> (Env, ClusterHandle) {
    let mut env = Env::new();
    env.register_leg("KXEPLGAME-ARS", KICKOFF).unwrap();
    env.register_leg("KXEPLTOTAL-O25", KICKOFF).unwrap();
    let c = open_cluster(&mut env);
    (env, c)
}

fn open_cluster(env: &mut Env) -> ClusterHandle {
    let c = env.create_cluster(&[0, 1], OutcomeSet::full(4), &PRIOR);
    let (lp, lp_ta) = env.user(5_000 * USDC);
    env.deposit(&c, &lp, &lp_ta, 5_000 * USDC).unwrap();
    env.open(&c).unwrap();
    c
}

/// Open cluster that went live an hour before kickoff, for three hours after it.
fn live_env() -> (Env, ClusterHandle) {
    let (mut env, c) = open_env();
    env.warp(KICKOFF - HOUR);
    env.set_live(&c, args(KICKOFF + 3 * HOUR)).unwrap();
    (env, c)
}

fn both() -> OutcomeSet {
    OutcomeSet::from_states(&[3])
}

fn post_base(env: &mut Env, c: &ClusterHandle) -> TxResult {
    let base = env.cluster(&c.key).base[..4].to_vec();
    let keeper = c.keeper.insecure_clone();
    env.update_base(&c.key, &keeper, 0, base)
}

// ---------------------------------------------------------------------------
// set_live
// ---------------------------------------------------------------------------

#[test]
fn set_live_records_the_window_and_flags_the_cluster() {
    let (mut env, c) = open_env();
    env.warp(KICKOFF - 600);
    let keeper_lamports = env.svm.get_balance(&c.keeper.pubkey()).unwrap();
    env.set_live(&c, SetLiveArgs { live_until: KICKOFF + 2 * HOUR, suspended: false, live_fee_bps: 150, max_stale: 30 }).unwrap();

    assert_eq!(env.cluster(&c.key).live, 1);
    let l = env.live(&c);
    assert_eq!(l.cluster, c.key);
    assert_eq!(l.live_until, KICKOFF + 2 * HOUR);
    assert_eq!(l.fresh_at, KICKOFF - 600);
    assert_eq!(l.live_fee_bps, 150);
    assert_eq!(l.max_stale, 30);
    assert!(!l.suspended);
    assert!(env.svm.get_balance(&c.keeper.pubkey()).unwrap() < keeper_lamports, "keeper pays the rent");
}

#[test]
fn only_the_keeper_can_set_live() {
    let (mut env, c) = open_env();
    let creator = c.creator.insecure_clone();
    expect_err(env.set_live_as(&c, &creator, args(KICKOFF + HOUR)), "Unauthorized");
    let (stranger, _) = env.user(0);
    expect_err(env.set_live_as(&c, &stranger, args(KICKOFF + HOUR)), "Unauthorized");
    assert_eq!(env.cluster(&c.key).live, 0);
}

#[test]
fn set_live_needs_an_open_cluster() {
    let mut env = Env::new();
    env.register_leg("A", KICKOFF).unwrap();
    env.register_leg("B", KICKOFF).unwrap();
    let c = env.create_cluster(&[0, 1], OutcomeSet::full(4), &PRIOR);
    expect_err(env.set_live(&c, args(KICKOFF + HOUR)), "WrongStatus");
}

#[test]
fn going_live_must_happen_before_kickoff() {
    let (mut env, c) = open_env();
    env.warp(KICKOFF);
    expect_err(env.set_live(&c, args(KICKOFF + HOUR)), "TradingClosed");
    env.warp(KICKOFF + 60);
    expect_err(env.set_live(&c, args(KICKOFF + HOUR)), "TradingClosed");
    // The plain cluster closes as before.
    env.close(&c).unwrap();
    assert_eq!(env.cluster(&c.key).status, status::CLOSED);
}

#[test]
fn live_window_is_bounded() {
    let (mut env, c) = open_env();
    expect_err(env.set_live(&c, args(KICKOFF - 1)), "LiveWindowInvalid");
    expect_err(env.set_live(&c, args(KICKOFF + MAX_LIVE_SECONDS + 1)), "LiveWindowInvalid");
    expect_err(env.set_live(&c, args(i64::MAX)), "LiveWindowInvalid");
    expect_err(env.set_live(&c, args(i64::MIN)), "LiveWindowInvalid");
    env.set_live(&c, args(KICKOFF + MAX_LIVE_SECONDS)).unwrap();
}

#[test]
fn live_fee_and_staleness_are_bounded() {
    let (mut env, c) = open_env();
    let mut a = args(KICKOFF + HOUR);
    a.live_fee_bps = MAX_LIVE_FEE_BPS + 1;
    expect_err(env.set_live(&c, a), "InvalidParameters");
    let mut a = args(KICKOFF + HOUR);
    a.max_stale = MIN_STALE_SECONDS - 1;
    expect_err(env.set_live(&c, a), "InvalidParameters");
    a.max_stale = MAX_STALE_SECONDS + 1;
    expect_err(env.set_live(&c, a), "InvalidParameters");
    a.max_stale = MAX_STALE_SECONDS;
    a.live_fee_bps = MAX_LIVE_FEE_BPS;
    env.set_live(&c, a).unwrap();
}

#[test]
fn keeper_can_extend_and_shorten_while_live() {
    let (mut env, c) = live_env();
    env.warp(KICKOFF + HOUR);
    env.set_live(&c, args(KICKOFF + 5 * HOUR)).unwrap();
    assert_eq!(env.live(&c).live_until, KICKOFF + 5 * HOUR);
    env.set_live(&c, args(KICKOFF + 2 * HOUR)).unwrap();
    assert_eq!(env.live(&c).live_until, KICKOFF + 2 * HOUR);
}

// ---------------------------------------------------------------------------
// Trading in play
// ---------------------------------------------------------------------------

#[test]
fn plain_clusters_still_stop_at_kickoff() {
    let (mut env, c) = open_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.warp(KICKOFF);
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "TradingClosed");
    let keeper = c.keeper.insecure_clone();
    let base = env.cluster(&c.key).base[..4].to_vec();
    expect_err(env.update_base(&c.key, &keeper, 0, base), "TradingClosed");
}

#[test]
fn live_cluster_trades_after_kickoff_on_a_fresh_price() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.buy(&c, &t, &ta, both(), 20 * USDC).unwrap();

    env.warp(KICKOFF + 10);
    post_base(&mut env, &c).unwrap();
    assert_eq!(env.live(&c).fresh_at, KICKOFF + 10, "a base update stamps the price");
    env.buy(&c, &t, &ta, both(), 20 * USDC).unwrap();
    env.sell(&c, &t, &ta, both(), 5 * USDC).unwrap();
    env.check_invariants(&c);
    assert_eq!(env.position(&c, &t.pubkey(), both()).shares, 35 * USDC);
}

#[test]
fn stale_price_blocks_in_play_trades_until_the_keeper_posts() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.warp(KICKOFF + 100);
    post_base(&mut env, &c).unwrap();

    // Exactly max_stale old is still fine; one second later is not.
    env.warp(KICKOFF + 120);
    env.buy(&c, &t, &ta, both(), 10 * USDC).unwrap();
    env.warp(KICKOFF + 121);
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "PriceStale");
    expect_err(env.sell(&c, &t, &ta, both(), 5 * USDC), "PriceStale");

    // A heartbeat through set_live freshens too.
    env.set_live(&c, args(KICKOFF + 3 * HOUR)).unwrap();
    env.buy(&c, &t, &ta, both(), 10 * USDC).unwrap();
    env.check_invariants(&c);
}

#[test]
fn staleness_does_not_apply_before_kickoff() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.warp(KICKOFF - 60);
    // The live account was last stamped 59 minutes ago.
    env.buy(&c, &t, &ta, both(), 10 * USDC).unwrap();
}

#[test]
fn suspension_blocks_every_trade_until_resumed() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.buy(&c, &t, &ta, both(), 10 * USDC).unwrap();

    let mut paused = args(KICKOFF + 3 * HOUR);
    paused.suspended = true;
    env.set_live(&c, paused).unwrap();
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "LiveSuspended");
    expect_err(env.sell(&c, &t, &ta, both(), 5 * USDC), "LiveSuspended");

    // Still suspended in play, even with a fresh price.
    env.warp(KICKOFF + 30);
    post_base(&mut env, &c).unwrap();
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "LiveSuspended");

    env.set_live(&c, args(KICKOFF + 3 * HOUR)).unwrap();
    env.buy(&c, &t, &ta, both(), 10 * USDC).unwrap();
    env.check_invariants(&c);
}

#[test]
fn in_play_trades_pay_the_live_fee_and_pre_match_trades_do_not() {
    let mut env = Env::new();
    env.register_leg("A", KICKOFF).unwrap();
    env.register_leg("B", KICKOFF).unwrap();
    let plain = open_cluster(&mut env);
    let cheap = open_cluster(&mut env);
    let dear = open_cluster(&mut env);
    env.warp(KICKOFF - HOUR);
    let mut zero = args(KICKOFF + HOUR);
    zero.live_fee_bps = 0;
    env.set_live(&cheap, zero).unwrap();
    let mut ten = args(KICKOFF + HOUR);
    ten.live_fee_bps = 1000;
    env.set_live(&dear, ten).unwrap();

    // Before kickoff all three charge the same.
    let mut pre = vec![];
    for c in [&plain, &cheap, &dear] {
        let (t, ta) = env.user(1_000 * USDC);
        env.buy(c, &t, &ta, both(), 10 * USDC).unwrap();
        pre.push(env.position(c, &t.pubkey(), both()).fees_paid);
    }
    assert_eq!(pre[0], pre[1]);
    assert_eq!(pre[0], pre[2]);

    // In play, the 10% live fee shows up on top.
    env.warp(KICKOFF + 5);
    post_base(&mut env, &cheap).unwrap();
    post_base(&mut env, &dear).unwrap();
    let mut fees = vec![];
    let mut costs = vec![];
    for c in [&cheap, &dear] {
        let (t, ta) = env.user(1_000 * USDC);
        env.buy(c, &t, &ta, both(), 10 * USDC).unwrap();
        let p = env.position(c, &t.pubkey(), both());
        fees.push(p.fees_paid);
        costs.push(p.net_cost as u64);
        env.check_invariants(c);
    }
    assert_eq!(costs[0], costs[1], "same state, same LMSR cost");
    let extra = fees[1] - fees[0];
    let want = costs[1] / 10;
    assert!(extra.abs_diff(want) <= want / 100 + 1, "extra fee {extra}, want about {want}");
}

// ---------------------------------------------------------------------------
// The live account must be the real one
// ---------------------------------------------------------------------------

#[test]
fn live_cluster_rejects_calls_without_its_live_account() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.auto_live = false;
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "LiveAccountMissing");
    expect_err(post_base(&mut env, &c), "LiveAccountMissing");
    env.warp(KICKOFF + 3 * HOUR);
    expect_err(env.close(&c), "LiveAccountMissing");
    expect_err(env.resolve(&c), "LiveAccountMissing");
    env.auto_live = true;
    env.close(&c).unwrap();
}

/// Trade with an arbitrary account in the live slot.
fn buy_with_live(env: &mut Env, c: &ClusterHandle, t: &Keypair, ta: &Pubkey, live: AccountMeta) -> TxResult {
    env.auto_live = false;
    let ix = {
        let mut ix = trade_ix(env, c, t, ta);
        ix.accounts.push(live);
        ix
    };
    let res = env.send(&[ix], &[t]);
    env.auto_live = true;
    res
}

fn trade_ix(env: &Env, c: &ClusterHandle, t: &Keypair, ta: &Pubkey) -> anchor_lang::solana_program::instruction::Instruction {
    use anchor_lang::{InstructionData, ToAccountMetas};
    use combo_amm::instructions::{Side, TradeArgs};
    use combo_amm::state::outcome_hash;
    let set = both();
    anchor_lang::solana_program::instruction::Instruction {
        program_id: combo_amm::ID,
        accounts: combo_amm::accounts::Trade {
            event_authority: event_authority(),
            program: combo_amm::ID,
            trader: t.pubkey(),
            config: env.config,
            cluster: c.key,
            position: position_address(&c.key, &t.pubkey(), &set),
            vault: c.vault,
            trader_token: *ta,
            treasury: env.treasury,
            integrator_token: None,
            mint: env.mint,
            token_program: TOKEN_PROGRAM,
            system_program: anchor_lang::system_program::ID,
        }
        .to_account_metas(None),
        data: combo_amm::instruction::Trade {
            args: TradeArgs {
                outcome_set: set.0,
                set_hash: outcome_hash(&set.0),
                side: Side::Buy,
                by_amount: false,
                quantity: 10 * USDC,
                limit: u64::MAX,
            },
        }
        .data(),
    }
}

#[test]
fn another_clusters_live_account_is_rejected() {
    let (mut env, c) = live_env();
    let other = open_cluster(&mut env);
    env.set_live(&other, args(KICKOFF + HOUR)).unwrap();
    let mut paused = args(KICKOFF + 3 * HOUR);
    paused.suspended = true;
    env.set_live(&c, paused).unwrap();

    // Passing the unpaused neighbour's account must not get around the pause.
    let (t, ta) = env.user(1_000 * USDC);
    let res = buy_with_live(&mut env, &c, &t, &ta, AccountMeta::new_readonly(live_address(&other.key), false));
    expect_err(res, "LiveAccountMissing");
}

#[test]
fn forged_live_accounts_are_rejected() {
    let (mut env, c) = live_env();
    let mut paused = args(KICKOFF + 3 * HOUR);
    paused.suspended = true;
    env.set_live(&c, paused).unwrap();
    let (t, ta) = env.user(1_000 * USDC);

    // A perfect copy of an unpaused live account, owned by someone else.
    let fake = LiveMarket { cluster: c.key, live_until: KICKOFF + 3 * HOUR, fresh_at: env.now(), max_stale: 120, live_fee_bps: 0, suspended: false, bump: 255 };
    let mut data = vec![];
    fake.try_serialize(&mut data).unwrap();
    let forged = Pubkey::new_unique();
    env.set_raw(forged, Pubkey::new_unique(), data.clone());
    expect_err(buy_with_live(&mut env, &c, &t, &ta, AccountMeta::new_readonly(forged, false)), "LiveAccountMissing");

    // Owned by the program but another account type.
    let mut wrong = data.clone();
    wrong[..8].copy_from_slice(combo_amm::state::Position::DISCRIMINATOR);
    let typed = Pubkey::new_unique();
    env.set_raw(typed, combo_amm::ID, wrong);
    expect_err(buy_with_live(&mut env, &c, &t, &ta, AccountMeta::new_readonly(typed, false)), "LiveAccountMissing");

    // The cluster account itself, and the vault.
    assert!(buy_with_live(&mut env, &c, &t, &ta, AccountMeta::new_readonly(c.key, false)).is_err());
    expect_err(buy_with_live(&mut env, &c, &t, &ta, AccountMeta::new_readonly(c.vault, false)), "LiveAccountMissing");
    assert_eq!(env.cluster(&c.key).trade_count, 0);
}

#[test]
fn base_update_needs_a_writable_live_account() {
    let (mut env, c) = live_env();
    env.auto_live = false;
    let keeper = c.keeper.insecure_clone();
    let base = env.cluster(&c.key).base[..4].to_vec();
    use anchor_lang::{InstructionData, ToAccountMetas};
    let mut accounts = combo_amm::accounts::UpdateBase { event_authority: event_authority(), program: combo_amm::ID, authority: keeper.pubkey(), cluster: c.key }
        .to_account_metas(None);
    accounts.push(AccountMeta::new_readonly(live_address(&c.key), false));
    let ix = anchor_lang::solana_program::instruction::Instruction {
        program_id: combo_amm::ID,
        accounts,
        data: combo_amm::instruction::UpdateBase { offset: 0, values: base }.data(),
    };
    expect_err(env.send(&[ix], &[&keeper]), "LiveAccountMissing");
}

// ---------------------------------------------------------------------------
// Base updates in play
// ---------------------------------------------------------------------------

#[test]
fn in_play_base_moves_are_still_clamped() {
    let (mut env, c) = live_env();
    env.warp(KICKOFF + 30);
    let keeper = c.keeper.insecure_clone();
    let mut base = env.cluster(&c.key).base[..4].to_vec();
    // Doubling one state is past the 20% clamp.
    base[3] *= 2;
    expect_err(env.update_base(&c.key, &keeper, 0, base), "BaseMoveTooLarge");
    // A 15% step is fine and prices follow.
    let before = env.prices(&c);
    let mut base = env.cluster(&c.key).base[..4].to_vec();
    base[3] = base[3] / 100 * 115;
    base[0] = base[0] / 100 * 90;
    env.update_base(&c.key, &keeper, 0, base).unwrap();
    assert!(env.prices(&c)[3] > before[3]);
}

#[test]
fn only_the_keeper_posts_prices_in_play() {
    let (mut env, c) = live_env();
    env.warp(KICKOFF + 30);
    let creator = c.creator.insecure_clone();
    let base = env.cluster(&c.key).base[..4].to_vec();
    expect_err(env.update_base(&c.key, &creator, 0, base), "Unauthorized");
}

// ---------------------------------------------------------------------------
// Ending the window, closing and settling
// ---------------------------------------------------------------------------

#[test]
fn nothing_trades_or_reprices_once_the_window_ends() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.warp(KICKOFF + 3 * HOUR - 1);
    post_base(&mut env, &c).unwrap();
    env.buy(&c, &t, &ta, both(), 10 * USDC).unwrap();

    env.warp(KICKOFF + 3 * HOUR);
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "TradingClosed");
    expect_err(post_base(&mut env, &c), "TradingClosed");
    expect_err(env.set_live(&c, args(KICKOFF + 4 * HOUR)), "TradingClosed");
}

#[test]
fn close_waits_for_the_live_window() {
    let (mut env, c) = live_env();
    env.warp(KICKOFF);
    expect_err(env.close(&c), "TooEarly");
    env.warp(KICKOFF + 3 * HOUR - 1);
    expect_err(env.close(&c), "TooEarly");
    env.warp(KICKOFF + 3 * HOUR);
    env.close(&c).unwrap();
    let (t, ta) = env.user(1_000 * USDC);
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "WrongStatus");
}

#[test]
fn keeper_can_end_the_window_early_and_cannot_reopen_it() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.warp(KICKOFF + 40 * 60);
    // Game decided: stop now.
    let mut end = args(KICKOFF + 40 * 60);
    end.suspended = true;
    env.set_live(&c, end).unwrap();
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "TradingClosed");
    expect_err(env.set_live(&c, args(KICKOFF + 3 * HOUR)), "TradingClosed");
    env.close(&c).unwrap();
}

#[test]
fn ending_before_kickoff_reverts_to_a_plain_close() {
    let (mut env, c) = live_env();
    // live_until = close_time: no in-play window at all.
    env.set_live(&c, args(KICKOFF)).unwrap();
    let (t, ta) = env.user(1_000 * USDC);
    env.buy(&c, &t, &ta, both(), 10 * USDC).unwrap();
    env.warp(KICKOFF);
    expect_err(env.buy(&c, &t, &ta, both(), 10 * USDC), "TradingClosed");
    env.close(&c).unwrap();
}

#[test]
fn nobody_can_close_a_live_game_early() {
    let (mut env, c) = live_env();
    env.warp(KICKOFF + HOUR);
    // Without the live account the call fails; with it, it is too early.
    env.auto_live = false;
    expect_err(env.close(&c), "LiveAccountMissing");
    env.auto_live = true;
    expect_err(env.close(&c), "TooEarly");
    assert_eq!(env.cluster(&c.key).status, status::OPEN);
}

#[test]
fn resolve_waits_for_the_window_and_settles_in_play_bets() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.buy(&c, &t, &ta, both(), 50 * USDC).unwrap();
    env.warp(KICKOFF + 20 * 60);
    post_base(&mut env, &c).unwrap();
    env.buy(&c, &t, &ta, both(), 50 * USDC).unwrap();
    env.check_invariants(&c);

    // Both legs settle YES while the window is still open.
    env.set_ledger(0, b'Y', 1);
    env.set_ledger(1, b'Y', 1);
    expect_err(env.resolve(&c), "WrongStatus");

    // A junk account in the live slot is refused.
    env.warp(KICKOFF + 3 * HOUR);
    env.auto_live = false;
    let mut accounts = {
        use anchor_lang::ToAccountMetas;
        combo_amm::accounts::ResolveCluster { event_authority: event_authority(), program: combo_amm::ID, config: env.config, cluster: c.key, book: common::hedge_book(&c.key) }.to_account_metas(None)
    };
    for &l in &c.legs {
        accounts.push(AccountMeta::new_readonly(env.legs[l].leg, false));
        accounts.push(AccountMeta::new_readonly(env.legs[l].ledger, false));
    }
    accounts.push(AccountMeta::new_readonly(c.vault, false));
    expect_err(env.resolve_with(&c, accounts), "LiveAccountMissing");
    env.auto_live = true;

    env.resolve(&c).unwrap();
    let cl = env.cluster(&c.key);
    assert_eq!(cl.status, status::SETTLED);
    assert_eq!(cl.realized_state, 3);
    let before = env.balance(&ta);
    env.claim(&c, &t, &ta, both()).unwrap();
    assert_eq!(env.balance(&ta) - before, 100 * USDC);
}

#[test]
fn closed_live_cluster_resolves_with_its_live_account() {
    let (mut env, c) = live_env();
    env.warp(KICKOFF + 3 * HOUR);
    env.close(&c).unwrap();
    env.set_ledger(0, b'N', 1);
    env.set_ledger(1, b'Y', 1);
    env.resolve(&c).unwrap();
    assert_eq!(env.cluster(&c.key).realized_state, 2);
}

#[test]
fn live_cluster_still_voids_after_the_grace_period() {
    let (mut env, c) = live_env();
    let (t, ta) = env.user(1_000 * USDC);
    env.buy(&c, &t, &ta, both(), 20 * USDC).unwrap();
    env.warp(KICKOFF + 3 * HOUR);
    expect_err(env.resolve(&c), "NotResolved");
    env.warp(KICKOFF + RESOLVE_GRACE_SECONDS);
    expect_err(env.void(&c), "WrongStatus");
    env.resolve(&c).unwrap();
    assert_eq!(env.cluster(&c.key).status, status::VOIDED);
}

/// A long in-play session: the keeper walks prices around, pauses and
/// resumes, traders buy and sell, and the vault stays solvent throughout.
#[test]
fn in_play_session_keeps_the_vault_solvent() {
    let (mut env, c) = live_env();
    let keeper = c.keeper.insecure_clone();
    let traders: Vec<_> = (0..4).map(|_| env.user(2_000 * USDC)).collect();
    let sets = [OutcomeSet::from_states(&[3]), OutcomeSet::from_states(&[1, 3]), OutcomeSet::from_states(&[0]), OutcomeSet::from_states(&[2, 3])];
    let mut rng = Rng(0x5eed_1234_abcd);
    let mut now = KICKOFF;
    let mut ok = 0;
    for step in 0..120 {
        now += 3;
        env.warp(now);
        // Walk the base by up to 5% per state, then scale back to sum to one.
        let walked: Vec<f64> = env.cluster(&c.key).base[..4].iter().map(|&v| v as f64 * (0.95 + 0.1 * rng.unit())).collect();
        let base = to_base(&walked);
        env.update_base(&c.key, &keeper, 0, base).unwrap();
        if step % 25 == 10 {
            let mut a = args(KICKOFF + 3 * HOUR);
            a.suspended = true;
            env.set_live(&c, a).unwrap();
        } else if step % 25 == 14 {
            env.set_live(&c, args(KICKOFF + 3 * HOUR)).unwrap();
        }
        let (t, ta) = &traders[rng.below(4) as usize];
        let set = sets[rng.below(4) as usize];
        let shares = (1 + rng.below(40)) * USDC;
        let res = if rng.below(3) == 0 { env.sell(&c, t, ta, set, shares) } else { env.buy(&c, t, ta, set, shares) };
        if res.is_ok() {
            ok += 1;
        } else {
            let e = error_name(&res);
            assert!(
                ["LiveSuspended", "NothingToSell", "TradeTooSmall", "ExposureLimit", "Insolvent"].iter().any(|k| e.contains(k)),
                "unexpected error at step {step}: {e}"
            );
        }
        env.check_invariants(&c);
    }
    assert!(ok > 60, "only {ok} trades went through");
}
