//! Devnet cannot read mainnet accounts, so for the play-money beta a relayer
//! copies each leg's DFlow ledger bytes into a mirror account owned by this
//! program. The AMM reads the mirror with the same layout checks it applies
//! to DFlow on mainnet.
//!
//! The relayer is not trusted with results:
//! - It can copy ledger bytes, but never the result or settled flag. A result is
//!   proposed, waits out a challenge window in which the program's upgrade
//!   authority can strike it, and only then can anyone finalize it.
//! - Once a mirror is settled it is frozen; nothing can rewrite it.
//! - Price legs (crypto thresholds) register a Pyth feed and strike up front.
//!   They settle from a verified Pyth price update, by anyone, and the relayer
//!   cannot propose a result for them at all.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{allocate, assign, create_account, transfer, Allocate, Assign, CreateAccount, Transfer};

pub mod exchange;
pub mod pyth;

use exchange::*;

declare_id!("6wGrPDQSWTPToFXg4fTUTqbbyoQM7J8cojmroqMFoZYk");

pub const CONFIG_SEED: &[u8] = b"mirror-config";
pub const LEDGER_SEED: &[u8] = b"ledger";
pub const PROPOSAL_SEED: &[u8] = b"proposal";
pub const ORACLE_SEED: &[u8] = b"oracle";
pub const LEDGER_LEN: usize = 568;

/// DFlow layout offsets the AMM settles from.
pub const RESULT_OFFSET: usize = 561;
pub const SETTLED_FLAG_OFFSET: usize = 563;
pub const PAYOUT_OFFSET: usize = 564;
/// Layout fields the AMM checks at resolve (DFlow tag, YES mint). Once written
/// they can't change, so the relayer can't break a leg's layout to void it.
pub const FROZEN_RANGES: [(usize, usize); 2] = [(0, 8), (488, 520)];

/// Strike exponents allowed when registering a price leg.
pub const MAX_STRIKE_EXPO: i32 = 12;

/// How long a proposed result waits before anyone can finalize it.
pub const CHALLENGE_SECONDS: i64 = 30 * 60;

/// A Pyth update must be published within this long after the settle time.
pub const ORACLE_WINDOW_SECONDS: i64 = 15 * 60;

/// Reject Pyth prices whose confidence interval is wider than this share of the price.
pub const MAX_CONF_BPS: u64 = 100;

pub mod strike {
    /// YES if price > floor.
    pub const GREATER: u8 = 0;
    /// YES if floor <= price <= cap.
    pub const BETWEEN: u8 = 1;
    /// YES if price < cap.
    pub const LESS: u8 = 2;
}

fn is_settled(data: &[u8]) -> bool {
    data[SETTLED_FLAG_OFFSET] != 0
}

/// Write a final result into a mirror: result byte, settled flag, YES payout.
fn write_result(data: &mut [u8], result: u8, payout: u32) {
    data[RESULT_OFFSET] = result;
    data[SETTLED_FLAG_OFFSET] = 1;
    data[PAYOUT_OFFSET..PAYOUT_OFFSET + 4].copy_from_slice(&payout.to_le_bytes());
}

fn yes_payout(result: u8) -> u32 {
    if result == b'Y' {
        10_000
    } else {
        0
    }
}

#[program]
pub mod ledger_mirror {
    use super::*;

    pub fn init_mirror_config(ctx: Context<InitMirrorConfig>, relayer: Pubkey) -> Result<()> {
        ctx.accounts.config.relayer = relayer;
        ctx.accounts.config.bump = ctx.bumps.config;
        Ok(())
    }

    /// The program's upgrade authority names a new relayer (for example after
    /// a key is lost or leaked).
    pub fn set_relayer(ctx: Context<SetRelayer>, relayer: Pubkey) -> Result<()> {
        ctx.accounts.config.relayer = relayer;
        Ok(())
    }

