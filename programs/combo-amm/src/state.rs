use crate::constants::*;
use crate::error::AmmError;
use amm_math::{FeeSchedule, OutcomeSet};
use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// Token account that receives the protocol's fee share.
    pub treasury: Pubkey,
    pub usdc_mint: Pubkey,
    /// Owner of the market ledgers: DFlow on mainnet, the mirror program on devnet.
    pub ledger_program: Pubkey,
    /// Share of every fee that stays in the vault for LPs.
    pub vault_fee_bps: u16,
    /// Share of the protocol's cut that goes to a routing integrator.
    pub integrator_share_bps: u16,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Leg {
    pub ledger: Pubkey,
    pub yes_mint: Pubkey,
    pub ticker: [u8; 48],
    pub kickoff: i64,
    pub bump: u8,
}

pub mod status {
    pub const FUNDING: u8 = 0;
    pub const OPEN: u8 = 1;
    pub const CLOSED: u8 = 2;
    pub const SETTLED: u8 = 3;
    pub const VOIDED: u8 = 4;
}

pub mod void_reason {
    pub const TIMEOUT: u8 = 0;
    pub const SCALAR_OR_UNKNOWN: u8 = 1;
    pub const LAYOUT: u8 = 2;
    pub const IMPOSSIBLE_STATE: u8 = 3;
    pub const NEVER_OPENED: u8 = 4;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct ClusterParams {
    pub base_fee_bps: u16,
    pub size_fee_bps: u16,
    pub fee_cap_bps: u16,
    pub surcharge_max_bps: u16,
    pub surcharge_start_bps: u16,
    pub exposure_limit_bps: u16,
    pub max_trade_b_bps: u16,
    pub beta_min_bps: u16,
    pub depth_mult: u16,
    pub max_base_move_bps: u16,
    pub p_min_ppm: u32,
    pub min_trade: u64,
}

impl Default for ClusterParams {
    fn default() -> Self {
        Self {
            base_fee_bps: 250,
            size_fee_bps: 500,
            fee_cap_bps: 1000,
            surcharge_max_bps: 250,
            surcharge_start_bps: 5000,
            exposure_limit_bps: 3500,
            max_trade_b_bps: 2500,
            beta_min_bps: 3500,
            depth_mult: 5,
            max_base_move_bps: 2000,
            p_min_ppm: 1000,
            min_trade: 1_000_000,
        }
    }
}

impl ClusterParams {
    pub fn validate(&self) -> Result<()> {
        let bps_ok = |v: u16| v <= 10_000;
        require!(
            bps_ok(self.base_fee_bps)
                && bps_ok(self.fee_cap_bps)
                && bps_ok(self.surcharge_max_bps)
                && self.surcharge_start_bps < 10_000
                && self.exposure_limit_bps > 0
                && bps_ok(self.exposure_limit_bps)
                && self.max_trade_b_bps > 0
                && bps_ok(self.max_trade_b_bps)
                && self.beta_min_bps > 0
                && bps_ok(self.beta_min_bps)
                && self.depth_mult > 0
                && self.depth_mult <= 100
                && self.max_base_move_bps > 0
                && self.p_min_ppm > 0
                && self.p_min_ppm < 1_000_000
                && self.min_trade > 0,
            AmmError::InvalidParameters
        );
        Ok(())
    }

