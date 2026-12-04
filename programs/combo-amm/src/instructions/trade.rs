use crate::constants::*;
use crate::error::AmmError;
use crate::events::Traded;
use crate::state::*;
use crate::token_util;
use amm_math::fees::{self, FeeSplit};
use amm_math::lmsr;
use amm_math::{FeeSchedule, OutcomeSet};
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Side {
    Buy,
    Sell,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TradeArgs {
    pub outcome_set: [u64; 4],
    /// sha256 of the outcome set bytes; used as the position seed.
    pub set_hash: [u8; 32],
    pub side: Side,
    /// When true, `quantity` is a USDC amount (LMSR cost before fees);
    /// otherwise it is a number of shares.
    pub by_amount: bool,
    pub quantity: u64,
    /// Buys: most USDC to pay including fees. Sells: least USDC to receive.
    pub limit: u64,
}

#[derive(Accounts)]
#[instruction(args: TradeArgs)]
#[event_cpi]
pub struct Trade<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    #[account(
        init_if_needed,
        payer = trader,
        space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, cluster.key().as_ref(), trader.key().as_ref(), &args.set_hash],
        bump
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(mut, address = cluster.load()?.vault)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = trader)]
    pub trader_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = config.treasury)]
    pub treasury: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Token account of the app that routed this trade, if any.
    #[account(mut, token::mint = mint)]
    pub integrator_token: Option<Box<InterfaceAccount<'info, TokenAccount>>>,
    #[account(address = cluster.load()?.mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

struct Fill {
    shares: i64,
    cost: i64,
    split: FeeSplit,
}

/// Fee and its split for a fill of `shares` at LMSR cost `cost`.
#[allow(clippy::too_many_arguments)]
fn price_fee(
    sched: &FeeSchedule,
    shares: i64,
    cost: i64,
    b: u64,
    debt_after: u64,
    exposure_cap: u64,
    vault_bps: u16,
    integrator_bps: u16,
    has_integrator: bool,
) -> FeeSplit {
    let rate = sched.rate_micro_bps(shares.unsigned_abs(), b, debt_after, exposure_cap);
    let fee = FeeSchedule::fee(rate, cost.unsigned_abs());
    fees::split(fee, vault_bps, integrator_bps, has_integrator)
}