    /// Create the 568-byte mirror of `source` (a mainnet DFlow ledger address).
    pub fn create_mirror(ctx: Context<CreateMirror>, source: Pubkey) -> Result<()> {
        let bump = ctx.bumps.mirror;
        let seeds: &[&[u8]] = &[LEDGER_SEED, source.as_ref(), &[bump]];
        let rent = Rent::get()?.minimum_balance(LEDGER_LEN);
        let sys = ctx.accounts.system_program.key();
        let mirror = ctx.accounts.mirror.to_account_info();
        let held = mirror.lamports();
        if held == 0 {
            create_account(
                CpiContext::new_with_signer(sys, CreateAccount { from: ctx.accounts.relayer.to_account_info(), to: mirror }, &[seeds]),
                rent,
                LEDGER_LEN as u64,
                &crate::ID,
            )?;
        } else {
            // Someone sent lamports to the PDA first (create_account would fail):
            // top it up, then allocate and assign it as the PDA.
            require!(mirror.owner == &anchor_lang::system_program::ID && mirror.data_is_empty(), MirrorError::NotAMirror);
            if held < rent {
                transfer(CpiContext::new(sys, Transfer { from: ctx.accounts.relayer.to_account_info(), to: mirror.clone() }), rent - held)?;
            }
            allocate(CpiContext::new_with_signer(sys, Allocate { account_to_allocate: mirror.clone() }, &[seeds]), LEDGER_LEN as u64)?;
            assign(CpiContext::new_with_signer(sys, Assign { account_to_assign: mirror }, &[seeds]), &crate::ID)?;
        }
        emit!(MirrorCreated { source, mirror: ctx.accounts.mirror.key() });
        Ok(())
    }

    /// Overwrite bytes of a mirror with what the relayer read from mainnet.
    /// The result byte and settled flag can't be changed this way, and a
    /// settled mirror can't be changed at all.
    pub fn write_mirror(ctx: Context<WriteMirror>, source: Pubkey, offset: u16, bytes: Vec<u8>) -> Result<()> {
        let start = offset as usize;
        let end = start.checked_add(bytes.len()).ok_or(MirrorError::OutOfBounds)?;
        require!(end <= LEDGER_LEN, MirrorError::OutOfBounds);
        let info = ctx.accounts.mirror.to_account_info();
        require_keys_eq!(*info.owner, crate::ID, MirrorError::NotAMirror);
        let mut data = info.try_borrow_mut_data()?;
        require!(data.len() == LEDGER_LEN, MirrorError::NotAMirror);
        require!(!is_settled(&data), MirrorError::Settled);
        for guarded in [RESULT_OFFSET, SETTLED_FLAG_OFFSET] {
            if (start..end).contains(&guarded) {
                require!(bytes[guarded - start] == data[guarded], MirrorError::ResultNeedsProposal);
            }
        }
        for (lo, hi) in FROZEN_RANGES {
            if data[lo..hi].iter().all(|b| *b == 0) {
                continue;
            }
            for i in lo.max(start)..hi.min(end) {
                require!(bytes[i - start] == data[i], MirrorError::LayoutFrozen);
            }
        }
        data[start..end].copy_from_slice(&bytes);
        emit!(MirrorWritten { source, offset, len: bytes.len() as u16 });
        Ok(())
    }

    /// The relayer proposes a result (Y, N or S). It lands only after the
    /// challenge window, and never for a leg that settles from Pyth.
    pub fn propose_result(ctx: Context<ProposeResult>, source: Pubkey, result: u8) -> Result<()> {
        require!(matches!(result, b'Y' | b'N' | b'S'), MirrorError::BadResult);
        require!(ctx.accounts.oracle.data_is_empty(), MirrorError::OracleLeg);
        let info = ctx.accounts.mirror.to_account_info();
        require_keys_eq!(*info.owner, crate::ID, MirrorError::NotAMirror);
        require!(!is_settled(&info.try_borrow_data()?), MirrorError::Settled);
        let now = Clock::get()?.unix_timestamp;
        let p = &mut ctx.accounts.proposal;
        p.source = source;
        p.proposer = ctx.accounts.relayer.key();
        p.result = result;
        p.proposed_at = now;
        p.bump = ctx.bumps.proposal;
        emit!(ResultProposed { source, result, finalizes_at: now + CHALLENGE_SECONDS });
        Ok(())
    }

