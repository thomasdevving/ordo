use crate::constants::*;
use crate::error::AmmError;
use crate::events::*;
use crate::state::*;
use crate::token_util;
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

// -------------------------------------------------------------------------
// create_cluster
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(args: CreateClusterArgs)]
#[event_cpi]
pub struct CreateCluster<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init,
        payer = creator,
        space = Cluster::SPACE,
        seeds = [CLUSTER_SEED, creator.key().as_ref(), &args.id.to_le_bytes()],
        bump
    )]
    pub cluster: AccountLoader<'info, Cluster>,
    #[account(
        init,
        payer = creator,
        seeds = [VAULT_SEED, cluster.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = cluster,
        token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = config.usdc_mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    // remaining_accounts: the cluster's Leg accounts, in leg order.
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateClusterArgs {
    pub id: u64,
    /// Valid-state bitmap; states at or above 2^legs must be clear.
    pub valid: [u64; 4],
    pub keeper: Pubkey,
    pub params: ClusterParams,
    /// Prior p0 starting at state 0. Clusters above 64 states finish it
    /// with update_base before opening.
    pub prior: Vec<u64>,
}

pub fn create_cluster<'info>(ctx: Context<'info, CreateCluster<'info>>, args: CreateClusterArgs) -> Result<()> {
    args.params.validate()?;
    let legs = ctx.remaining_accounts;
    require!(!legs.is_empty() && legs.len() <= MAX_LEGS, AmmError::InvalidLegCount);
    let n = 1usize << legs.len();
    require!(args.prior.len() <= n && args.prior.len() <= MAX_BASE_CHUNK, AmmError::InvalidParameters);

    let valid = amm_math::OutcomeSet(args.valid);
    require!(valid.count() >= 2, AmmError::InvalidParameters);
    require!(valid.is_subset_of(&amm_math::OutcomeSet::full(n)), AmmError::InvalidParameters);

    let now = Clock::get()?.unix_timestamp;
    let mut close_time = i64::MAX;
    let mut leg_keys = [Pubkey::default(); MAX_LEGS];
    for (i, info) in legs.iter().enumerate() {
        require_keys_eq!(*info.owner, crate::ID, AmmError::LegMismatch);
        let leg: Account<Leg> = Account::try_from(info).map_err(|_| AmmError::LegMismatch)?;
        let (expected, _) = Pubkey::find_program_address(&[LEG_SEED, leg.ledger.as_ref()], &crate::ID);
        require_keys_eq!(expected, info.key(), AmmError::LegMismatch);
        for prev in leg_keys.iter().take(i) {
            require_keys_neq!(*prev, info.key(), AmmError::LegMismatch);
        }
        leg_keys[i] = info.key();
        close_time = close_time.min(leg.kickoff);
    }
    require!(close_time > now, AmmError::TradingClosed);

    let mut c = ctx.accounts.cluster.load_init()?;
    c.creator = ctx.accounts.creator.key();
    c.keeper = args.keeper;
    c.mint = ctx.accounts.mint.key();
    c.vault = ctx.accounts.vault.key();
    c.legs = leg_keys;
    c.id = args.id;
    c.valid = args.valid;
    c.base[..args.prior.len()].copy_from_slice(&args.prior);
    c.close_time = close_time;
    c.num_legs = legs.len() as u8;
    c.status = status::FUNDING;
    c.bump = ctx.bumps.cluster;
    c.vault_bump = ctx.bumps.vault;
    c.set_params(&args.params);
    if args.prior.len() == n {
        c.check_base(true)?;
    }

    emit_cpi!(ClusterCreated {
        cluster: ctx.accounts.cluster.key(),
        creator: c.creator,
        id: c.id,
        num_legs: c.num_legs,
        close_time,
    });
    Ok(())
}

