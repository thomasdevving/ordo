//! Devnet stand-in for DFlow's outcome-token trading.
//!
//! On mainnet the AMM's vault would hedge by buying single-leg YES/NO tokens on
//! DFlow. Devnet has no DFlow, so this module sells the same kind of token
//! against each mirrored ledger: the relayer quotes Kalshi's YES price, buyers
//! pay that price plus a spread, and tokens redeem for $1 (or nothing) once the
//! ledger settles. A scalar result pays half on each side.
//!
//! The exchange is fully collateralised: every sale must leave the reserve
//! able to pay the larger of all YES or all NO tokens outstanding, so its
//! tokens are always worth what they claim. The relayer funds the reserve.
//!
//! Only combo-amm vaults can buy, through its `hedge` instruction: the buyer
//! must be a combo-amm Cluster account, which can only sign through that
//! program. Nobody else can buy tokens on a result that is already public
//! (during a challenge window, or after a price leg's settle time) and drain
//! the reserve's spare collateral.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Burn, Mint, MintTo, TokenAccount, TokenInterface, TransferChecked};

use crate::{MirrorConfig, MirrorError, CONFIG_SEED, LEDGER_LEN, RESULT_OFFSET, SETTLED_FLAG_OFFSET};

pub const EXCHANGE_SEED: &[u8] = b"exchange";
pub const YES_SEED: &[u8] = b"x-yes";
pub const NO_SEED: &[u8] = b"x-no";
pub const RESERVE_SEED: &[u8] = b"x-reserve";

/// Prices are in millionths of $1; a token pays 1_000_000 at most.
pub const ONE: u64 = 1_000_000;
/// No side ever sells below 1¢ or above 99¢.
pub const MIN_PRICE: u64 = 10_000;
pub const MAX_PRICE: u64 = 990_000;
pub const MAX_SPREAD: u32 = 100_000;

/// The combo-amm program; its Cluster accounts are the only buyers.
pub const COMBO_AMM: Pubkey = pubkey!("3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD");
/// sha256("account:Cluster")[..8]
pub const CLUSTER_DISC: [u8; 8] = [236, 225, 118, 228, 173, 106, 18, 60];

/// Whether `info` is a combo-amm Cluster. Only combo-amm writes that
/// discriminator, and only into accounts it creates at its own PDAs, so such
/// an account can sign only through combo-amm.
pub fn is_cluster(info: &AccountInfo) -> bool {
    info.owner == &COMBO_AMM && info.try_borrow_data().map(|d| d.len() > 8 && d[..8] == CLUSTER_DISC).unwrap_or(false)
}

pub mod side {
    pub const NO: u8 = 0;
    pub const YES: u8 = 1;
}

#[account]
#[derive(InitSpace)]
pub struct ExchangeMarket {
    pub ledger: Pubkey,
    pub usdc_mint: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub reserve: Pubkey,
    /// YES mid in millionths, as last quoted.
    pub yes_price: u32,
    /// Added to the side bought.
    pub spread: u32,
    pub quoted_at: i64,
    /// A buy fails once the quote is older than this.
    pub max_stale: u32,
    pub sold_yes: u64,
    pub sold_no: u64,
    pub bump: u8,
}

impl ExchangeMarket {
    /// What the reserve must hold: the bigger of the two sides' full payouts.
    pub fn obligation(&self) -> u64 {
        self.sold_yes.max(self.sold_no)
    }

    /// Price of one token of `side`, spread included.
    pub fn ask(&self, s: u8) -> u64 {
        let mid = if s == side::YES { self.yes_price as u64 } else { ONE - self.yes_price as u64 };
        (mid + self.spread as u64).clamp(MIN_PRICE, MAX_PRICE)
    }
}

/// What one token of `s` pays once the ledger settles; None while it is open.
pub fn payout_per_token(ledger: &[u8], s: u8) -> Option<u64> {
    if ledger.len() != LEDGER_LEN || ledger[SETTLED_FLAG_OFFSET] == 0 {
        return None;
    }
    Some(match (ledger[RESULT_OFFSET], s) {
        (b'Y', side::YES) | (b'N', side::NO) => ONE,
        (b'Y', _) | (b'N', _) => 0,
        // Scalar or anything else: half each, so a full set still redeems for $1.
        _ => ONE / 2,
    })
}

/// Tokens bought for `usdc_in` at `price` (both 6 decimals).
pub fn tokens_for(usdc_in: u64, price: u64) -> Option<u64> {
    u64::try_from(usdc_in as u128 * ONE as u128 / price as u128).ok()
}