    /// The program's upgrade authority strikes a proposal inside its window.
    pub fn challenge_result(ctx: Context<ChallengeResult>, source: Pubkey) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now < ctx.accounts.proposal.proposed_at + CHALLENGE_SECONDS, MirrorError::WindowOver);
        emit!(ResultChallenged { source, result: ctx.accounts.proposal.result });
        Ok(())
    }

    /// Anyone writes an unchallenged proposal into the mirror once its window is over.
    pub fn finalize_result(ctx: Context<FinalizeResult>, source: Pubkey) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let p = &ctx.accounts.proposal;
        require!(now >= p.proposed_at + CHALLENGE_SECONDS, MirrorError::InWindow);
        // A leg that got an oracle after the proposal settles from Pyth only.
        require!(ctx.accounts.oracle.data_is_empty(), MirrorError::OracleLeg);
        let info = ctx.accounts.mirror.to_account_info();
        require_keys_eq!(*info.owner, crate::ID, MirrorError::NotAMirror);
        let mut data = info.try_borrow_mut_data()?;
        require!(data.len() == LEDGER_LEN, MirrorError::NotAMirror);
        require!(!is_settled(&data), MirrorError::Settled);
        write_result(&mut data, p.result, yes_payout(p.result));
        emit!(ResultFinalized { source, result: p.result, by_oracle: false });
        Ok(())
    }

    /// Bind a price leg to a Pyth feed and its strike, before it can settle.
    pub fn register_oracle(ctx: Context<RegisterOracle>, source: Pubkey, args: OracleArgs) -> Result<()> {
        require!(args.strike_type <= strike::LESS, MirrorError::BadStrike);
        require!(args.strike_type == strike::LESS || args.floor.is_some(), MirrorError::BadStrike);
        require!(args.strike_type == strike::GREATER || args.cap.is_some(), MirrorError::BadStrike);
        require!(args.settle_time > Clock::get()?.unix_timestamp, MirrorError::BadStrike);
        require!((-MAX_STRIKE_EXPO..=MAX_STRIKE_EXPO).contains(&args.expo), MirrorError::BadStrike);
        if let (Some(floor), Some(cap)) = (args.floor, args.cap) {
            require!(floor <= cap, MirrorError::BadStrike);
        }
        // A result already proposed would leave two ways to settle the leg.
        require!(ctx.accounts.proposal.data_is_empty(), MirrorError::ProposalPending);
        let info = ctx.accounts.mirror.to_account_info();
        require_keys_eq!(*info.owner, crate::ID, MirrorError::NotAMirror);
        require!(!is_settled(&info.try_borrow_data()?), MirrorError::Settled);
        let o = &mut ctx.accounts.oracle;
        o.source = source;
        o.feed_id = args.feed_id;
        o.strike_type = args.strike_type;
        o.floor = args.floor.unwrap_or(0);
        o.cap = args.cap.unwrap_or(0);
        o.expo = args.expo;
        o.settle_time = args.settle_time;
        o.bump = ctx.bumps.oracle;
        emit!(OracleRegistered { source, feed_id: args.feed_id, settle_time: args.settle_time });
        Ok(())
    }

    /// Anyone settles a price leg from a fully verified Pyth price update:
    /// the first one published at or after the settle time (its previous
    /// update came before it), so the settler can't pick a favourable tick.
    pub fn settle_from_pyth(ctx: Context<SettleFromPyth>, source: Pubkey) -> Result<()> {
        let o = &ctx.accounts.oracle;
        let price = pyth::read_price_update(&ctx.accounts.price_update.to_account_info()).ok_or(MirrorError::BadPriceUpdate)?;
        require!(price.fully_verified, MirrorError::BadPriceUpdate);
        require!(price.feed_id == o.feed_id, MirrorError::WrongFeed);
        require!(
            price.prev_publish_time < o.settle_time && price.publish_time >= o.settle_time && price.publish_time <= o.settle_time + ORACLE_WINDOW_SECONDS,
            MirrorError::OutsideWindow
        );
        require!(price.price > 0, MirrorError::BadPriceUpdate);
        require!((price.conf as u128) * 10_000 <= (price.price as u128) * (MAX_CONF_BPS as u128), MirrorError::LowConfidence);

        let yes = pyth::strike_holds(price.price, price.expo, o.strike_type, o.floor, o.cap, o.expo).ok_or(MirrorError::BadStrike)?;
        let result = if yes { b'Y' } else { b'N' };
        let info = ctx.accounts.mirror.to_account_info();
        require_keys_eq!(*info.owner, crate::ID, MirrorError::NotAMirror);
        let mut data = info.try_borrow_mut_data()?;
        require!(data.len() == LEDGER_LEN, MirrorError::NotAMirror);
        require!(!is_settled(&data), MirrorError::Settled);
        write_result(&mut data, result, yes_payout(result));
        emit!(ResultFinalized { source, result, by_oracle: true });
        emit!(OracleSettled { source, price: price.price, expo: price.expo, publish_time: price.publish_time });
        Ok(())
    }

    /// The upgrade authority hands a price leg back to result proposals: the
    /// oracle spec is closed, so the relayer proposes the mainnet result and
    /// it lands through the challenge window like any other leg.
    pub fn remove_oracle(ctx: Context<RemoveOracle>, source: Pubkey) -> Result<()> {
        let info = ctx.accounts.mirror.to_account_info();
        require_keys_eq!(*info.owner, crate::ID, MirrorError::NotAMirror);
        require!(!is_settled(&info.try_borrow_data()?), MirrorError::Settled);
        emit!(OracleRemoved { source });
        Ok(())
    }

    // ---- devnet stand-in for DFlow outcome tokens (see exchange.rs) ----

    pub fn open_exchange(ctx: Context<OpenExchange>, spread: u32, max_stale: u32) -> Result<()> {
        exchange::open_exchange(ctx, spread, max_stale)
    }

    pub fn quote_exchange(ctx: Context<QuoteExchange>, yes_price: u32, spread: u32) -> Result<()> {
        exchange::quote_exchange(ctx, yes_price, spread)
    }

    pub fn fund_exchange(ctx: Context<FundExchange>, amount: u64) -> Result<()> {
        exchange::fund_exchange(ctx, amount)
    }

    pub fn withdraw_exchange(ctx: Context<WithdrawExchange>, amount: u64) -> Result<()> {
        exchange::withdraw_exchange(ctx, amount)
    }

    pub fn buy_outcome(ctx: Context<BuyOutcome>, side: u8, usdc_in: u64, min_out: u64) -> Result<()> {
        exchange::buy_outcome(ctx, side, usdc_in, min_out)
    }

    pub fn redeem_outcome(ctx: Context<RedeemOutcome>, side: u8, amount: u64) -> Result<()> {
        exchange::redeem_outcome(ctx, side, amount)
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct OracleArgs {
    /// Pyth price feed id (not the account address).
    pub feed_id: [u8; 32],
    pub strike_type: u8,
    pub floor: Option<i64>,
    pub cap: Option<i64>,
    /// Exponent of floor and cap: price = value * 10^expo.
    pub expo: i32,
    /// The moment the market is decided (unix seconds).
    pub settle_time: i64,
}

#[account]
#[derive(InitSpace)]
pub struct Proposal {
    pub source: Pubkey,
    pub proposer: Pubkey,
    pub result: u8,
    pub proposed_at: i64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct OracleSpec {
    pub source: Pubkey,
    pub feed_id: [u8; 32],
    pub strike_type: u8,
    pub floor: i64,
    pub cap: i64,
    pub expo: i32,
    pub settle_time: i64,
    pub bump: u8,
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
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, MirrorConfig>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::LedgerMirror>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ MirrorError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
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

#[derive(Accounts)]
#[instruction(source: Pubkey)]
pub struct ProposeResult<'info> {
    #[account(mut)]
    pub relayer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = relayer @ MirrorError::Unauthorized)]
    pub config: Account<'info, MirrorConfig>,
    /// CHECK: owner and settled flag are checked in the handler.
    #[account(seeds = [LEDGER_SEED, source.as_ref()], bump)]
    pub mirror: UncheckedAccount<'info>,
    #[account(init, payer = relayer, space = 8 + Proposal::INIT_SPACE, seeds = [PROPOSAL_SEED, source.as_ref()], bump)]
    pub proposal: Account<'info, Proposal>,
    /// CHECK: must be empty: price legs settle from Pyth, not from proposals.
    #[account(seeds = [ORACLE_SEED, source.as_ref()], bump)]
    pub oracle: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(source: Pubkey)]
