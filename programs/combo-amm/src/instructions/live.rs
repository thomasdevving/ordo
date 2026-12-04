use crate::constants::*;
use crate::error::AmmError;
use crate::events::LiveUpdated;
use crate::state::*;
use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct SetLiveArgs {
    /// End of the in-play window; between close_time and close_time + MAX_LIVE_SECONDS.
    /// Setting it to close_time (or to now, once past close) ends in-play trading.
    pub live_until: i64,
    pub suspended: bool,
    pub live_fee_bps: u16,
    pub max_stale: u32,
}

#[derive(Accounts)]
#[event_cpi]
pub struct SetLive<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    #[account(
        init_if_needed,
        payer = keeper,
        space = 8 + LiveMarket::INIT_SPACE,
        seeds = [LIVE_SEED, cluster.key().as_ref()],
        bump
    )]
    pub live: Account<'info, LiveMarket>,
    pub system_program: Program<'info, System>,
}

/// The keeper turns in-play trading on before close, then keeps it going:
/// each call also marks the price as fresh, pauses or resumes trading, and can
/// end the window early. It cannot revive a cluster whose trading has ended.
pub fn set_live(ctx: Context<SetLive>, args: SetLiveArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let cluster_key = ctx.accounts.cluster.key();
    let mut c = ctx.accounts.cluster.load_mut()?;
    require_keys_eq!(ctx.accounts.keeper.key(), c.keeper, AmmError::Unauthorized);
    require!(c.status == status::OPEN, AmmError::WrongStatus);

    let live = &mut ctx.accounts.live;
    let first = c.live == 0;
    if first {
        // Going live is decided before kickoff, never after trading stopped.
        require!(now < c.close_time, AmmError::TradingClosed);
        live.cluster = cluster_key;
        live.bump = ctx.bumps.live;
    } else {
        require_keys_eq!(live.cluster, cluster_key, AmmError::LiveAccountMissing);
        require!(now < c.trading_end(Some(live)), AmmError::TradingClosed);
    }

    require!(
        args.live_until >= c.close_time && args.live_until <= c.close_time.saturating_add(MAX_LIVE_SECONDS),
        AmmError::LiveWindowInvalid
    );
    require!(args.live_fee_bps <= MAX_LIVE_FEE_BPS, AmmError::InvalidParameters);
    require!(
        (MIN_STALE_SECONDS..=MAX_STALE_SECONDS).contains(&args.max_stale),
        AmmError::InvalidParameters
    );

    live.live_until = args.live_until;
    live.suspended = args.suspended;
    live.live_fee_bps = args.live_fee_bps;
    live.max_stale = args.max_stale;
    live.fresh_at = now;
    c.live = 1;

    emit_cpi!(LiveUpdated {
        cluster: cluster_key,
        live_until: live.live_until,
        fresh_at: now,
        max_stale: live.max_stale,
        live_fee_bps: live.live_fee_bps,
        suspended: live.suspended,
    });
    Ok(())
}