pub fn open_exchange(ctx: Context<OpenExchange>, spread: u32, max_stale: u32) -> Result<()> {
    require!(spread <= MAX_SPREAD && max_stale > 0, MirrorError::BadQuote);
    require!(ctx.accounts.ledger.owner == &crate::ID && ctx.accounts.ledger.data_len() == LEDGER_LEN, MirrorError::NotAMirror);
    let m = &mut ctx.accounts.market;
    m.ledger = ctx.accounts.ledger.key();
    m.usdc_mint = ctx.accounts.usdc_mint.key();
    m.yes_mint = ctx.accounts.yes_mint.key();
    m.no_mint = ctx.accounts.no_mint.key();
    m.reserve = ctx.accounts.reserve.key();
    m.yes_price = (ONE / 2) as u32;
    m.spread = spread;
    m.quoted_at = 0;
    m.max_stale = max_stale;
    m.bump = ctx.bumps.market;
    Ok(())
}

pub fn quote_exchange(ctx: Context<QuoteExchange>, yes_price: u32, spread: u32) -> Result<()> {
    require!((yes_price as u64) < ONE && yes_price > 0 && spread <= MAX_SPREAD, MirrorError::BadQuote);
    let m = &mut ctx.accounts.market;
    m.yes_price = yes_price;
    m.spread = spread;
    m.quoted_at = Clock::get()?.unix_timestamp;
    emit!(ExchangeQuoted { market: m.key(), yes_price, spread });
    Ok(())
}

pub fn fund_exchange(ctx: Context<FundExchange>, amount: u64) -> Result<()> {
    let a = &ctx.accounts;
    token_interface::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked { from: a.from.to_account_info(), mint: a.usdc_mint.to_account_info(), to: a.reserve.to_account_info(), authority: a.funder.to_account_info() },
        ),
        amount,
        a.usdc_mint.decimals,
    )
}

pub fn withdraw_exchange(ctx: Context<WithdrawExchange>, amount: u64) -> Result<()> {
    let a = &ctx.accounts;
    let m = &a.market;
    require!(a.reserve.amount.saturating_sub(amount) >= m.obligation(), MirrorError::Undercollateralised);
    let ledger = m.ledger;
    let seeds: &[&[u8]] = &[EXCHANGE_SEED, ledger.as_ref(), &[m.bump]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            a.token_program.key(),
            TransferChecked { from: a.reserve.to_account_info(), mint: a.usdc_mint.to_account_info(), to: a.to.to_account_info(), authority: a.market.to_account_info() },
            &[seeds],
        ),
        amount,
        a.usdc_mint.decimals,
    )
}

pub fn buy_outcome(ctx: Context<BuyOutcome>, s: u8, usdc_in: u64, min_out: u64) -> Result<()> {
    require!(s == side::YES || s == side::NO, MirrorError::BadSide);
    let now = Clock::get()?.unix_timestamp;
    let a = &ctx.accounts;
    require!(is_cluster(&a.buyer.to_account_info()), MirrorError::NotAVault);
    require!(payout_per_token(&a.ledger.try_borrow_data()?, s).is_none(), MirrorError::AlreadySettled);
    let m = &a.market;
    require!(m.quoted_at > 0 && now - m.quoted_at <= m.max_stale as i64, MirrorError::StaleQuote);
    let want_mint = if s == side::YES { m.yes_mint } else { m.no_mint };
    require_keys_eq!(a.outcome_mint.key(), want_mint, MirrorError::BadSide);
    let price = m.ask(s);
    let out = tokens_for(usdc_in, price).ok_or(MirrorError::Undercollateralised)?;
    require!(out > 0 && out >= min_out, MirrorError::Slippage);

    token_interface::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked { from: a.buyer_usdc.to_account_info(), mint: a.usdc_mint.to_account_info(), to: a.reserve.to_account_info(), authority: a.buyer.to_account_info() },
        ),
        usdc_in,
        a.usdc_mint.decimals,
    )?;
    let ledger = m.ledger;
    let seeds: &[&[u8]] = &[EXCHANGE_SEED, ledger.as_ref(), &[m.bump]];
    token_interface::mint_to(
        CpiContext::new_with_signer(
            a.token_program.key(),
            MintTo { mint: a.outcome_mint.to_account_info(), to: a.buyer_out.to_account_info(), authority: a.market.to_account_info() },
            &[seeds],
        ),
        out,
    )?;

    let reserve_after = a.reserve.amount.checked_add(usdc_in).ok_or(MirrorError::Undercollateralised)?;
    let m = &mut ctx.accounts.market;
    let sold = if s == side::YES { &mut m.sold_yes } else { &mut m.sold_no };
    *sold = sold.checked_add(out).ok_or(MirrorError::Undercollateralised)?;
    require!(reserve_after >= m.obligation(), MirrorError::Undercollateralised);
    emit!(OutcomeBought { market: m.key(), side: s, usdc_in, tokens: out, price });
    Ok(())
}

