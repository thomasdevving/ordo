//! The vault hedges single legs on the mirror program's stand-in exchange.

mod common;

use amm_math::OutcomeSet;
use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{system_program, AccountSerialize, InstructionData, ToAccountMetas};
use combo_amm::constants::*;
use combo_amm::state::{status, HedgeBook};
use common::*;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_program_pack::Pack;

const PRIOR: [f64; 4] = [0.30, 0.20, 0.15, 0.35];
const YES: u8 = 1;
const NO: u8 = 0;
const MIRROR: Pubkey = ledger_mirror::ID;

fn mirror_bytes() -> Vec<u8> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/ledger_mirror.so");
    std::fs::read(path).expect("build the mirror first: cargo build-sbf --manifest-path programs/ledger-mirror/Cargo.toml")
}

struct Exchange {
    market: Pubkey,
    yes_mint: Pubkey,
    no_mint: Pubkey,
    reserve: Pubkey,
}

struct World {
    env: Env,
    c: ClusterHandle,
    relayer: Keypair,
    x: Exchange,
    lp: Keypair,
    lp_ta: Pubkey,
    trader: Keypair,
    trader_ta: Pubkey,
}

fn pda(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}

/// Two legs (A = bit 0, B = bit 1), 5,000 USDC of liquidity, a trader long 400
/// shares of "A and B", and an exchange on leg A quoting YES at 55¢ + 2¢.
fn world() -> World {
    let mut env = Env::with_ledger_program(MIRROR, Some(&mirror_bytes()));
    let relayer = Keypair::new();
    env.svm.airdrop(&relayer.pubkey(), 10_000_000_000).unwrap();
    let (config, bump) = Pubkey::find_program_address(&[ledger_mirror::CONFIG_SEED], &MIRROR);
    let mut data = vec![];
    ledger_mirror::MirrorConfig { relayer: relayer.pubkey(), bump }.try_serialize(&mut data).unwrap();
    env.set_raw(config, MIRROR, data);

    let kickoff = START + 48 * HOUR;
    env.register_leg("KXNBAGAME-A", kickoff).unwrap();
    env.register_leg("KXNBATOTAL-B", kickoff).unwrap();
    let c = env.create_cluster(&[0, 1], OutcomeSet::full(4), &PRIOR);
    let (lp, lp_ta) = env.user(5_000 * USDC);
    env.deposit(&c, &lp, &lp_ta, 5_000 * USDC).unwrap();
    env.open(&c).unwrap();
    let (trader, trader_ta) = env.user(1_000 * USDC);
    env.buy(&c, &trader, &trader_ta, OutcomeSet::from_states(&[3]), 400 * USDC).unwrap();

    let ledger = env.legs[0].ledger;
    let market = pda(&[b"exchange", ledger.as_ref()], &MIRROR);
    let x = Exchange {
        market,
        yes_mint: pda(&[b"x-yes", market.as_ref()], &MIRROR),
        no_mint: pda(&[b"x-no", market.as_ref()], &MIRROR),
        reserve: pda(&[b"x-reserve", market.as_ref()], &MIRROR),
    };
    let mut w = World { env, c, relayer, x, lp, lp_ta, trader, trader_ta };
    let open = Instruction {
        program_id: MIRROR,
        accounts: ledger_mirror::accounts::OpenExchange {
            relayer: w.relayer.pubkey(),
            config,
            ledger,
            market,
            usdc_mint: w.env.mint,
            yes_mint: w.x.yes_mint,
            no_mint: w.x.no_mint,
            reserve: w.x.reserve,
            token_program: TOKEN_PROGRAM,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: ledger_mirror::instruction::OpenExchange { spread: 20_000, max_stale: 60 }.data(),
    };
    let relayer = w.relayer.insecure_clone();
    w.env.send(&[open], &[&relayer]).unwrap();
    w.quote(550_000);
    w
}

impl World {
    fn quote(&mut self, yes_price: u32) {
        let config = pda(&[ledger_mirror::CONFIG_SEED], &MIRROR);
        let ix = Instruction {
            program_id: MIRROR,
            accounts: ledger_mirror::accounts::QuoteExchange { relayer: self.relayer.pubkey(), config, market: self.x.market }.to_account_metas(None),
            data: ledger_mirror::instruction::QuoteExchange { yes_price, spread: 20_000 }.data(),
        };
        let r = self.relayer.insecure_clone();
        self.env.send(&[ix], &[&r]).unwrap();
    }

    fn fund(&mut self, amount: u64) {
        let r = self.relayer.insecure_clone();
        let from = self.env.token_account(&r.pubkey(), amount);
        let ix = Instruction {
            program_id: MIRROR,
            accounts: ledger_mirror::accounts::FundExchange {
                funder: r.pubkey(),
                market: self.x.market,
                reserve: self.x.reserve,
                from,
                usdc_mint: self.env.mint,
                token_program: TOKEN_PROGRAM,
            }
            .to_account_metas(None),
            data: ledger_mirror::instruction::FundExchange { amount }.data(),
        };
        self.env.send(&[ix], &[&r]).unwrap();
    }

    fn book_address(&self) -> Pubkey {
        pda(&[HEDGE_SEED, self.c.key.as_ref()], &combo_amm::ID)
    }

    fn hedge_token(&self, side: u8) -> Pubkey {
        let mint = if side == YES { self.x.yes_mint } else { self.x.no_mint };
        pda(&[HEDGE_TOKEN_SEED, self.c.key.as_ref(), mint.as_ref()], &combo_amm::ID)
    }

    fn hedge_as(&mut self, signer: &Keypair, side: u8, usdc_in: u64, min_tokens: u64) -> TxResult {
        let mint = if side == YES { self.x.yes_mint } else { self.x.no_mint };
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::Hedge {
                event_authority: event_authority(),
                program: combo_amm::ID,
                keeper: signer.pubkey(),
                config: self.env.config,
                cluster: self.c.key,
                book: self.book_address(),
                vault: self.c.vault,
                leg: self.env.legs[0].leg,
                ledger: self.env.legs[0].ledger,
                exchange_program: MIRROR,
                market: self.x.market,
                reserve: self.x.reserve,
                outcome_mint: mint,
                hedge_token: self.hedge_token(side),
                mint: self.env.mint,
                token_program: TOKEN_PROGRAM,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: combo_amm::instruction::Hedge { leg_index: 0, side, usdc_in, min_tokens }.data(),
        };
        self.env.send(&[ix], &[signer])
    }

    fn hedge(&mut self, side: u8, usdc_in: u64) -> TxResult {
        let k = self.c.keeper.insecure_clone();
        self.hedge_as(&k, side, usdc_in, 0)
    }

    fn redeem(&mut self, side: u8) -> TxResult {
        let payer = Keypair::new();
        self.env.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
        let mint = if side == YES { self.x.yes_mint } else { self.x.no_mint };
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::RedeemHedge {
                event_authority: event_authority(),
                program: combo_amm::ID,
                payer: payer.pubkey(),
                config: self.env.config,
                cluster: self.c.key,
                book: self.book_address(),
                vault: self.c.vault,
                leg: self.env.legs[0].leg,
                ledger: self.env.legs[0].ledger,
                exchange_program: MIRROR,
                market: self.x.market,
                reserve: self.x.reserve,
                outcome_mint: mint,
                hedge_token: self.hedge_token(side),
                mint: self.env.mint,
                token_program: TOKEN_PROGRAM,
            }
            .to_account_metas(None),
            data: combo_amm::instruction::RedeemHedge { leg_index: 0, side }.data(),
        };
        self.env.send(&[ix], &[&payer])
    }

    fn book(&self) -> HedgeBook {
        self.env.read(&self.book_address())
    }

    fn worst(&self) -> i128 {
        let c = self.env.cluster(&self.c.key);
        c.max_valid_liability() as i128 - c.cash as i128
    }

    /// Close the game with `a` and `b` as the legs' results.
    fn finish(&mut self, a: u8, b: u8) {
        self.env.warp(START + 48 * HOUR);
        self.env.close(&self.c).unwrap();
        self.env.set_ledger(0, a, 1);
        self.env.set_ledger(1, b, 1);
    }
}