    pub fn fees(&self) -> FeeSchedule {
        FeeSchedule {
            base_fee_bps: self.base_fee_bps,
            size_fee_bps: self.size_fee_bps,
            fee_cap_bps: self.fee_cap_bps,
            surcharge_max_bps: self.surcharge_max_bps,
            surcharge_start_bps: self.surcharge_start_bps,
        }
    }
}

/// One cluster of up to 8 legs. Holds the base and liability vectors for all
/// 256 states, so it is zero-copy (about 6.7 KB).
#[account(zero_copy)]
#[derive(Debug)]
pub struct Cluster {
    pub creator: Pubkey,
    pub keeper: Pubkey,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub legs: [Pubkey; MAX_LEGS],
    pub id: u64,
    /// Valid-state bitmap. Invalid states never trade and void the cluster if realized.
    pub valid: [u64; 4],
    /// Market joint distribution, fixed point summing to about 2^63.
    pub base: [u64; MAX_STATES],
    /// Shares the vault owes in each state.
    pub liability: [i64; MAX_STATES],
    /// Pricing tilt per state in Q40 natural-log units; each trade of x
    /// shares adds x / b(t) to the states it covers.
    pub lean: [i64; MAX_STATES],
    pub b0: u64,
    pub open_time: i64,
    pub close_time: i64,
    pub resolved_at: i64,
    /// LP deposits + net trade payments + the vault's fee share.
    pub cash: u64,
    pub protocol_fees: u64,
    pub integrator_fees: u64,
    pub total_lp_shares: u64,
    /// LP shares not yet withdrawn after settlement or void.
    pub lp_shares_outstanding: u64,
    /// What remaining LPs share after settlement or void.
    pub lp_payout_pool: u64,
    /// Sum over positions of max(net cost, 0): what a void would refund.
    pub refund_liability: u64,
    /// Set at void: min(cash, refund_liability).
    pub refund_pool: u64,
    /// Still owed to winning positions after settlement.
    pub reserved: u64,
    pub volume: u64,
    pub trade_count: u64,
    pub min_trade: u64,
    pub p_min_ppm: u32,
    pub base_fee_bps: u16,
    pub size_fee_bps: u16,
    pub fee_cap_bps: u16,
    pub surcharge_max_bps: u16,
    pub surcharge_start_bps: u16,
    pub exposure_limit_bps: u16,
    pub max_trade_b_bps: u16,
    pub beta_min_bps: u16,
    pub depth_mult: u16,
    pub max_base_move_bps: u16,
    pub realized_state: u16,
    pub num_legs: u8,
    pub status: u8,
    pub bump: u8,
    pub vault_bump: u8,
    pub void_reason: u8,
    /// 1 once the keeper has turned on in-play trading; from then on every
    /// trade, base update, close and resolve must pass the LiveMarket account.
    pub live: u8,
}

impl Cluster {
    pub const SPACE: usize = 8 + std::mem::size_of::<Cluster>();

    pub fn num_states(&self) -> usize {
        1usize << self.num_legs
    }

    pub fn valid_set(&self) -> OutcomeSet {
        OutcomeSet(self.valid)
    }

    pub fn params(&self) -> ClusterParams {
        ClusterParams {
            base_fee_bps: self.base_fee_bps,
            size_fee_bps: self.size_fee_bps,
            fee_cap_bps: self.fee_cap_bps,
            surcharge_max_bps: self.surcharge_max_bps,
            surcharge_start_bps: self.surcharge_start_bps,
            exposure_limit_bps: self.exposure_limit_bps,
            max_trade_b_bps: self.max_trade_b_bps,
            beta_min_bps: self.beta_min_bps,
            depth_mult: self.depth_mult,
            max_base_move_bps: self.max_base_move_bps,
            p_min_ppm: self.p_min_ppm,
            min_trade: self.min_trade,
        }
    }

    pub fn set_params(&mut self, p: &ClusterParams) {
        self.base_fee_bps = p.base_fee_bps;
        self.size_fee_bps = p.size_fee_bps;
        self.fee_cap_bps = p.fee_cap_bps;
        self.surcharge_max_bps = p.surcharge_max_bps;
        self.surcharge_start_bps = p.surcharge_start_bps;
        self.exposure_limit_bps = p.exposure_limit_bps;
        self.max_trade_b_bps = p.max_trade_b_bps;
        self.beta_min_bps = p.beta_min_bps;
        self.depth_mult = p.depth_mult;
        self.max_base_move_bps = p.max_base_move_bps;
        self.p_min_ppm = p.p_min_ppm;
        self.min_trade = p.min_trade;
    }

    /// Liquidity right now; never increases over time.
    pub fn liquidity(&self, now: i64) -> u64 {
        amm_math::lmsr::liquidity_at(self.b0, self.open_time, self.close_time, now, self.beta_min_bps)
    }