pub fn redeem_outcome(ctx: Context<RedeemOutcome>, s: u8, amount: u64) -> Result<()> {
    require!(s == side::YES || s == side::NO, MirrorError::BadSide);
    let a = &ctx.accounts;
    let per = payout_per_token(&a.ledger.try_borrow_data()?, s).ok_or(MirrorError::NotSettled)?;
    let m = &a.market;
    let want_mint = if s == side::YES { m.yes_mint } else { m.no_mint };
    require_keys_eq!(a.outcome_mint.key(), want_mint, MirrorError::BadSide);
    token_interface::burn(
        CpiContext::new(
            a.token_program.key(),
            Burn { mint: a.outcome_mint.to_account_info(), from: a.holder_out.to_account_info(), authority: a.holder.to_account_info() },
        ),
        amount,
    )?;
    let paid = (amount as u128 * per as u128 / ONE as u128) as u64;
    if paid > 0 {
        let ledger = m.ledger;
        let seeds: &[&[u8]] = &[EXCHANGE_SEED, ledger.as_ref(), &[m.bump]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                a.token_program.key(),
                TransferChecked { from: a.reserve.to_account_info(), mint: a.usdc_mint.to_account_info(), to: a.holder_usdc.to_account_info(), authority: a.market.to_account_info() },
                &[seeds],
            ),
            paid,
            a.usdc_mint.decimals,
        )?;
    }
    let m = &mut ctx.accounts.market;
    if s == side::YES {
        m.sold_yes = m.sold_yes.saturating_sub(amount);
    } else {
        m.sold_no = m.sold_no.saturating_sub(amount);
    }
    emit!(OutcomeRedeemed { market: m.key(), side: s, tokens: amount, paid });
    Ok(())
}

#[derive(Accounts)]
pub struct OpenExchange<'info> {
    #[account(mut)]
    pub relayer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = relayer @ MirrorError::Unauthorized)]
    pub config: Account<'info, MirrorConfig>,
    /// CHECK: a mirror ledger of this program; owner and size checked in the handler.
    pub ledger: UncheckedAccount<'info>,
    #[account(init, payer = relayer, space = 8 + ExchangeMarket::INIT_SPACE, seeds = [EXCHANGE_SEED, ledger.key().as_ref()], bump)]
    pub market: Account<'info, ExchangeMarket>,
    pub usdc_mint: InterfaceAccount<'info, Mint>,
    #[account(init, payer = relayer, seeds = [YES_SEED, market.key().as_ref()], bump, mint::decimals = usdc_mint.decimals, mint::authority = market, mint::token_program = token_program)]
    pub yes_mint: InterfaceAccount<'info, Mint>,
    #[account(init, payer = relayer, seeds = [NO_SEED, market.key().as_ref()], bump, mint::decimals = usdc_mint.decimals, mint::authority = market, mint::token_program = token_program)]
    pub no_mint: InterfaceAccount<'info, Mint>,
    #[account(init, payer = relayer, seeds = [RESERVE_SEED, market.key().as_ref()], bump, token::mint = usdc_mint, token::authority = market, token::token_program = token_program)]
    pub reserve: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct QuoteExchange<'info> {
    pub relayer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = relayer @ MirrorError::Unauthorized)]
    pub config: Account<'info, MirrorConfig>,
    #[account(mut)]
    pub market: Account<'info, ExchangeMarket>,
}