pub struct ChallengeResult<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, close = authority, seeds = [PROPOSAL_SEED, source.as_ref()], bump = proposal.bump)]
    pub proposal: Account<'info, Proposal>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::LedgerMirror>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ MirrorError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
}

#[derive(Accounts)]
#[instruction(source: Pubkey)]
pub struct FinalizeResult<'info> {
    /// CHECK: receives the proposal's rent back; must be who proposed it.
    #[account(mut, address = proposal.proposer @ MirrorError::Unauthorized)]
    pub proposer: UncheckedAccount<'info>,
    #[account(mut, close = proposer, seeds = [PROPOSAL_SEED, source.as_ref()], bump = proposal.bump)]
    pub proposal: Account<'info, Proposal>,
    /// CHECK: owner, size and settled flag are checked in the handler.
    #[account(mut, seeds = [LEDGER_SEED, source.as_ref()], bump)]
    pub mirror: UncheckedAccount<'info>,
    /// CHECK: must be empty: a price leg settles from Pyth only.
    #[account(seeds = [ORACLE_SEED, source.as_ref()], bump)]
    pub oracle: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(source: Pubkey)]
pub struct RegisterOracle<'info> {
    #[account(mut)]
    pub relayer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = relayer @ MirrorError::Unauthorized)]
    pub config: Account<'info, MirrorConfig>,
    /// CHECK: owner and settled flag are checked in the handler.
    #[account(seeds = [LEDGER_SEED, source.as_ref()], bump)]
    pub mirror: UncheckedAccount<'info>,
    #[account(init, payer = relayer, space = 8 + OracleSpec::INIT_SPACE, seeds = [ORACLE_SEED, source.as_ref()], bump)]
    pub oracle: Account<'info, OracleSpec>,
    /// CHECK: must be empty: no result may be pending for a price leg.
    #[account(seeds = [PROPOSAL_SEED, source.as_ref()], bump)]
    pub proposal: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(source: Pubkey)]