pub fn trade(ctx: Context<Trade>, args: TradeArgs) -> Result<()> {
    require!(outcome_hash(&args.outcome_set) == args.set_hash, AmmError::OutcomeHashMismatch);
    require!(args.quantity > 0, AmmError::TradeTooSmall);
    let now = Clock::get()?.unix_timestamp;
    let set = OutcomeSet(args.outcome_set);
    let has_integrator = ctx.accounts.integrator_token.is_some();
    if let Some(t) = &ctx.accounts.integrator_token {
        // The integrator's cut is for whoever routed the trade, not a rebate.
        require_keys_neq!(t.owner, ctx.accounts.trader.key(), AmmError::SelfReferral);
    }
    let vault_bps = ctx.accounts.config.vault_fee_bps;
    let integrator_bps = ctx.accounts.config.integrator_share_bps;
    let cluster_key = ctx.accounts.cluster.key();
    let held = ctx.accounts.position.shares;

    let mut c = ctx.accounts.cluster.load_mut()?;
    require!(c.status == status::OPEN, AmmError::WrongStatus);
    let live = LiveMarket::for_cluster(&c, ctx.remaining_accounts, &cluster_key)?;
    // In play: past close_time, inside the live window, on a recent price.
    let in_play = now >= c.close_time;
    require!(now < c.trading_end(live.as_ref()), AmmError::TradingClosed);
    if let Some(l) = &live {
        require!(!l.suspended, AmmError::LiveSuspended);
        require!(!in_play || l.is_fresh(now), AmmError::PriceStale);
    }
    let n = c.num_states();
    let valid = c.valid_set();
    require!(
        !set.is_empty() && set.is_subset_of(&valid) && !valid.and_not(&set).is_empty(),
        AmmError::InvalidOutcomeSet
    );

    let b = c.liquidity(now);
    let mut sched = c.params().fees();
    if let (true, Some(l)) = (in_play, &live) {
        sched.base_fee_bps = sched.base_fee_bps.saturating_add(l.live_fee_bps).min(10_000);
        sched.fee_cap_bps = sched.fee_cap_bps.saturating_add(l.live_fee_bps).min(10_000);
    }
    let max_x = (b as u128 * c.max_trade_b_bps as u128 / 10_000) as i64;
    let cash = c.cash;
    let exposure_cap = (cash as u128 * c.exposure_limit_bps as u128 / 10_000) as u64;

    // One pass for the largest liability inside and outside S, and the top lean.
    let mut max_in_set = i64::MIN;
    let mut max_outside = i64::MIN;
    let mut top = i64::MIN;
    for w in 0..n {
        if !valid.contains(w) {
            continue;
        }
        let l = c.liability[w];
        if set.contains(w) {
            max_in_set = max_in_set.max(l);
        } else {
            max_outside = max_outside.max(l);
        }
        top = top.max(c.lean[w]);
    }
    let p = lmsr::set_probability_with_max(&c.base[..n], &c.lean[..n], &valid, &set, top).map_err(AmmError::from)?;

    let mut wants_all = false;
    let fill = match args.side {
        Side::Buy => {
            let mut x = if args.by_amount {
                let budget = i64::try_from(args.quantity).map_err(|_| AmmError::MathOverflow)?;
                let cost_cap = lmsr::trade_cost(p, max_x, b).map_err(AmmError::from)?;
                if budget >= cost_cap {
                    max_x
                } else {
                    lmsr::shares_for_cost(p, budget, b).map_err(AmmError::from)?.unwrap_or(0)
                }
            } else {
                i64::try_from(args.quantity).map_err(|_| AmmError::MathOverflow)?
            };
            x = x.min(max_x);
            // Exposure limit: no state in S may owe more than the cap after the trade.
            let room = exposure_cap as i64 - max_in_set;
            require!(room > 0, AmmError::ExposureLimit);
            let clipped_by_exposure = room < x;
            x = x.min(room);
            require!(x > 0, AmmError::TradeTooSmall);
            let cost = lmsr::trade_cost(p, x, b).map_err(AmmError::from)?;
            // Whatever room is left is too small to trade: say why.
            require!(!clipped_by_exposure || cost as u64 >= c.min_trade, AmmError::ExposureLimit);
            let debt_after = (max_in_set + x).max(0) as u64;
            let split =
                price_fee(&sched, x, cost, b, debt_after, exposure_cap, vault_bps, integrator_bps, has_integrator);
            Fill { shares: x, cost, split }
        }
        Side::Sell => {
            require!(held > 0, AmmError::NothingToSell);
            let held = held as i64;
            let mut s = if args.by_amount {
                let want = i64::try_from(args.quantity).map_err(|_| AmmError::MathOverflow)?;
                match lmsr::shares_for_cost(p, -want, b).map_err(AmmError::from)? {
                    Some(x) => -x,
                    None => held,
                }
            } else {
                i64::try_from(args.quantity).map_err(|_| AmmError::MathOverflow)?
            };
            // Asking for the whole position exempts the sale from the minimum,
            // even when the size cap only lets part of it through, so a big
            // position on a cheap state can always be wound down.
            wants_all = s >= held;
            s = s.min(held).min(max_x);
            require!(s > 0, AmmError::TradeTooSmall);

            // Cash after the sell must still cover every valid state.
            let solvent = |s: i64| -> Result<Option<Fill>> {
                let cost = lmsr::trade_cost(p, -s, b).map_err(AmmError::from)?;
                let split = price_fee(&sched, -s, cost, b, 0, 0, vault_bps, integrator_bps, has_integrator);
                let new_cash = cash as i128 + cost as i128 + split.vault as i128;
                let worst = (max_outside as i128).max(max_in_set as i128 - s as i128);
                Ok(if new_cash >= worst { Some(Fill { shares: -s, cost, split }) } else { None })
            };
            match solvent(s)? {
                Some(f) => f,
                None => {
                    let (mut lo, mut hi) = (0i64, s);
                    let mut best = None;
                    for _ in 0..40 {
                        if hi - lo <= 1 {
                            break;
                        }
                        let mid = lo + (hi - lo) / 2;
                        match solvent(mid)? {
                            Some(f) => {
                                lo = mid;
                                best = Some(f);
                            }
                            None => hi = mid,
                        }
                    }
                    best.ok_or(AmmError::Insolvent)?
                }
            }
        }
    };

    let abs_cost = fill.cost.unsigned_abs();
    let closes_position = fill.shares < 0 && (fill.shares.unsigned_abs() == held || wants_all);
    require!(abs_cost >= c.min_trade || closes_position, AmmError::TradeTooSmall);
    let fee = fill.split.total;
    let (pay_in, pay_out) = match args.side {
        Side::Buy => {
            let total = abs_cost.checked_add(fee).ok_or(AmmError::MathOverflow)?;
            require!(total <= args.limit, AmmError::SlippageExceeded);
            (total, 0)
        }
        Side::Sell => {
            let proceeds = abs_cost.checked_sub(fee).ok_or(AmmError::SlippageExceeded)?;
            require!(proceeds >= args.limit, AmmError::SlippageExceeded);
            (0, proceeds)
        }
    };

    // State updates. Only states in S change, so the new worst case follows
    // from the two maxima without another pass.
    let dl = lmsr::lean_delta(fill.shares, b).map_err(AmmError::from)?;
    for w in 0..n {
        if set.contains(w) {
            c.liability[w] = c.liability[w].checked_add(fill.shares).ok_or(AmmError::MathOverflow)?;
            c.lean[w] = c.lean[w].checked_add(dl).ok_or(AmmError::MathOverflow)?;
        }
    }
    let max_liability = max_outside.max(max_in_set + fill.shares).max(0);
    let new_cash = cash as i128 + fill.cost as i128 + fill.split.vault as i128;
    c.cash = u64::try_from(new_cash).map_err(|_| AmmError::Insolvent)?;
    require!(c.cash as i128 >= max_liability as i128, AmmError::Insolvent);
    c.protocol_fees = c.protocol_fees.saturating_add(fill.split.protocol);
    c.integrator_fees = c.integrator_fees.saturating_add(fill.split.integrator);
    c.volume = c.volume.saturating_add(abs_cost);
    c.trade_count += 1;

    let pos = &mut ctx.accounts.position;
    if pos.owner == Pubkey::default() {
        pos.cluster = cluster_key;
        pos.owner = ctx.accounts.trader.key();
        pos.outcome_set = args.outcome_set;
        pos.bump = ctx.bumps.position;
    }
    let old_refund = pos.refundable();
    pos.shares = (pos.shares as i64 + fill.shares) as u64;
    pos.net_cost = pos.net_cost.checked_add(fill.cost).ok_or(AmmError::MathOverflow)?;
    pos.fees_paid = pos.fees_paid.saturating_add(fee);
    let new_refund = pos.refundable();
    c.refund_liability = (c.refund_liability as i128 + new_refund as i128 - old_refund as i128) as u64;

    let new_cash = c.cash;
    let creator = c.creator;
    let (id_bytes, bump) = c.signer_seeds();
    drop(c);

    // Token movements.
    let a = &ctx.accounts;
    let tp = a.token_program.to_account_info();
    let mint = a.mint.to_account_info();
    let decimals = a.mint.decimals;
    let integrator_info = a.integrator_token.as_ref().map(|t| t.to_account_info());
    match args.side {
        Side::Buy => {
            let user = a.trader.to_account_info();
            let from = a.trader_token.to_account_info();
            let to_vault = pay_in - fill.split.protocol - fill.split.integrator;
            token_util::transfer(&tp, &from, &a.vault.to_account_info(), &mint, &user, to_vault, decimals, None)?;
            token_util::transfer(&tp, &from, &a.treasury.to_account_info(), &mint, &user, fill.split.protocol, decimals, None)?;
            if let Some(i) = &integrator_info {
                token_util::transfer(&tp, &from, i, &mint, &user, fill.split.integrator, decimals, None)?;
            }
        }
        Side::Sell => {
            let seeds: &[&[u8]] = &[CLUSTER_SEED, creator.as_ref(), &id_bytes, &bump];
            let signer = &[seeds];
            let auth = a.cluster.to_account_info();
            let from = a.vault.to_account_info();
            token_util::transfer(&tp, &from, &a.trader_token.to_account_info(), &mint, &auth, pay_out, decimals, Some(signer))?;
            token_util::transfer(&tp, &from, &a.treasury.to_account_info(), &mint, &auth, fill.split.protocol, decimals, Some(signer))?;
            if let Some(i) = &integrator_info {
                token_util::transfer(&tp, &from, i, &mint, &auth, fill.split.integrator, decimals, Some(signer))?;
            }
        }
    }

    emit_cpi!(Traded {
        cluster: cluster_key,
        owner: a.trader.key(),
        position: a.position.key(),
        outcome_set: args.outcome_set,
        shares: fill.shares,
        cost: fill.cost,
        fee,
        fee_vault: fill.split.vault,
        fee_protocol: fill.split.protocol,
        fee_integrator: fill.split.integrator,
        integrator: a.integrator_token.as_ref().map(|t| t.owner),
        price_before: p as u64,
        b,
        cash: new_cash,
        max_liability,
    });
    Ok(())
}