    pub fn max_valid_liability(&self) -> i64 {
        let valid = self.valid_set();
        let mut m = 0i64;
        for w in 0..self.num_states() {
            if valid.contains(w) && self.liability[w] > m {
                m = self.liability[w];
            }
        }
        m
    }

    /// Check the base vector: zero on invalid states, at least p_min of the
    /// total on valid ones, and a total that keeps the pricing math in range.
    /// With `exact_sum`, the total must also be 2^63 (the prior "sums to one").
    pub fn check_base(&self, exact_sum: bool) -> Result<()> {
        let valid = self.valid_set();
        let n = self.num_states();
        let mut total: u128 = 0;
        for w in 0..MAX_STATES {
            let v = self.base[w] as u128;
            if w >= n || !valid.contains(w) {
                require!(v == 0, AmmError::InvalidPrior);
            }
            total += v;
        }
        require!(total > 0 && total <= u64::MAX as u128, AmmError::InvalidPrior);
        if exact_sum {
            let one = amm_math::PRICE_ONE as u128;
            let tol = one * PRIOR_SUM_TOLERANCE_PPM / 1_000_000;
            require!(total.abs_diff(one) <= tol, AmmError::InvalidPrior);
        }
        let floor = total * self.p_min_ppm as u128 / 1_000_000;
        for w in 0..n {
            if valid.contains(w) {
                require!(self.base[w] as u128 >= floor, AmmError::InvalidPrior);
            }
        }
        Ok(())
    }

    /// When trading stops: close_time, or the end of the in-play window.
    pub fn trading_end(&self, live: Option<&LiveMarket>) -> i64 {
        match live {
            Some(l) if self.live == 1 => self.close_time.max(l.live_until),
            _ => self.close_time,
        }
    }

    pub fn signer_seeds(&self) -> ([u8; 8], [u8; 1]) {
        (self.id.to_le_bytes(), [self.bump])
    }
}

/// In-play state for one cluster, PDA ["live", cluster]. Kept apart from the
/// zero-copy cluster so its layout stays fixed.
#[account]
#[derive(InitSpace)]
pub struct LiveMarket {
    pub cluster: Pubkey,
    /// Trading may continue past close_time until this time.
    pub live_until: i64,
    /// When the keeper last posted a price.
    pub fresh_at: i64,
    /// In-play trades fail once the last price is older than this.
    pub max_stale: u32,
    /// Added to the base fee for in-play trades.
    pub live_fee_bps: u16,
    /// Set by the keeper while the price jumps; blocks all trading.
    pub suspended: bool,
    pub bump: u8,
}

impl LiveMarket {
    /// Read the live account passed in remaining accounts. It must belong to
    /// this program, carry the LiveMarket discriminator and name `cluster`;
    /// only set_live creates such accounts, at the cluster's PDA.
    pub fn load(info: &AccountInfo, cluster: &Pubkey) -> Result<LiveMarket> {
        require_keys_eq!(*info.owner, crate::ID, AmmError::LiveAccountMissing);
        let data = info.try_borrow_data()?;
        let live = LiveMarket::try_deserialize(&mut &data[..]).map_err(|_| AmmError::LiveAccountMissing)?;
        require_keys_eq!(live.cluster, *cluster, AmmError::LiveAccountMissing);
        Ok(live)
    }

    /// The live account for a cluster with the live flag set, or None when the
    /// cluster never went live.
    pub fn for_cluster(c: &Cluster, accounts: &[AccountInfo], cluster: &Pubkey) -> Result<Option<LiveMarket>> {
        if c.live == 0 {
            return Ok(None);
        }
        let info = accounts.first().ok_or(AmmError::LiveAccountMissing)?;
        Ok(Some(LiveMarket::load(info, cluster)?))
    }

    pub fn store(&self, info: &AccountInfo) -> Result<()> {
        require!(info.is_writable, AmmError::LiveAccountMissing);
        let mut data = info.try_borrow_mut_data()?;
        self.try_serialize(&mut &mut data[..])
    }

