//! Trade fees: a base rate plus a size term (capped), plus a surcharge on buys
//! that push a state's debt toward the exposure limit.

pub const BPS: u64 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeeSchedule {
    pub base_fee_bps: u16,
    pub size_fee_bps: u16,
    pub fee_cap_bps: u16,
    pub surcharge_max_bps: u16,
    pub surcharge_start_bps: u16,
}

impl Default for FeeSchedule {
    fn default() -> Self {
        Self {
            base_fee_bps: 250,
            size_fee_bps: 500,
            fee_cap_bps: 1000,
            surcharge_max_bps: 250,
            surcharge_start_bps: 5000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FeeSplit {
    pub total: u64,
    pub vault: u64,
    pub protocol: u64,
    pub integrator: u64,
}

impl FeeSchedule {
    /// Fee rate in bps * 1e6 (micro-bps) to keep the size term precise.
    /// `debt_after` is the largest liability in S after the trade and
    /// `exposure_cap` the limit it is measured against (both 0 for sells).
    pub fn rate_micro_bps(&self, shares: u64, b: u64, debt_after: u64, exposure_cap: u64) -> u64 {
        let size = (self.size_fee_bps as u128 * 1_000_000 * shares as u128 / b.max(1) as u128) as u64;
        let capped = (self.base_fee_bps as u64 * 1_000_000 + size).min(self.fee_cap_bps as u64 * 1_000_000);
        let surcharge = if exposure_cap == 0 {
            0
        } else {
            // u = debt / cap, scaled to [0, 1e6]; surcharge ramps from start to 1.
            let u = (debt_after as u128 * 1_000_000 / exposure_cap as u128).min(1_000_000) as u64;
            let start = self.surcharge_start_bps as u64 * 100;
            if u <= start || start >= 1_000_000 {
                0
            } else {
                let ramp = (u - start) * 1_000_000 / (1_000_000 - start);
                self.surcharge_max_bps as u64 * ramp
            }
        };
        capped + surcharge
    }

    /// Fee on an LMSR cost of `notional`, rounded up.
    pub fn fee(rate_micro_bps: u64, notional: u64) -> u64 {
        let denom = BPS as u128 * 1_000_000;
        ((notional as u128 * rate_micro_bps as u128).div_ceil(denom)) as u64
    }
}

/// Split a fee between vault, protocol and an optional integrator.
/// The vault keeps rounding dust.
pub fn split(total: u64, vault_bps: u16, integrator_bps: u16, has_integrator: bool) -> FeeSplit {
    let protocol_all = total * (BPS - vault_bps as u64) / BPS;
    let integrator = if has_integrator { protocol_all * integrator_bps as u64 / BPS } else { 0 };
    FeeSplit {
        total,
        vault: total - protocol_all,
        protocol: protocol_all - integrator,
        integrator,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_and_size() {
        let f = FeeSchedule::default();
        // 10% of b: 2.5% + 0.5% = 3%
        let r = f.rate_micro_bps(100, 1000, 0, 0);
        assert_eq!(r, 300 * 1_000_000);
        assert_eq!(FeeSchedule::fee(r, 1_000_000), 30_000);
        // huge size is capped at 10%
        assert_eq!(f.rate_micro_bps(10_000, 1000, 0, 0), 1000 * 1_000_000);
    }

    #[test]
    fn surcharge_ramp() {
        let f = FeeSchedule::default();
        let none = f.rate_micro_bps(0, 1000, 40, 100);
        assert_eq!(none, 250 * 1_000_000);
        let half = f.rate_micro_bps(0, 1000, 75, 100);
        assert_eq!(half, 250 * 1_000_000 + 125 * 1_000_000);
        let full = f.rate_micro_bps(0, 1000, 100, 100);
        assert_eq!(full, 500 * 1_000_000);
    }

    #[test]
    fn split_with_integrator() {
        let s = split(1000, 8000, 5000, true);
        assert_eq!((s.vault, s.protocol, s.integrator), (800, 100, 100));
        let s = split(999, 8000, 5000, false);
        assert_eq!(s.vault + s.protocol, 999);
        assert_eq!(s.protocol, 199);
    }
}
