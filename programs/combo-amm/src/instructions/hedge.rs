//! Hedging: the vault buys single-leg YES/NO tokens to cover the outcomes it
//! is most exposed to.
//!
//! Tokens held for leg i's YES pay $1 in every state where leg i is YES, so a
//! hedge of T tokens is booked by lowering the vault's liability by T on those
//! states and lowering cash by what it cost. Every existing check (exposure
//! limit, solvency, settlement) then sees the hedged book as it is, with no
//! new accounts on the trade path. Redeeming reverses the booking once the
//! leg's ledger settles and the tokens have paid out.
//!
//! The keeper places hedges, but it can only ever make the vault's worst case
//! better: a hedge that would leave the worst-case shortfall where it was, or
//! worse, fails. Tokens come from the ledger program's outcome exchange: on
//! devnet that is the mirror program's stand-in for DFlow.

use crate::constants::*;
use crate::error::AmmError;
use crate::events::{HedgePlaced, HedgeRedeemed};
use crate::state::*;
use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};
use amm_math::{lmsr, OutcomeSet};

pub mod side {
    pub const NO: u8 = 0;
    pub const YES: u8 = 1;
}

/// Leg `leg` resolving to `side` covers state `w`.
pub fn covers(w: usize, leg: usize, s: u8) -> bool {
    ((w >> leg) & 1) as u8 == s
}

/// The vault's worst case: the largest liability over valid states, minus cash.
/// Negative means every outcome leaves money over.
pub fn worst_case(c: &Cluster) -> i128 {
    let valid = c.valid_set();
    let mut m = i64::MIN;
    for w in 0..c.num_states() {
        if valid.contains(w) {
            m = m.max(c.liability[w]);
        }
    }
    m as i128 - c.cash as i128
}

/// The pool's own probability that leg `leg` lands on `s`, as Q62.
pub fn side_price(c: &Cluster, leg: usize, s: u8) -> Result<u128> {
    let n = c.num_states();
    let valid = c.valid_set();
    let mut set = OutcomeSet::default();
    let mut top = i64::MIN;
    for w in 0..n {
        if valid.contains(w) {
            top = top.max(c.lean[w]);
            if covers(w, leg, s) {
                set.insert(w);
            }
        }
    }
    if set.is_empty() {
        return Ok(0);
    }
    Ok(lmsr::set_probability_with_max(&c.base[..n], &c.lean[..n], &valid, &set, top).map_err(AmmError::from)?)
}

/// Probabilities from `lmsr::set_probability*` are Q62.
const P_ONE: u128 = 1 << 62;

/// Whether `usdc_in` for `tokens` is within the tolerance of `price` (Q62).
pub fn fair_cost(usdc_in: u64, tokens: u64, price: u128) -> bool {
    let tolerance = P_ONE * HEDGE_PRICE_TOLERANCE_BPS as u128 / 10_000;
    let ceiling = price.saturating_add(tolerance).min(P_ONE);
    match (usdc_in as u128).checked_mul(P_ONE) {
        Some(paid) => (tokens as u128).checked_mul(ceiling).map_or(true, |have| have >= paid),
        None => false,
    }
}

/// Book `tokens` of leg `leg` / `side` against the liability vector (negative to unbook).
pub fn book_tokens(c: &mut Cluster, leg: usize, s: u8, tokens: i64) {
    for w in 0..c.num_states() {
        if covers(w, leg, s) {
            c.liability[w] -= tokens;
        }
    }
}

fn discriminator(name: &str) -> [u8; 8] {
    let h = solana_sha256_hasher::hash(format!("global:{name}").as_bytes());
    h.to_bytes()[..8].try_into().unwrap()
}

