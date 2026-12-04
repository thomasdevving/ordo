pub const CONFIG_SEED: &[u8] = b"config";
pub const LEG_SEED: &[u8] = b"leg";
pub const CLUSTER_SEED: &[u8] = b"cluster";
pub const VAULT_SEED: &[u8] = b"vault";
pub const LP_SEED: &[u8] = b"lp";
pub const POSITION_SEED: &[u8] = b"pos";
pub const LIVE_SEED: &[u8] = b"live";
pub const HEDGE_SEED: &[u8] = b"hedge";
pub const HEDGE_TOKEN_SEED: &[u8] = b"hedge-tok";

pub const MAX_LEGS: usize = 8;
pub const MAX_STATES: usize = 1 << MAX_LEGS;

/// Clusters that never resolve void this long after close.
pub const RESOLVE_GRACE_SECONDS: i64 = 14 * 24 * 60 * 60;
/// A hedge may cost at most the pool's own price for that pick plus this much
/// (in bps of $1), so the vault never overpays for cover.
pub const HEDGE_PRICE_TOLERANCE_BPS: u64 = 500;
/// After a void, refunds and LP withdrawals wait this long at most for
/// outstanding hedges to be redeemed, so no one exits before their payout lands.
pub const HEDGE_REDEEM_GRACE_SECONDS: i64 = 30 * 24 * 60 * 60;

/// Most base entries one update_base call may write.
pub const MAX_BASE_CHUNK: usize = 64;

/// Base must sum to 2^63 within this many parts per million when trading opens.
pub const PRIOR_SUM_TOLERANCE_PPM: u128 = 1;

/// In-play trading may run at most this long past close_time.
pub const MAX_LIVE_SECONDS: i64 = 6 * 60 * 60;

/// Highest extra fee for in-play trades.
pub const MAX_LIVE_FEE_BPS: u16 = 1000;

/// Bounds for how old the keeper's last price may be before in-play trading pauses.
pub const MIN_STALE_SECONDS: u32 = 5;
pub const MAX_STALE_SECONDS: u32 = 120;