const TOKENS_FOR_100: u64 = 175_438_596; // 100 USDC at 57¢

#[test]
fn hedging_nets_the_exposure_and_improves_the_worst_case() {
    let mut w = world();
    w.fund(1_000 * USDC);
    let before = w.env.cluster(&w.c.key);
    let worst_before = w.worst();

    w.hedge(YES, 100 * USDC).unwrap();
    w.env.check_invariants(&w.c);
    let after = w.env.cluster(&w.c.key);
    let book = w.book();
    assert_eq!(book.yes[0], TOKENS_FOR_100);
    assert_eq!(book.spent, 100 * USDC);
    assert_eq!(w.env.balance(&w.hedge_token(YES)), TOKENS_FOR_100);
    assert_eq!(after.cash, before.cash - 100 * USDC);
    // Leg A YES covers states 1 and 3; 0 and 2 are untouched.
    assert_eq!(after.liability[3], before.liability[3] - TOKENS_FOR_100 as i64);
    assert_eq!(after.liability[1], before.liability[1] - TOKENS_FOR_100 as i64);
    assert_eq!(after.liability[0], before.liability[0]);
    assert_eq!(after.liability[2], before.liability[2]);
    assert_eq!(w.worst(), worst_before - (TOKENS_FOR_100 - 100 * USDC) as i128);
    // Prices don't move: a hedge changes the vault's book, not the market.
    assert_eq!(after.lean, before.lean);
}