#[derive(Accounts)]
#[event_cpi]
#[instruction(leg_index: u8, side: u8)]
pub struct Hedge<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    #[account(init_if_needed, payer = keeper, space = 8 + HedgeBook::INIT_SPACE, seeds = [HEDGE_SEED, cluster.key().as_ref()], bump)]
    pub book: Box<Account<'info, HedgeBook>>,
    #[account(mut, address = cluster.load()?.vault)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub leg: Box<Account<'info, Leg>>,
    /// CHECK: the leg's ledger; the exchange ties its market to it.
    #[account(address = leg.ledger @ AmmError::LedgerMismatch)]
    pub ledger: UncheckedAccount<'info>,
    /// CHECK: the ledger program from config, which also runs the outcome exchange.
    #[account(address = config.ledger_program @ AmmError::LedgerMismatch)]
    pub exchange_program: UncheckedAccount<'info>,
    /// CHECK: the exchange checks it belongs to `ledger`.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: the exchange checks it is the market's reserve.
    #[account(mut)]
    pub reserve: UncheckedAccount<'info>,
    #[account(mut)]
    pub outcome_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed,
        payer = keeper,
        seeds = [HEDGE_TOKEN_SEED, cluster.key().as_ref(), outcome_mint.key().as_ref()],
        bump,
        token::mint = outcome_mint,
        token::authority = cluster,
        token::token_program = token_program
    )]
    pub hedge_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = cluster.load()?.mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn hedge(ctx: Context<Hedge>, leg_index: u8, s: u8, usdc_in: u64, min_tokens: u64) -> Result<()> {
    require!(s == side::YES || s == side::NO, AmmError::InvalidParameters);
    require!(usdc_in > 0, AmmError::InvalidParameters);
    let cluster_key = ctx.accounts.cluster.key();
    let (seeds_creator, id_bytes, bump, before_worst) = {
        let c = ctx.accounts.cluster.load()?;
        require_keys_eq!(ctx.accounts.keeper.key(), c.keeper, AmmError::Unauthorized);
        require!(c.status == status::OPEN, AmmError::WrongStatus);
        require!((leg_index as usize) < c.num_legs as usize, AmmError::LegMismatch);
        require_keys_eq!(ctx.accounts.leg.key(), c.legs[leg_index as usize], AmmError::LegMismatch);
        require!(c.cash >= usdc_in, AmmError::NoLiquidity);
        let (id, bump) = c.signer_seeds();
        (c.creator, id, bump, worst_case(&c))
    };
    // Tokens are booked 1:1 against USDC liability, so they must share its units.
    require!(ctx.accounts.outcome_mint.decimals == ctx.accounts.mint.decimals, AmmError::BadTokenAccount);
    let vault_before = ctx.accounts.vault.amount;
    let book = &mut ctx.accounts.book;
    if book.cluster == Pubkey::default() {
        book.cluster = cluster_key;
        book.bump = ctx.bumps.book;
    }

    // Buy from the exchange with the vault's USDC; the cluster PDA signs.
    let held_before = ctx.accounts.hedge_token.amount;
    let a = &ctx.accounts;
    let mut data = discriminator("buy_outcome").to_vec();
    data.push(s);
    data.extend_from_slice(&usdc_in.to_le_bytes());
    data.extend_from_slice(&min_tokens.to_le_bytes());
    let ix = Instruction {
        program_id: a.exchange_program.key(),
        accounts: vec![
            AccountMeta::new_readonly(cluster_key, true),
            AccountMeta::new(a.market.key(), false),
            AccountMeta::new_readonly(a.ledger.key(), false),
            AccountMeta::new(a.reserve.key(), false),
            AccountMeta::new(a.vault.key(), false),
            AccountMeta::new(a.outcome_mint.key(), false),
            AccountMeta::new(a.hedge_token.key(), false),
            AccountMeta::new_readonly(a.mint.key(), false),
            AccountMeta::new_readonly(a.token_program.key(), false),
        ],
        data,
    };
    let signer: &[&[u8]] = &[CLUSTER_SEED, seeds_creator.as_ref(), &id_bytes, &bump];
    invoke_signed(
        &ix,
        &[
            a.cluster.to_account_info(),
            a.market.to_account_info(),
            a.ledger.to_account_info(),
            a.reserve.to_account_info(),
            a.vault.to_account_info(),
            a.outcome_mint.to_account_info(),
            a.hedge_token.to_account_info(),
            a.mint.to_account_info(),
            a.token_program.to_account_info(),
            a.exchange_program.to_account_info(),
        ],
        &[signer],
    )?;
    ctx.accounts.hedge_token.reload()?;
    ctx.accounts.vault.reload()?;
    let got = ctx.accounts.hedge_token.amount.checked_sub(held_before).ok_or(AmmError::MathOverflow)?;
    require!(got >= min_tokens && got > 0, AmmError::SlippageExceeded);
    require!(got <= i64::MAX as u64, AmmError::MathOverflow);
    // What actually left the vault, not what was asked for.
    let spent = vault_before.checked_sub(ctx.accounts.vault.amount).ok_or(AmmError::MathOverflow)?;

    let mut c = ctx.accounts.cluster.load_mut()?;
    require!(c.cash >= spent, AmmError::NoLiquidity);
    // Never pay more for cover than the pool's own price for that pick, plus a margin.
    require!(fair_cost(spent, got, side_price(&c, leg_index as usize, s)?), AmmError::HedgeTooExpensive);
    c.cash -= spent;
    book_tokens(&mut c, leg_index as usize, s, got as i64);
    let after_worst = worst_case(&c);
    // Only hedges that make the worst outcome better; a keeper can't drain the vault this way.
    require!(after_worst < before_worst, AmmError::HedgeDoesNotHelp);
    require!(c.cash as i128 >= c.max_valid_liability() as i128, AmmError::Insolvent);

    let book = &mut ctx.accounts.book;
    let held = if s == side::YES { &mut book.yes } else { &mut book.no };
    held[leg_index as usize] = held[leg_index as usize].checked_add(got).ok_or(AmmError::MathOverflow)?;
    book.spent = book.spent.checked_add(spent).ok_or(AmmError::MathOverflow)?;

    emit_cpi!(HedgePlaced {
        cluster: cluster_key,
        leg: leg_index,
        side: s,
        usdc_in: spent,
        tokens: got,
        worst_before: before_worst.clamp(i64::MIN as i128, i64::MAX as i128) as i64,
        worst_after: after_worst.clamp(i64::MIN as i128, i64::MAX as i128) as i64,
    });
    Ok(())
}