    /// Whether the keeper's price is recent enough to trade on.
    pub fn is_fresh(&self, now: i64) -> bool {
        now.saturating_sub(self.fresh_at) <= self.max_stale as i64
    }
}

#[account]
#[derive(InitSpace)]
pub struct LpPosition {
    pub cluster: Pubkey,
    pub owner: Pubkey,
    pub shares: u64,
    pub deposited: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub cluster: Pubkey,
    pub owner: Pubkey,
    pub outcome_set: [u64; 4],
    pub shares: u64,
    /// Sum of LMSR costs paid minus proceeds received, excluding fees.
    pub net_cost: i64,
    pub fees_paid: u64,
    pub bump: u8,
}

impl Position {
    pub fn refundable(&self) -> u64 {
        self.net_cost.max(0) as u64
    }
}

/// Seed derived from an outcome set: sha256 of its 32 little-endian bytes.
pub fn outcome_hash(set: &[u64; 4]) -> [u8; 32] {
    solana_sha256_hasher::hash(&OutcomeSet(*set).to_bytes()).to_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{offset_of, size_of};

    /// Clients decode the cluster by offset; keep these in sync with sdk/src/accounts.ts.
    #[test]
    fn cluster_layout_is_stable() {
        assert_eq!(size_of::<Cluster>(), 6728);
        assert_eq!(offset_of!(Cluster, lean), 4520);
        assert_eq!(offset_of!(Cluster, legs), 128);
        assert_eq!(offset_of!(Cluster, id), 384);
        assert_eq!(offset_of!(Cluster, valid), 392);
        assert_eq!(offset_of!(Cluster, base), 424);
        assert_eq!(offset_of!(Cluster, liability), 2472);
        assert_eq!(offset_of!(Cluster, b0), 6568);
        assert_eq!(offset_of!(Cluster, cash), 6600);
        assert_eq!(offset_of!(Cluster, min_trade), 6688);
        assert_eq!(offset_of!(Cluster, p_min_ppm), 6696);
        assert_eq!(offset_of!(Cluster, base_fee_bps), 6700);
        assert_eq!(offset_of!(Cluster, realized_state), 6720);
        assert_eq!(offset_of!(Cluster, num_legs), 6722);
        assert_eq!(offset_of!(Cluster, void_reason), 6726);
        assert_eq!(offset_of!(Cluster, live), 6727);
    }

    /// Same vector is checked in the TypeScript SDK.
    #[test]
    fn outcome_hash_vector() {
        let h = outcome_hash(&[0b1000, 0, 0, 0]);
        let hex: String = h.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "067dc6a810183e9069f63c2020b692c122c8d58263ed7f5c0e531504dc3b6e06");
    }
}

/// Outcome tokens the vault holds as hedges, PDA ["hedge", cluster]. The
/// liability vector already nets them out; this records what to redeem.
#[account]
#[derive(InitSpace)]
pub struct HedgeBook {
    pub cluster: Pubkey,
    /// Tokens held per leg: YES side and NO side.
    pub yes: [u64; MAX_LEGS],
    pub no: [u64; MAX_LEGS],
    /// USDC paid for hedges, and USDC they have paid back.
    pub spent: u64,
    pub redeemed: u64,
    pub bump: u8,
}

impl HedgeBook {
    pub fn is_empty(&self) -> bool {
        self.yes.iter().chain(self.no.iter()).all(|t| *t == 0)
    }

    /// Whether the hedge book at `info` (the cluster's PDA, passed unchecked)
    /// holds no tokens. A book that was never created holds none.
    pub fn holds_nothing(info: &AccountInfo) -> Result<bool> {
        if info.data_is_empty() {
            return Ok(true);
        }
        require_keys_eq!(*info.owner, crate::ID, AmmError::HedgesOutstanding);
        let data = info.try_borrow_data()?;
        let book = HedgeBook::try_deserialize(&mut &data[..]).map_err(|_| AmmError::HedgesOutstanding)?;
        Ok(book.is_empty())
    }
}