#[test]
fn the_keeper_cannot_burn_cash_on_hedges_that_dont_help() {
    let mut w = world();
    w.fund(2_000 * USDC);
    // NO on leg A covers states the vault isn't exposed to.
    expect_err(w.hedge(NO, 50 * USDC), "HedgeDoesNotHelp");
    // Over-hedging: past 400 tokens the vault's worst case stops improving.
    expect_err(w.hedge(YES, 400 * USDC), "HedgeDoesNotHelp");
    // Only the cluster's keeper.
    let stranger = Keypair::new();
    w.env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    expect_err(w.hedge_as(&stranger, YES, 50 * USDC, 0), "Unauthorized");
    // Slippage guard.
    let k = w.c.keeper.insecure_clone();
    expect_err(w.hedge_as(&k, YES, 100 * USDC, TOKENS_FOR_100 + 1), "Slippage");
}

#[test]
fn the_exchange_stays_fully_collateralised_and_quotes_go_stale() {
    let mut w = world();
    // Unfunded: 100 USDC in can't back 175 tokens.
    expect_err(w.hedge(YES, 100 * USDC), "Undercollateralised");
    w.fund(1_000 * USDC);
    w.env.warp(START + 61);
    expect_err(w.hedge(YES, 100 * USDC), "StaleQuote");
    w.quote(550_000);
    w.hedge(YES, 100 * USDC).unwrap();
}

#[test]
fn redeemed_before_settlement_the_book_is_as_if_unhedged() {
    let mut w = world();
    w.fund(1_000 * USDC);
    let unhedged = w.env.cluster(&w.c.key);
    w.hedge(YES, 100 * USDC).unwrap();
    w.finish(b'Y', b'Y');
    w.redeem(YES).unwrap();
    let c = w.env.cluster(&w.c.key);
    assert_eq!(c.liability, unhedged.liability);
    assert_eq!(c.cash, unhedged.cash - 100 * USDC + TOKENS_FOR_100);
    assert_eq!(w.book().yes[0], 0);
    assert_eq!(w.book().redeemed, TOKENS_FOR_100);
    w.env.check_invariants(&w.c);

    w.env.resolve(&w.c).unwrap();
    let c = w.env.cluster(&w.c.key);
    assert_eq!(c.status, status::SETTLED);
    assert_eq!(c.reserved, 400 * USDC);
    let (t, ta) = (w.trader.insecure_clone(), w.trader_ta);
    let before = w.env.balance(&ta);
    w.env.claim(&w.c, &t, &ta, OutcomeSet::from_states(&[3])).unwrap();
    assert_eq!(w.env.balance(&ta) - before, 400 * USDC);
    let (lp, lp_ta) = (w.lp.insecure_clone(), w.lp_ta);
    w.env.withdraw_lp(&w.c, &lp, &lp_ta).unwrap();
    assert_eq!(w.env.balance(&w.c.vault), 0);
}

#[test]
fn settling_waits_until_the_hedges_are_redeemed() {
    let mut w = world();
    w.fund(1_000 * USDC);
    w.hedge(YES, 100 * USDC).unwrap();
    // Not while the pool still trades: unbooking mid-game could lock trading.
    expect_err(w.redeem(YES), "WrongStatus");
    w.finish(b'Y', b'Y');
    // Every leg has settled, so the hedge is redeemable; settle only after it is.
    expect_err(w.env.resolve(&w.c), "HedgesOutstanding");
    w.redeem(YES).unwrap();
    w.env.resolve(&w.c).unwrap();
    let c = w.env.cluster(&w.c.key);
    assert_eq!(c.reserved, 400 * USDC);
    let (t, ta) = (w.trader.insecure_clone(), w.trader_ta);
    let before = w.env.balance(&ta);
    w.env.claim(&w.c, &t, &ta, OutcomeSet::from_states(&[3])).unwrap();
    assert_eq!(w.env.balance(&ta) - before, 400 * USDC);
    let (lp, lp_ta) = (w.lp.insecure_clone(), w.lp_ta);
    w.env.withdraw_lp(&w.c, &lp, &lp_ta).unwrap();
    assert_eq!(w.env.balance(&w.c.vault), 0);
}