#[derive(Accounts)]
#[event_cpi]
#[instruction(leg_index: u8, side: u8)]
pub struct RedeemHedge<'info> {
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    #[account(mut, seeds = [HEDGE_SEED, cluster.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, HedgeBook>>,
    #[account(mut, address = cluster.load()?.vault)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub leg: Box<Account<'info, Leg>>,
    /// CHECK: the leg's ledger; the exchange reads its result.
    #[account(address = leg.ledger @ AmmError::LedgerMismatch)]
    pub ledger: UncheckedAccount<'info>,
    /// CHECK: the ledger program from config.
    #[account(address = config.ledger_program @ AmmError::LedgerMismatch)]
    pub exchange_program: UncheckedAccount<'info>,
    /// CHECK: the exchange checks it belongs to `ledger`.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: the exchange checks it is the market's reserve.
    #[account(mut)]
    pub reserve: UncheckedAccount<'info>,
    #[account(mut)]
    pub outcome_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [HEDGE_TOKEN_SEED, cluster.key().as_ref(), outcome_mint.key().as_ref()], bump)]
    pub hedge_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = cluster.load()?.mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Anyone may redeem a hedge once its leg has settled and the pool has stopped
/// trading (redeeming mid-game would put liability back on outcomes the result
/// already ruled out, which can lock trading). The payout goes back where the
/// hedge's cost came from: cash before settlement, the refund and LP pools
/// after a void. A pool can't settle with hedges outstanding.
pub fn redeem_hedge(ctx: Context<RedeemHedge>, leg_index: u8, s: u8) -> Result<()> {
    require!(s == side::YES || s == side::NO, AmmError::InvalidParameters);
    let cluster_key = ctx.accounts.cluster.key();
    let li = leg_index as usize;
    let (creator, id_bytes, bump) = {
        let c = ctx.accounts.cluster.load()?;
        require!(c.status != status::OPEN && c.status != status::FUNDING, AmmError::WrongStatus);
        require!(li < c.num_legs as usize, AmmError::LegMismatch);
        require_keys_eq!(ctx.accounts.leg.key(), c.legs[li], AmmError::LegMismatch);
        let (id, bump) = c.signer_seeds();
        (c.creator, id, bump)
    };
    let amount = if s == side::YES { ctx.accounts.book.yes[li] } else { ctx.accounts.book.no[li] };
    require!(amount > 0, AmmError::NothingToClaim);
    require!(ctx.accounts.hedge_token.amount >= amount, AmmError::BadTokenAccount);

    let cash_before = ctx.accounts.vault.amount;
    let a = &ctx.accounts;
    let mut data = discriminator("redeem_outcome").to_vec();
    data.push(s);
    data.extend_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: a.exchange_program.key(),
        accounts: vec![
            AccountMeta::new_readonly(cluster_key, true),
            AccountMeta::new(a.market.key(), false),
            AccountMeta::new_readonly(a.ledger.key(), false),
            AccountMeta::new(a.reserve.key(), false),
            AccountMeta::new(a.hedge_token.key(), false),
            AccountMeta::new(a.outcome_mint.key(), false),
            AccountMeta::new(a.vault.key(), false),
            AccountMeta::new_readonly(a.mint.key(), false),
            AccountMeta::new_readonly(a.token_program.key(), false),
        ],
        data,
    };
    let signer: &[&[u8]] = &[CLUSTER_SEED, creator.as_ref(), &id_bytes, &bump];
    invoke_signed(
        &ix,
        &[
            a.cluster.to_account_info(),
            a.market.to_account_info(),
            a.ledger.to_account_info(),
            a.reserve.to_account_info(),
            a.hedge_token.to_account_info(),
            a.outcome_mint.to_account_info(),
            a.vault.to_account_info(),
            a.mint.to_account_info(),
            a.token_program.to_account_info(),
            a.exchange_program.to_account_info(),
        ],
        &[signer],
    )?;
    ctx.accounts.vault.reload()?;
    let paid = ctx.accounts.vault.amount.checked_sub(cash_before).ok_or(AmmError::MathOverflow)?;

    let mut c = ctx.accounts.cluster.load_mut()?;
    apply_redeem(&mut c, li, s, amount, paid)?;
    let book = &mut ctx.accounts.book;
    if s == side::YES {
        book.yes[li] = 0;
    } else {
        book.no[li] = 0;
    }
    book.redeemed = book.redeemed.checked_add(paid).ok_or(AmmError::MathOverflow)?;
    emit_cpi!(HedgeRedeemed { cluster: cluster_key, leg: leg_index, side: s, tokens: amount, paid });
    Ok(())
}

