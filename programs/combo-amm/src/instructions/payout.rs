use crate::constants::*;
use crate::error::AmmError;
use crate::events::*;
use crate::state::*;
use crate::token_util;
use amm_math::OutcomeSet;
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

// -------------------------------------------------------------------------
// claim
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[event_cpi]
pub struct Claim<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    #[account(mut, close = owner, has_one = owner @ AmmError::Unauthorized, constraint = position.cluster == cluster.key() @ AmmError::Unauthorized)]
    pub position: Box<Account<'info, Position>>,
    #[account(mut, address = cluster.load()?.vault)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = cluster.load()?.mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn claim(ctx: Context<Claim>) -> Result<()> {
    let pos = &ctx.accounts.position;
    let (amount, creator, id_bytes, bump) = {
        let mut c = ctx.accounts.cluster.load_mut()?;
        let amount = match c.status {
            status::SETTLED => {
                if OutcomeSet(pos.outcome_set).contains(c.realized_state as usize) {
                    c.reserved = c.reserved.checked_sub(pos.shares).ok_or(AmmError::MathOverflow)?;
                    pos.shares
                } else {
                    0
                }
            }
            status::VOIDED => {
                if c.refund_liability == 0 {
                    0
                } else {
                    (pos.refundable() as u128 * c.refund_pool as u128 / c.refund_liability as u128) as u64
                }
            }
            _ => return err!(AmmError::WrongStatus),
        };
        let (id, bump) = c.signer_seeds();
        (amount, c.creator, id, bump)
    };

    let seeds: &[&[u8]] = &[CLUSTER_SEED, creator.as_ref(), &id_bytes, &bump];
    token_util::transfer(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.owner_token.to_account_info(),
        &ctx.accounts.mint.to_account_info(),
        &ctx.accounts.cluster.to_account_info(),
        amount,
        ctx.accounts.mint.decimals,
        Some(&[seeds]),
    )?;

    emit_cpi!(Claimed {
        cluster: ctx.accounts.cluster.key(),
        owner: pos.owner,
        position: pos.key(),
        amount,
    });
    Ok(())
}

// -------------------------------------------------------------------------
// withdraw_lp
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[event_cpi]
pub struct WithdrawLp<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    #[account(mut, close = owner, has_one = owner @ AmmError::Unauthorized, constraint = lp_position.cluster == cluster.key() @ AmmError::Unauthorized)]
    pub lp_position: Box<Account<'info, LpPosition>>,
    #[account(mut, address = cluster.load()?.vault)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = cluster.load()?.mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn withdraw_lp(ctx: Context<WithdrawLp>) -> Result<()> {
    let shares = ctx.accounts.lp_position.shares;
    let (amount, creator, id_bytes, bump) = {
        let mut c = ctx.accounts.cluster.load_mut()?;
        require!(c.status == status::SETTLED || c.status == status::VOIDED, AmmError::WrongStatus);
        require!(c.lp_shares_outstanding >= shares && shares > 0, AmmError::NothingToClaim);
        // Pro rata of what is left; the last LP out takes any rounding dust.
        let amount = (c.lp_payout_pool as u128 * shares as u128 / c.lp_shares_outstanding as u128) as u64;
        c.lp_payout_pool -= amount;
        c.lp_shares_outstanding -= shares;
        c.cash = c.cash.saturating_sub(amount);
        let (id, bump) = c.signer_seeds();
        (amount, c.creator, id, bump)
    };

    let seeds: &[&[u8]] = &[CLUSTER_SEED, creator.as_ref(), &id_bytes, &bump];
    token_util::transfer(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.owner_token.to_account_info(),
        &ctx.accounts.mint.to_account_info(),
        &ctx.accounts.cluster.to_account_info(),
        amount,
        ctx.accounts.mint.decimals,
        Some(&[seeds]),
    )?;

    emit_cpi!(LiquidityWithdrawn { cluster: ctx.accounts.cluster.key(), owner: ctx.accounts.owner.key(), amount });
    Ok(())
}
