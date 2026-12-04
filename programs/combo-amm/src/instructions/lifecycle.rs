use crate::constants::*;
use crate::error::AmmError;
use crate::events::*;
use crate::ledger::{self, LegOutcome};
use crate::state::*;
use anchor_lang::prelude::*;

fn trading_over(c: &Cluster, live: Option<&LiveMarket>, now: i64) -> bool {
    c.status == status::CLOSED || (c.status == status::OPEN && now >= c.trading_end(live))
}

fn apply_void(c: &mut Cluster, reason: u8, now: i64) -> (u64, u64) {
    let refund_pool = c.cash.min(c.refund_liability);
    c.refund_pool = refund_pool;
    c.lp_payout_pool = c.cash - refund_pool;
    c.lp_shares_outstanding = c.total_lp_shares;
    c.status = status::VOIDED;
    c.void_reason = reason;
    c.resolved_at = now;
    (refund_pool, c.lp_payout_pool)
}

// -------------------------------------------------------------------------
// close_cluster
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[event_cpi]
pub struct CloseCluster<'info> {
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    // remaining_accounts: [live] when the cluster went live.
}

pub fn close_cluster(ctx: Context<CloseCluster>) -> Result<()> {
    let key = ctx.accounts.cluster.key();
    let mut c = ctx.accounts.cluster.load_mut()?;
    require!(c.status == status::OPEN, AmmError::WrongStatus);
    // A live cluster stays open until its in-play window ends.
    let live = LiveMarket::for_cluster(&c, ctx.remaining_accounts, &key)?;
    require!(Clock::get()?.unix_timestamp >= c.trading_end(live.as_ref()), AmmError::TooEarly);
    c.status = status::CLOSED;
    emit_cpi!(ClusterClosed { cluster: ctx.accounts.cluster.key() });
    Ok(())
}

// -------------------------------------------------------------------------
// resolve_cluster
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[event_cpi]
pub struct ResolveCluster<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    /// CHECK: the cluster's hedge book PDA (may not exist); a cluster can only
    /// settle once its hedges are redeemed.
    #[account(seeds = [HEDGE_SEED, cluster.key().as_ref()], bump)]
    pub book: UncheckedAccount<'info>,
    // remaining_accounts: [leg_0, ledger_0, leg_1, ledger_1, ...] in leg order,
    // then the live account when the cluster went live.
}

enum Verdict {
    Settle(usize),
    Void(u8),
}

pub fn resolve_cluster<'info>(ctx: Context<'info, ResolveCluster<'info>>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let ledger_program = ctx.accounts.config.ledger_program;
    let key = ctx.accounts.cluster.key();
    let mut c = ctx.accounts.cluster.load_mut()?;
    let k = c.num_legs as usize;
    let accs = ctx.remaining_accounts;
    let extra = c.live as usize;
    require!(accs.len() == 2 * k + extra, if extra == 1 && accs.len() == 2 * k { AmmError::LiveAccountMissing } else { AmmError::LegMismatch });
    let live = LiveMarket::for_cluster(&c, &accs[2 * k..], &key)?;
    require!(trading_over(&c, live.as_ref(), now), AmmError::WrongStatus);

    let mut state = 0usize;
    let mut pending = false;
    let mut void: Option<u8> = None;
    for i in 0..k {
        let leg_info = &accs[2 * i];
        let ledger_info = &accs[2 * i + 1];
        // Wrong accounts are an error, not a void, so nobody can void by passing junk.
        require_keys_eq!(leg_info.key(), c.legs[i], AmmError::LegMismatch);
        let leg: Account<Leg> = Account::try_from(leg_info).map_err(|_| AmmError::LegMismatch)?;
        require_keys_eq!(ledger_info.key(), leg.ledger, AmmError::LedgerMismatch);

        let view = match ledger::read_ledger(ledger_info, &ledger_program) {
            Some(v) if v.yes_mint == leg.yes_mint => v,
            _ => {
                void.get_or_insert(void_reason::LAYOUT);
                continue;
            }
        };
        match ledger::classify(&view) {
            LegOutcome::Yes => state |= 1 << i,
            LegOutcome::No => {}
            LegOutcome::Pending => pending = true,
            LegOutcome::Unexpected => {
                void.get_or_insert(void_reason::SCALAR_OR_UNKNOWN);
            }
        }
    }

    let verdict = if let Some(reason) = void {
        Verdict::Void(reason)
    } else if pending {
        require!(now >= c.close_time.saturating_add(RESOLVE_GRACE_SECONDS), AmmError::NotResolved);
        Verdict::Void(void_reason::TIMEOUT)
    } else if !c.valid_set().contains(state) {
        Verdict::Void(void_reason::IMPOSSIBLE_STATE)
    } else {
        Verdict::Settle(state)
    };

    match verdict {
        Verdict::Settle(w) => {
            // Every leg has settled, so every hedge is redeemable: redeem first,
            // so the realized state's liability is gross again and fully reserved.
            require!(HedgeBook::holds_nothing(&ctx.accounts.book.to_account_info())?, AmmError::HedgesOutstanding);
            let reserved = c.liability[w].max(0) as u64;
            // Solvency held after every trade, so cash covers the realized state.
            require!(c.cash >= reserved, AmmError::Insolvent);
            c.reserved = reserved;
            c.lp_payout_pool = c.cash - reserved;
            c.lp_shares_outstanding = c.total_lp_shares;
            c.realized_state = w as u16;
            c.status = status::SETTLED;
            c.resolved_at = now;
            emit_cpi!(ClusterSettled { cluster: key, realized_state: w as u16, reserved, lp_pool: c.lp_payout_pool });
        }
        Verdict::Void(reason) => {
            let (refund_pool, lp_pool) = apply_void(&mut c, reason, now);
            emit_cpi!(ClusterVoided { cluster: key, reason, refund_pool, lp_pool });
        }
    }
    Ok(())
}

// -------------------------------------------------------------------------
// void_cluster
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[event_cpi]
pub struct VoidCluster<'info> {
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
}

pub fn void_cluster(ctx: Context<VoidCluster>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let mut c = ctx.accounts.cluster.load_mut()?;
    let reason = match c.status {
        // Never opened: LPs get their deposits back once the window has passed.
        status::FUNDING => {
            require!(now >= c.close_time, AmmError::TooEarly);
            void_reason::NEVER_OPENED
        }
        // Open and closed clusters void through resolve_cluster, which reads the
        // ledgers first, so a settled game can't be voided by a losing bettor.
        _ => return err!(AmmError::WrongStatus),
    };
    let (refund_pool, lp_pool) = apply_void(&mut c, reason, now);
    emit_cpi!(ClusterVoided { cluster: ctx.accounts.cluster.key(), reason, refund_pool, lp_pool });
    Ok(())
}