/// Unbook a redeemed hedge and put its payout where it belongs.
pub fn apply_redeem(c: &mut Cluster, leg: usize, s: u8, tokens: u64, paid: u64) -> Result<()> {
    require!(tokens <= i64::MAX as u64, AmmError::MathOverflow);
    c.cash = c.cash.checked_add(paid).ok_or(AmmError::MathOverflow)?;
    match c.status {
        status::SETTLED => {
            // Winners are owed the gross liability of the realized state; the hedge had netted part of it.
            let w = c.realized_state as usize;
            let old = c.liability[w].max(0) as u64;
            book_tokens(c, leg, s, -(tokens as i64));
            let new = c.liability[w].max(0) as u64;
            let owed = new.saturating_sub(old).min(paid);
            c.reserved = c.reserved.checked_add(owed).ok_or(AmmError::MathOverflow)?;
            c.lp_payout_pool = c.lp_payout_pool.checked_add(paid - owed).ok_or(AmmError::MathOverflow)?;
        }
        status::VOIDED => {
            book_tokens(c, leg, s, -(tokens as i64));
            let room = c.refund_liability.saturating_sub(c.refund_pool);
            let to_refunds = room.min(paid);
            c.refund_pool += to_refunds;
            c.lp_payout_pool = c.lp_payout_pool.checked_add(paid - to_refunds).ok_or(AmmError::MathOverflow)?;
        }
        _ => book_tokens(c, leg, s, -(tokens as i64)),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cover_costs_at_most_the_pool_price_plus_the_margin() {
        let half = P_ONE / 2;
        // 100 tokens at 55¢ against a 50% pool price: within 5¢.
        assert!(fair_cost(54, 100, half));
        assert!(fair_cost(5_499_000, 10_000_000, half));
        // 56¢ is over it.
        assert!(!fair_cost(5_600_000, 10_000_000, half));
        // Never above $1 a token, whatever the pool says.
        assert!(!fair_cost(1_000_001, 1_000_000, P_ONE));
    }
}
