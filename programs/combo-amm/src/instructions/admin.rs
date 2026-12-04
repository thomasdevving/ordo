use crate::constants::*;
use crate::error::AmmError;
use crate::ledger::{self, RESULT_OPEN};
use crate::state::*;
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount};

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub usdc_mint: InterfaceAccount<'info, Mint>,
    #[account(token::mint = usdc_mint)]
    pub treasury: InterfaceAccount<'info, TokenAccount>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::ComboAmm>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ AmmError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitConfigArgs {
    pub admin: Pubkey,
    pub ledger_program: Pubkey,
    pub vault_fee_bps: u16,
    pub integrator_share_bps: u16,
}

pub fn init_config(ctx: Context<InitConfig>, args: InitConfigArgs) -> Result<()> {
    require!(
        args.vault_fee_bps <= 10_000 && args.integrator_share_bps <= 10_000,
        AmmError::InvalidParameters
    );
    let c = &mut ctx.accounts.config;
    c.admin = args.admin;
    c.treasury = ctx.accounts.treasury.key();
    c.usdc_mint = ctx.accounts.usdc_mint.key();
    c.ledger_program = args.ledger_program;
    c.vault_fee_bps = args.vault_fee_bps;
    c.integrator_share_bps = args.integrator_share_bps;
    c.bump = ctx.bumps.config;
    Ok(())
}

#[derive(Accounts)]
pub struct RegisterLeg<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ AmmError::Unauthorized)]
    pub config: Account<'info, Config>,
    #[account(init, payer = admin, space = 8 + Leg::INIT_SPACE, seeds = [LEG_SEED, ledger.key().as_ref()], bump)]
    pub leg: Account<'info, Leg>,
    /// CHECK: checked against the DFlow ledger layout in the handler.
    pub ledger: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct RegisterLegArgs {
    pub yes_mint: Pubkey,
    pub ticker: [u8; 48],
    pub kickoff: i64,
}

pub fn register_leg(ctx: Context<RegisterLeg>, args: RegisterLegArgs) -> Result<()> {
    let view = ledger::read_ledger(&ctx.accounts.ledger.to_account_info(), &ctx.accounts.config.ledger_program)
        .ok_or(AmmError::LedgerLayout)?;
    require_keys_eq!(view.yes_mint, args.yes_mint, AmmError::LedgerLayout);
    require!(view.result == RESULT_OPEN, AmmError::LedgerAlreadySettled);
    require!(args.kickoff > Clock::get()?.unix_timestamp, AmmError::InvalidParameters);

    let leg = &mut ctx.accounts.leg;
    leg.ledger = ctx.accounts.ledger.key();
    leg.yes_mint = args.yes_mint;
    leg.ticker = args.ticker;
    leg.kickoff = args.kickoff;
    leg.bump = ctx.bumps.leg;
    Ok(())
}

#[derive(Accounts)]
#[event_cpi]
pub struct SetAdmin<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ AmmError::Unauthorized)]
    pub config: Account<'info, Config>,
}

/// Hands leg registration to another key (for example an automated lister),
/// so the program's upgrade authority never has to run on a server.
pub fn set_admin(ctx: Context<SetAdmin>, new_admin: Pubkey) -> Result<()> {
    let config = &mut ctx.accounts.config;
    emit_cpi!(crate::events::AdminChanged { old_admin: config.admin, new_admin });
    config.admin = new_admin;
    Ok(())
}