#[derive(Accounts)]
pub struct FundExchange<'info> {
    pub funder: Signer<'info>,
    #[account(has_one = reserve, has_one = usdc_mint)]
    pub market: Account<'info, ExchangeMarket>,
    #[account(mut)]
    pub reserve: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = usdc_mint, token::authority = funder)]
    pub from: InterfaceAccount<'info, TokenAccount>,
    pub usdc_mint: InterfaceAccount<'info, Mint>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct WithdrawExchange<'info> {
    pub relayer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = relayer @ MirrorError::Unauthorized)]
    pub config: Account<'info, MirrorConfig>,
    #[account(has_one = reserve, has_one = usdc_mint)]
    pub market: Account<'info, ExchangeMarket>,
    #[account(mut)]
    pub reserve: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = usdc_mint)]
    pub to: InterfaceAccount<'info, TokenAccount>,
    pub usdc_mint: InterfaceAccount<'info, Mint>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct BuyOutcome<'info> {
    pub buyer: Signer<'info>,
    #[account(mut, has_one = reserve, has_one = usdc_mint, has_one = ledger)]
    pub market: Account<'info, ExchangeMarket>,
    /// CHECK: matched to the market by has_one; read for its settled flag.
    pub ledger: UncheckedAccount<'info>,
    #[account(mut)]
    pub reserve: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = usdc_mint, token::authority = buyer)]
    pub buyer_usdc: InterfaceAccount<'info, TokenAccount>,
    #[account(mut)]
    pub outcome_mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = outcome_mint)]
    pub buyer_out: InterfaceAccount<'info, TokenAccount>,
    pub usdc_mint: InterfaceAccount<'info, Mint>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct RedeemOutcome<'info> {
    pub holder: Signer<'info>,
    #[account(mut, has_one = reserve, has_one = usdc_mint, has_one = ledger)]
    pub market: Account<'info, ExchangeMarket>,
    /// CHECK: matched to the market by has_one; read for its result.
    pub ledger: UncheckedAccount<'info>,
    #[account(mut)]
    pub reserve: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = outcome_mint, token::authority = holder)]
    pub holder_out: InterfaceAccount<'info, TokenAccount>,
    #[account(mut)]
    pub outcome_mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = usdc_mint)]
    pub holder_usdc: InterfaceAccount<'info, TokenAccount>,
    pub usdc_mint: InterfaceAccount<'info, Mint>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[event]
pub struct ExchangeQuoted {
    pub market: Pubkey,
    pub yes_price: u32,
    pub spread: u32,
}

#[event]
pub struct OutcomeBought {
    pub market: Pubkey,
    pub side: u8,
    pub usdc_in: u64,
    pub tokens: u64,
    pub price: u64,
}

#[event]
pub struct OutcomeRedeemed {
    pub market: Pubkey,
    pub side: u8,
    pub tokens: u64,
    pub paid: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ledger(result: u8, settled: u8) -> Vec<u8> {
        let mut d = vec![0u8; LEDGER_LEN];
        d[RESULT_OFFSET] = result;
        d[SETTLED_FLAG_OFFSET] = settled;
        d
    }

    #[test]
    fn pays_out_by_result() {
        assert_eq!(payout_per_token(&ledger(0, 0), side::YES), None);
        assert_eq!(payout_per_token(&ledger(b'Y', 0), side::YES), None);
        assert_eq!(payout_per_token(&ledger(b'Y', 1), side::YES), Some(ONE));
        assert_eq!(payout_per_token(&ledger(b'Y', 1), side::NO), Some(0));
        assert_eq!(payout_per_token(&ledger(b'N', 1), side::NO), Some(ONE));
        assert_eq!(payout_per_token(&ledger(b'S', 1), side::YES), Some(ONE / 2));
        assert_eq!(payout_per_token(&ledger(b'S', 1), side::NO), Some(ONE / 2));
    }

    #[test]
    fn prices_each_side_with_the_spread() {
        let m = ExchangeMarket {
            ledger: Pubkey::default(),
            usdc_mint: Pubkey::default(),
            yes_mint: Pubkey::default(),
            no_mint: Pubkey::default(),
            reserve: Pubkey::default(),
            yes_price: 620_000,
            spread: 15_000,
            quoted_at: 1,
            max_stale: 60,
            sold_yes: 30,
            sold_no: 50,
            bump: 0,
        };
        assert_eq!(m.ask(side::YES), 635_000);
        assert_eq!(m.ask(side::NO), 395_000);
        assert_eq!(m.obligation(), 50);
        assert_eq!(tokens_for(635_000, 635_000), Some(ONE));
        let edge = ExchangeMarket { yes_price: 999_000, ..m };
        assert_eq!(edge.ask(side::YES), MAX_PRICE);
        assert_eq!(edge.ask(side::NO), 16_000);
        let floor = ExchangeMarket { yes_price: 999_000, spread: 0, ..m };
        assert_eq!(floor.ask(side::NO), MIN_PRICE);
    }
}
