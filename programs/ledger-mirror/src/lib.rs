//! Devnet cannot read mainnet accounts, so for the play-money beta a relayer
//! copies each leg's DFlow ledger bytes into a mirror account owned by this
//! program. The AMM reads the mirror with the same layout checks it applies
//! to DFlow on mainnet. The relayer is trusted and exists only for the beta.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{create_account, CreateAccount};

declare_id!("6wGrPDQSWTPToFXg4fTUTqbbyoQM7J8cojmroqMFoZYk");

pub const CONFIG_SEED: &[u8] = b"mirror-config";
pub const LEDGER_SEED: &[u8] = b"ledger";
pub const LEDGER_LEN: usize = 568;

#[program]
pub mod ledger_mirror {
    use super::*;

    pub fn init_mirror_config(ctx: Context<InitMirrorConfig>, relayer: Pubkey) -> Result<()> {
        ctx.accounts.config.relayer = relayer;
        ctx.accounts.config.bump = ctx.bumps.config;
        Ok(())
    }

    pub fn set_relayer(ctx: Context<SetRelayer>, relayer: Pubkey) -> Result<()> {
        ctx.accounts.config.relayer = relayer;
        Ok(())
    }

    /// Create the 568-byte mirror of `source` (a mainnet DFlow ledger address).
    pub fn create_mirror(ctx: Context<CreateMirror>, source: Pubkey) -> Result<()> {
        let bump = ctx.bumps.mirror;
        let seeds: &[&[u8]] = &[LEDGER_SEED, source.as_ref(), &[bump]];
        let lamports = Rent::get()?.minimum_balance(LEDGER_LEN);
        create_account(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.key(),
                CreateAccount {
                    from: ctx.accounts.relayer.to_account_info(),
                    to: ctx.accounts.mirror.to_account_info(),
                },
                &[seeds],
            ),
            lamports,
            LEDGER_LEN as u64,
            &crate::ID,
        )?;
        emit!(MirrorCreated { source, mirror: ctx.accounts.mirror.key() });
        Ok(())
    }

    /// Overwrite bytes of a mirror with what the relayer read from mainnet.
    pub fn write_mirror(ctx: Context<WriteMirror>, source: Pubkey, offset: u16, bytes: Vec<u8>) -> Result<()> {
        let start = offset as usize;
        let end = start.checked_add(bytes.len()).ok_or(MirrorError::OutOfBounds)?;
        require!(end <= LEDGER_LEN, MirrorError::OutOfBounds);
        let info = ctx.accounts.mirror.to_account_info();
        require_keys_eq!(*info.owner, crate::ID, MirrorError::NotAMirror);
        let mut data = info.try_borrow_mut_data()?;
        require!(data.len() == LEDGER_LEN, MirrorError::NotAMirror);
        data[start..end].copy_from_slice(&bytes);
        emit!(MirrorWritten { source, offset, len: bytes.len() as u16 });
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct MirrorConfig {
    pub relayer: Pubkey,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitMirrorConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = 8 + MirrorConfig::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, MirrorConfig>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::LedgerMirror>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ MirrorError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetRelayer<'info> {
    pub relayer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = relayer @ MirrorError::Unauthorized)]
    pub config: Account<'info, MirrorConfig>,
}

#[derive(Accounts)]
#[instruction(source: Pubkey)]
pub struct CreateMirror<'info> {
    #[account(mut)]
    pub relayer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = relayer @ MirrorError::Unauthorized)]
    pub config: Account<'info, MirrorConfig>,
    /// CHECK: created here as a raw 568-byte account at the PDA for `source`.
    #[account(mut, seeds = [LEDGER_SEED, source.as_ref()], bump)]
    pub mirror: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(source: Pubkey)]
pub struct WriteMirror<'info> {
    pub relayer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = relayer @ MirrorError::Unauthorized)]
    pub config: Account<'info, MirrorConfig>,
    /// CHECK: owner and size are checked in the handler.
    #[account(mut, seeds = [LEDGER_SEED, source.as_ref()], bump)]
    pub mirror: UncheckedAccount<'info>,
}

#[event]
pub struct MirrorCreated {
    pub source: Pubkey,
    pub mirror: Pubkey,
}

#[event]
pub struct MirrorWritten {
    pub source: Pubkey,
    pub offset: u16,
    pub len: u16,
}

#[error_code]
pub enum MirrorError {
    #[msg("Only the relayer may do this")]
    Unauthorized,
    #[msg("Write goes past the end of the ledger")]
    OutOfBounds,
    #[msg("Account is not a ledger mirror")]
    NotAMirror,
}
