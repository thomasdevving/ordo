pub const CONFIG_SEED: &[u8] = b"config";
pub const LEG_SEED: &[u8] = b"leg";
pub const CLUSTER_SEED: &[u8] = b"cluster";
pub const VAULT_SEED: &[u8] = b"vault";
pub const LP_SEED: &[u8] = b"lp";
pub const POSITION_SEED: &[u8] = b"pos";

pub const MAX_LEGS: usize = 8;
pub const MAX_STATES: usize = 1 << MAX_LEGS;

/// Clusters that never resolve void this long after close.
pub const RESOLVE_GRACE_SECONDS: i64 = 14 * 24 * 60 * 60;

/// Most base entries one update_base call may write.
pub const MAX_BASE_CHUNK: usize = 64;

/// Base must sum to 2^63 within this many parts per million when trading opens.
pub const PRIOR_SUM_TOLERANCE_PPM: u128 = 1;
