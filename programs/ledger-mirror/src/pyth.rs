//! Reads a Pyth `PriceUpdateV2` account (pyth-solana-receiver) without the SDK
//! crate, which doesn't build against this Anchor version.
//!
//! Layout (Borsh): 8 discriminator, 32 write_authority, verification_level
//! (enum: 0 = Partial { num_signatures: u8 }, 1 = Full), then the price message:
//! 32 feed_id, i64 price, u64 conf, i32 exponent, i64 publish_time,
//! i64 prev_publish_time, i64 ema_price, u64 ema_conf; then u64 posted_slot.

use anchor_lang::prelude::*;

/// The Pyth Solana receiver program; it owns every verified price update.
pub const RECEIVER_PROGRAM: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

/// sha256("account:PriceUpdateV2")[..8]
pub const PRICE_UPDATE_DISC: [u8; 8] = [0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PriceUpdate {
    pub fully_verified: bool,
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_time: i64,
    /// Publish time of the feed's previous update; with publish_time it pins
    /// the one update that spans a given moment.
    pub prev_publish_time: i64,
}

pub fn read_price_update(info: &AccountInfo) -> Option<PriceUpdate> {
    if info.owner != &RECEIVER_PROGRAM {
        return None;
    }
    parse(&info.try_borrow_data().ok()?)
}

pub fn parse(d: &[u8]) -> Option<PriceUpdate> {
    if d.len() < 8 || d[..8] != PRICE_UPDATE_DISC {
        return None;
    }
    let mut o = 8 + 32;
    let fully_verified = match *d.get(o)? {
        0 => {
            o += 2;
            false
        }
        1 => {
            o += 1;
            true
        }
        _ => return None,
    };
    let bytes = |o: usize, n: usize| d.get(o..o + n);
    let feed_id: [u8; 32] = bytes(o, 32)?.try_into().ok()?;
    o += 32;
    let price = i64::from_le_bytes(bytes(o, 8)?.try_into().ok()?);
    let conf = u64::from_le_bytes(bytes(o + 8, 8)?.try_into().ok()?);
    let expo = i32::from_le_bytes(bytes(o + 16, 4)?.try_into().ok()?);
    let publish_time = i64::from_le_bytes(bytes(o + 20, 8)?.try_into().ok()?);
    let prev_publish_time = i64::from_le_bytes(bytes(o + 28, 8)?.try_into().ok()?);
    Some(PriceUpdate { fully_verified, feed_id, price, conf, expo, publish_time, prev_publish_time })
}

/// Bring `value * 10^from` to exponent `to` (to <= from), in i128.
fn rescale(value: i64, from: i32, to: i32) -> Option<i128> {
    let shift = u32::try_from(from - to).ok()?;
    (value as i128).checked_mul(10i128.checked_pow(shift)?)
}

/// Whether the price meets the strike, compared at the finer of the two
/// exponents. None when the numbers can't be compared (overflow, bad type):
/// the leg then doesn't settle rather than settling NO by accident.
pub fn strike_holds(price: i64, price_expo: i32, strike_type: u8, floor: i64, cap: i64, strike_expo: i32) -> Option<bool> {
    let e = price_expo.min(strike_expo);
    let (p, f, c) = (rescale(price, price_expo, e)?, rescale(floor, strike_expo, e)?, rescale(cap, strike_expo, e)?);
    match strike_type {
        crate::strike::GREATER => Some(p > f),
        crate::strike::BETWEEN => Some(p >= f && p <= c),
        crate::strike::LESS => Some(p < c),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn update(full: bool, feed: [u8; 32], price: i64, conf: u64, expo: i32, publish_time: i64) -> Vec<u8> {
        update_after(full, feed, price, conf, expo, publish_time, publish_time - 1)
    }

    pub fn update_after(full: bool, feed: [u8; 32], price: i64, conf: u64, expo: i32, publish_time: i64, prev: i64) -> Vec<u8> {
        let mut d = PRICE_UPDATE_DISC.to_vec();
        d.extend_from_slice(&[7u8; 32]);
        if full {
            d.push(1);
        } else {
            d.extend_from_slice(&[0, 3]);
        }
        d.extend_from_slice(&feed);
        d.extend_from_slice(&price.to_le_bytes());
        d.extend_from_slice(&conf.to_le_bytes());
        d.extend_from_slice(&expo.to_le_bytes());
        d.extend_from_slice(&publish_time.to_le_bytes());
        d.extend_from_slice(&prev.to_le_bytes());
        d.extend_from_slice(&[0u8; 8 * 3]);
        d
    }

    #[test]
    fn parses_full_and_partial() {
        let feed = [9u8; 32];
        let p = parse(&update(true, feed, 6_689_447_500, 3_000_000, -8, 1_700_000_000)).unwrap();
        assert!(p.fully_verified);
        assert_eq!((p.feed_id, p.price, p.conf, p.expo, p.publish_time), (feed, 6_689_447_500, 3_000_000, -8, 1_700_000_000));
        assert_eq!(p.prev_publish_time, 1_699_999_999);
        let q = parse(&update(false, feed, 1, 1, -8, 5)).unwrap();
        assert!(!q.fully_verified);
        assert_eq!(q.price, 1);
        let mut bad = update(true, feed, 1, 1, -8, 5);
        bad[0] ^= 1;
        assert!(parse(&bad).is_none());
        assert!(parse(&update(true, feed, 1, 1, -8, 5)[..60]).is_none());
    }

    #[test]
    fn strikes_compare_across_exponents() {
        // SOL above $99.99 (strike at expo -2) against a price at expo -8.
        assert_eq!(Some(true), strike_holds(10_000_000_000, -8, crate::strike::GREATER, 9_999, 0, -2));
        assert_eq!(Some(false), strike_holds(9_999_000_000, -8, crate::strike::GREATER, 9_999, 0, -2));
        // BTC between $60,000.00 and $64,999.99, inclusive.
        assert_eq!(Some(true), strike_holds(6_000_000_000_000, -8, crate::strike::BETWEEN, 6_000_000, 6_499_999, -2));
        assert_eq!(Some(true), strike_holds(6_499_999_000_000, -8, crate::strike::BETWEEN, 6_000_000, 6_499_999, -2));
        assert_eq!(Some(false), strike_holds(6_500_000_000_000, -8, crate::strike::BETWEEN, 6_000_000, 6_499_999, -2));
        assert_eq!(Some(true), strike_holds(1, 0, crate::strike::LESS, 0, 2, 0));
        assert_eq!(Some(false), strike_holds(2, 0, crate::strike::LESS, 0, 2, 0));
        // A strike too big to rescale is refused, not read as NO.
        assert_eq!(None, strike_holds(1, -30, crate::strike::LESS, 0, i64::MAX, 0));
        assert_eq!(None, strike_holds(1, 0, 9, 0, 0, 0));
    }
}
