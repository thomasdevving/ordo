//! Combinatorial prediction AMM.
//!
//! Prices every combination of up to 8 related Kalshi yes/no markets from one
//! joint probability table per cluster, backs each cluster with one USDC vault,
//! and settles by reading DFlow's onchain market ledgers.

use anchor_lang::prelude::*;

pub mod constants;
pub mod error;
pub mod events;
pub mod instructions;
pub mod ledger;
pub mod state;
pub mod token_util;

use instructions::*;

declare_id!("3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD");

#[program]
pub mod combo_amm {
    use super::*;

    pub fn init_config(ctx: Context<InitConfig>, args: InitConfigArgs) -> Result<()> {
        instructions::admin::init_config(ctx, args)
    }

    pub fn register_leg(ctx: Context<RegisterLeg>, args: RegisterLegArgs) -> Result<()> {
        instructions::admin::register_leg(ctx, args)
    }

    pub fn set_admin(ctx: Context<SetAdmin>, new_admin: Pubkey) -> Result<()> {
        instructions::admin::set_admin(ctx, new_admin)
    }

    pub fn create_cluster<'info>(
        ctx: Context<'info, CreateCluster<'info>>,
        args: CreateClusterArgs,
    ) -> Result<()> {
        instructions::cluster::create_cluster(ctx, args)
    }

    pub fn deposit_liquidity(ctx: Context<DepositLiquidity>, amount: u64) -> Result<()> {
        instructions::cluster::deposit_liquidity(ctx, amount)
    }

    pub fn open_cluster(ctx: Context<OpenCluster>) -> Result<()> {
        instructions::cluster::open_cluster(ctx)
    }

    pub fn update_base(ctx: Context<UpdateBase>, offset: u16, values: Vec<u64>) -> Result<()> {
        instructions::cluster::update_base(ctx, offset, values)
    }

    pub fn set_live(ctx: Context<SetLive>, args: SetLiveArgs) -> Result<()> {
        instructions::live::set_live(ctx, args)
    }

    pub fn trade(ctx: Context<Trade>, args: TradeArgs) -> Result<()> {
        instructions::trade::trade(ctx, args)
    }

    pub fn close_cluster(ctx: Context<CloseCluster>) -> Result<()> {
        instructions::lifecycle::close_cluster(ctx)
    }

    pub fn resolve_cluster<'info>(ctx: Context<'info, ResolveCluster<'info>>) -> Result<()> {
        instructions::lifecycle::resolve_cluster(ctx)
    }

    pub fn void_cluster(ctx: Context<VoidCluster>) -> Result<()> {
        instructions::lifecycle::void_cluster(ctx)
    }

    /// Keeper buys single-leg outcome tokens with vault cash; must improve the worst case.
    pub fn hedge(ctx: Context<Hedge>, leg_index: u8, side: u8, usdc_in: u64, min_tokens: u64) -> Result<()> {
        instructions::hedge::hedge(ctx, leg_index, side, usdc_in, min_tokens)
    }

    /// Anyone redeems a hedge after its leg settles.
    pub fn redeem_hedge(ctx: Context<RedeemHedge>, leg_index: u8, side: u8) -> Result<()> {
        instructions::hedge::redeem_hedge(ctx, leg_index, side)
    }

    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        instructions::payout::claim(ctx)
    }

    pub fn withdraw_lp(ctx: Context<WithdrawLp>) -> Result<()> {
        instructions::payout::withdraw_lp(ctx)
    }
}
