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

    pub fn trade(ctx: Context<Trade>, args: TradeArgs) -> Result<()> {
        instructions::trade::trade(ctx, args)
    }
}