// -------------------------------------------------------------------------
// deposit_liquidity
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[event_cpi]
pub struct DepositLiquidity<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + LpPosition::INIT_SPACE,
        seeds = [LP_SEED, cluster.key().as_ref(), owner.key().as_ref()],
        bump
    )]
    pub lp_position: Box<Account<'info, LpPosition>>,
    #[account(mut, address = cluster.load()?.vault)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = cluster.load()?.mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn deposit_liquidity(ctx: Context<DepositLiquidity>, amount: u64) -> Result<()> {
    require!(amount > 0, AmmError::InvalidParameters);
    let cluster_key = ctx.accounts.cluster.key();
    let cash = {
        let mut c = ctx.accounts.cluster.load_mut()?;
        require!(c.status == status::FUNDING, AmmError::WrongStatus);
        require!(Clock::get()?.unix_timestamp < c.close_time, AmmError::TradingClosed);
        c.cash = c.cash.checked_add(amount).ok_or(AmmError::MathOverflow)?;
        c.total_lp_shares = c.total_lp_shares.checked_add(amount).ok_or(AmmError::MathOverflow)?;
        c.cash
    };

    let lp = &mut ctx.accounts.lp_position;
    if lp.owner == Pubkey::default() {
        lp.cluster = cluster_key;
        lp.owner = ctx.accounts.owner.key();
        lp.bump = ctx.bumps.lp_position;
    }
    // Every deposit happens before trading at the same price, so shares are 1:1.
    lp.shares = lp.shares.checked_add(amount).ok_or(AmmError::MathOverflow)?;
    lp.deposited = lp.deposited.checked_add(amount).ok_or(AmmError::MathOverflow)?;

    token_util::transfer(
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.owner_token.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.mint.to_account_info(),
        &ctx.accounts.owner.to_account_info(),
        amount,
        ctx.accounts.mint.decimals,
        None,
    )?;

    emit_cpi!(LiquidityDeposited { cluster: cluster_key, owner: lp.owner, amount, cash });
    Ok(())
}

// -------------------------------------------------------------------------
// open_cluster
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[event_cpi]
pub struct OpenCluster<'info> {
    pub creator: Signer<'info>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
}

pub fn open_cluster(ctx: Context<OpenCluster>) -> Result<()> {
    let mut c = ctx.accounts.cluster.load_mut()?;
    require_keys_eq!(c.creator, ctx.accounts.creator.key(), AmmError::Unauthorized);
    require!(c.status == status::FUNDING, AmmError::WrongStatus);
    require!(c.cash > 0, AmmError::NoLiquidity);
    let now = Clock::get()?.unix_timestamp;
    require!(now < c.close_time, AmmError::TradingClosed);
    c.check_base(true)?;

    c.b0 = amm_math::lmsr::opening_liquidity(c.cash, c.depth_mult, c.p_min_ppm).map_err(AmmError::from)?;
    require!(c.b0 > 0, AmmError::NoLiquidity);
    c.open_time = now;
    c.lp_shares_outstanding = c.total_lp_shares;
    c.status = status::OPEN;

    emit_cpi!(ClusterOpened { cluster: ctx.accounts.cluster.key(), b0: c.b0, cash: c.cash, open_time: now });
    Ok(())
}

// -------------------------------------------------------------------------
// update_base
// -------------------------------------------------------------------------

#[derive(Accounts)]
#[event_cpi]
pub struct UpdateBase<'info> {
    pub authority: Signer<'info>,
    #[account(mut)]
    pub cluster: AccountLoader<'info, Cluster>,
}

/// While funding, the creator or keeper writes the prior in chunks. Once
/// open, only the keeper may post, and each state moves by a bounded ratio.
pub fn update_base(ctx: Context<UpdateBase>, offset: u16, values: Vec<u64>) -> Result<()> {
    let mut c = ctx.accounts.cluster.load_mut()?;
    let signer = ctx.accounts.authority.key();
    let start = offset as usize;
    let end = start.checked_add(values.len()).ok_or(AmmError::InvalidParameters)?;
    require!(!values.is_empty() && values.len() <= MAX_BASE_CHUNK, AmmError::InvalidParameters);
    require!(end <= c.num_states(), AmmError::InvalidParameters);

    match c.status {
        status::FUNDING => {
            require!(signer == c.creator || signer == c.keeper, AmmError::Unauthorized);
            c.base[start..end].copy_from_slice(&values);
        }
        status::OPEN => {
            require_keys_eq!(signer, c.keeper, AmmError::Unauthorized);
            let now = Clock::get()?.unix_timestamp;
            let key = ctx.accounts.cluster.key();
            let live = LiveMarket::for_cluster(&c, ctx.remaining_accounts, &key)?;
            require!(now < c.trading_end(live.as_ref()), AmmError::TradingClosed);
            // A posted price is a fresh price.
            if let Some(mut l) = live {
                l.fresh_at = now;
                l.store(&ctx.remaining_accounts[0])?;
            }
            let r = c.max_base_move_bps as u128;
            for (i, &new) in values.iter().enumerate() {
                let old = c.base[start + i] as u128;
                let new = new as u128;
                // new / old must stay within [1 / (1 + r), 1 + r].
                require!(
                    new * 10_000 <= old * (10_000 + r) && new * (10_000 + r) >= old * 10_000,
                    AmmError::BaseMoveTooLarge
                );
            }
            c.base[start..end].copy_from_slice(&values);
            c.check_base(false)?;
        }
        _ => return err!(AmmError::WrongStatus),
    }

    emit_cpi!(BaseUpdated { cluster: ctx.accounts.cluster.key(), offset, len: values.len() as u16 });
    Ok(())
}