pub struct RemoveOracle<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::LedgerMirror>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ MirrorError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
    /// CHECK: owner and settled flag are checked in the handler.
    #[account(seeds = [LEDGER_SEED, source.as_ref()], bump)]
    pub mirror: UncheckedAccount<'info>,
    #[account(mut, close = authority, seeds = [ORACLE_SEED, source.as_ref()], bump = oracle.bump)]
    pub oracle: Account<'info, OracleSpec>,
}

#[derive(Accounts)]
#[instruction(source: Pubkey)]
pub struct SettleFromPyth<'info> {
    #[account(seeds = [ORACLE_SEED, source.as_ref()], bump = oracle.bump)]
    pub oracle: Account<'info, OracleSpec>,
    /// CHECK: owner, size and settled flag are checked in the handler.
    #[account(mut, seeds = [LEDGER_SEED, source.as_ref()], bump)]
    pub mirror: UncheckedAccount<'info>,
    /// CHECK: owner (Pyth receiver), discriminator and fields are checked in pyth::read_price_update.
    pub price_update: UncheckedAccount<'info>,
}

#[event]
pub struct ResultProposed {
    pub source: Pubkey,
    pub result: u8,
    pub finalizes_at: i64,
}

#[event]
pub struct ResultChallenged {
    pub source: Pubkey,
    pub result: u8,
}

#[event]
pub struct ResultFinalized {
    pub source: Pubkey,
    pub result: u8,
    pub by_oracle: bool,
}

#[event]
pub struct OracleRemoved {
    pub source: Pubkey,
}

#[event]
pub struct OracleRegistered {
    pub source: Pubkey,
    pub feed_id: [u8; 32],
    pub settle_time: i64,
}

#[event]
pub struct OracleSettled {
    pub source: Pubkey,
    pub price: i64,
    pub expo: i32,
    pub publish_time: i64,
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
    #[msg("This mirror is settled and can no longer change")]
    Settled,
    #[msg("Results go through propose_result, not write_mirror")]
    ResultNeedsProposal,
    #[msg("Result must be Y, N or S")]
    BadResult,
    #[msg("This leg settles from Pyth; results can't be proposed for it")]
    OracleLeg,
    #[msg("The challenge window for this proposal is over")]
    WindowOver,
    #[msg("The challenge window is still open")]
    InWindow,
    #[msg("Invalid strike for this strike type")]
    BadStrike,
    #[msg("Not a fully verified Pyth price update")]
    BadPriceUpdate,
    #[msg("Price update is for a different feed")]
    WrongFeed,
    #[msg("Price update was not published in the settlement window")]
    OutsideWindow,
    #[msg("Price confidence interval is too wide to settle on")]
    LowConfidence,
    #[msg("Quote price or spread out of range")]
    BadQuote,
    #[msg("Side must be 0 (NO) or 1 (YES), with that side's mint")]
    BadSide,
    #[msg("This market's ledger has settled; it no longer sells tokens")]
    AlreadySettled,
    #[msg("The ledger has not settled yet")]
    NotSettled,
    #[msg("The exchange's quote is too old")]
    StaleQuote,
    #[msg("Fewer tokens than the minimum asked for")]
    Slippage,
    #[msg("The reserve would not cover every outstanding token")]
    Undercollateralised,
    #[msg("Only a combo-amm vault can buy outcome tokens")]
    NotAVault,
    #[msg("The ledger's tag and YES mint can't change once written")]
    LayoutFrozen,
    #[msg("A result is already proposed for this leg")]
    ProposalPending,
}
