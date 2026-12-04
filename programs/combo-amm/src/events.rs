use anchor_lang::prelude::*;

#[event]
pub struct ClusterCreated {
    pub cluster: Pubkey,
    pub creator: Pubkey,
    pub id: u64,
    pub num_legs: u8,
    pub close_time: i64,
}

#[event]
pub struct LiquidityDeposited {
    pub cluster: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub cash: u64,
}

#[event]
pub struct ClusterOpened {
    pub cluster: Pubkey,
    pub b0: u64,
    pub cash: u64,
    pub open_time: i64,
}

#[event]
pub struct BaseUpdated {
    pub cluster: Pubkey,
    pub offset: u16,
    pub len: u16,
}

#[event]
pub struct Traded {
    pub cluster: Pubkey,
    pub owner: Pubkey,
    pub position: Pubkey,
    pub outcome_set: [u64; 4],
    /// Shares bought (positive) or sold (negative).
    pub shares: i64,
    /// LMSR cost before fees; negative for sells.
    pub cost: i64,
    pub fee: u64,
    pub fee_vault: u64,
    pub fee_protocol: u64,
    pub fee_integrator: u64,
    pub integrator: Option<Pubkey>,
    /// Price of the set before the trade, Q62.
    pub price_before: u64,
    pub b: u64,
    pub cash: u64,
    pub max_liability: i64,
}

#[event]
pub struct ClusterClosed {
    pub cluster: Pubkey,
}

#[event]
pub struct ClusterSettled {
    pub cluster: Pubkey,
    pub realized_state: u16,
    pub reserved: u64,
    pub lp_pool: u64,
}

#[event]
pub struct ClusterVoided {
    pub cluster: Pubkey,
    pub reason: u8,
    pub refund_pool: u64,
    pub lp_pool: u64,
}

#[event]
pub struct Claimed {
    pub cluster: Pubkey,
    pub owner: Pubkey,
    pub position: Pubkey,
    pub amount: u64,
}

#[event]
pub struct LiquidityWithdrawn {
    pub cluster: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
}

#[event]
pub struct AdminChanged {
    pub old_admin: Pubkey,
    pub new_admin: Pubkey,
}

#[event]
pub struct LiveUpdated {
    pub cluster: Pubkey,
    pub live_until: i64,
    pub fresh_at: i64,
    pub max_stale: u32,
    pub live_fee_bps: u16,
    pub suspended: bool,
}

#[event]
pub struct HedgePlaced {
    pub cluster: Pubkey,
    pub leg: u8,
    pub side: u8,
    pub usdc_in: u64,
    pub tokens: u64,
    /// Largest liability minus cash, before and after.
    pub worst_before: i64,
    pub worst_after: i64,
}

#[event]
pub struct HedgeRedeemed {
    pub cluster: Pubkey,
    pub leg: u8,
    pub side: u8,
    pub tokens: u64,
    pub paid: u64,
}