#[test]
fn after_a_void_nobody_exits_before_the_hedge_pays_back() {
    let mut w = world();
    w.fund(1_000 * USDC);
    w.hedge(YES, 100 * USDC).unwrap();
    // Leg B ends scalar: the pool voids, while leg A's hedge has paid off.
    w.finish(b'Y', b'S');
    w.env.resolve(&w.c).unwrap();
    assert_eq!(w.env.cluster(&w.c.key).status, status::VOIDED);
    let (t, ta) = (w.trader.insecure_clone(), w.trader_ta);
    let (lp, lp_ta) = (w.lp.insecure_clone(), w.lp_ta);
    expect_err(w.env.claim(&w.c, &t, &ta, OutcomeSet::from_states(&[3])), "HedgesOutstanding");
    expect_err(w.env.withdraw_lp(&w.c, &lp, &lp_ta), "HedgesOutstanding");
    w.redeem(YES).unwrap();
    w.env.claim(&w.c, &t, &ta, OutcomeSet::from_states(&[3])).unwrap();
    w.env.withdraw_lp(&w.c, &lp, &lp_ta).unwrap();
    assert_eq!(w.env.balance(&w.c.vault), 0);
}

#[test]
fn the_vault_never_pays_more_than_its_own_price_for_cover() {
    let mut w = world();
    w.fund(2_000 * USDC);
    // The pool prices leg A YES near 58%; an ask of 72¢ is over the 5¢ margin.
    w.quote(700_000);
    expect_err(w.hedge(YES, 50 * USDC), "HedgeTooExpensive");
    w.quote(550_000);
    w.hedge(YES, 50 * USDC).unwrap();
}

#[test]
fn a_losing_hedge_pays_nothing_and_costs_only_what_it_cost() {
    let mut w = world();
    w.fund(1_000 * USDC);
    let unhedged = w.env.cluster(&w.c.key);
    w.hedge(YES, 100 * USDC).unwrap();
    w.finish(b'N', b'Y');
    w.redeem(YES).unwrap();
    let c = w.env.cluster(&w.c.key);
    assert_eq!(c.liability, unhedged.liability);
    assert_eq!(c.cash, unhedged.cash - 100 * USDC);
    assert_eq!(w.book().redeemed, 0);
    w.env.resolve(&w.c).unwrap();
    let c = w.env.cluster(&w.c.key);
    assert_eq!(c.reserved, 0);
    assert_eq!(c.lp_payout_pool, unhedged.cash - 100 * USDC);
    // Nothing left to redeem.
    expect_err(w.redeem(YES), "NothingToClaim");
}

#[test]
fn only_a_vault_can_buy_from_the_exchange() {
    let mut w = world();
    w.fund(1_000 * USDC);
    // A plain wallet with USDC and a YES token account tries to buy directly.
    let (t, ta) = (w.trader.insecure_clone(), w.trader_ta);
    let out = Pubkey::new_unique();
    let mut data = vec![0u8; spl_token_interface::state::Account::LEN];
    spl_token_interface::state::Account {
        mint: w.x.yes_mint,
        owner: t.pubkey(),
        amount: 0,
        delegate: None.into(),
        state: spl_token_interface::state::AccountState::Initialized,
        is_native: None.into(),
        delegated_amount: 0,
        close_authority: None.into(),
    }
    .pack_into_slice(&mut data);
    w.env.set_raw(out, TOKEN_PROGRAM, data);
    let ix = Instruction {
        program_id: MIRROR,
        accounts: ledger_mirror::accounts::BuyOutcome {
            buyer: t.pubkey(),
            market: w.x.market,
            ledger: w.env.legs[0].ledger,
            reserve: w.x.reserve,
            buyer_usdc: ta,
            outcome_mint: w.x.yes_mint,
            buyer_out: out,
            usdc_mint: w.env.mint,
            token_program: TOKEN_PROGRAM,
        }
        .to_account_metas(None),
        data: ledger_mirror::instruction::BuyOutcome { side: YES, usdc_in: 10 * USDC, min_out: 0 }.data(),
    };
    expect_err(w.env.send(&[ix], &[&t]), "NotAVault");
}
