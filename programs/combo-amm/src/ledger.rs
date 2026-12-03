//! DFlow market ledger layout, reverse-engineered from mainnet (568 bytes).

use anchor_lang::prelude::*;

pub const LEDGER_LEN: usize = 568;
pub const TAG_OFFSET: usize = 0;
pub const TAG: u64 = 16;
pub const SETTLEMENT_VAULT_OFFSET: usize = 200;
pub const YES_MINT_OFFSET: usize = 488;
pub const RESULT_OFFSET: usize = 561;
pub const SETTLED_FLAG_OFFSET: usize = 563;
pub const PAYOUT_OFFSET: usize = 564;

pub const RESULT_OPEN: u8 = 0;
pub const RESULT_YES: u8 = b'Y';
pub const RESULT_NO: u8 = b'N';
pub const RESULT_SCALAR: u8 = b'S';

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LedgerView {
    pub yes_mint: Pubkey,
    pub settlement_vault: Pubkey,
    pub result: u8,
    pub settled_flag: u8,
    /// YES payout in 1/10,000 of $1.
    pub yes_payout: u32,
}

/// Owner, size and tag checks plus the fields the AMM reads. Returns None when
/// the account does not look like a DFlow ledger.
pub fn read_ledger(info: &AccountInfo, ledger_program: &Pubkey) -> Option<LedgerView> {
    if info.owner != ledger_program {
        return None;
    }
    let data = info.try_borrow_data().ok()?;
    parse(&data)
}

pub fn parse(data: &[u8]) -> Option<LedgerView> {
    if data.len() != LEDGER_LEN {
        return None;
    }
    let tag = u64::from_le_bytes(data[TAG_OFFSET..TAG_OFFSET + 8].try_into().ok()?);
    if tag != TAG {
        return None;
    }
    let pk = |o: usize| Pubkey::try_from(&data[o..o + 32]).ok();
    Some(LedgerView {
        yes_mint: pk(YES_MINT_OFFSET)?,
        settlement_vault: pk(SETTLEMENT_VAULT_OFFSET)?,
        result: data[RESULT_OFFSET],
        settled_flag: data[SETTLED_FLAG_OFFSET],
        yes_payout: u32::from_le_bytes(data[PAYOUT_OFFSET..PAYOUT_OFFSET + 4].try_into().ok()?),
    })
}

/// What resolve makes of one leg.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegOutcome {
    Yes,
    No,
    /// Not settled yet: wait (or void after the grace period).
    Pending,
    /// Scalar, unknown byte, or a settled flag without a result: void.
    Unexpected,
}

pub fn classify(view: &LedgerView) -> LegOutcome {
    match (view.settled_flag, view.result) {
        (0, RESULT_OPEN) => LegOutcome::Pending,
        (0, _) => LegOutcome::Pending,
        (1, RESULT_YES) => LegOutcome::Yes,
        (1, RESULT_NO) => LegOutcome::No,
        _ => LegOutcome::Unexpected,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ledger(mint: Pubkey, result: u8, flag: u8) -> Vec<u8> {
        let mut d = vec![0u8; LEDGER_LEN];
        d[0..8].copy_from_slice(&TAG.to_le_bytes());
        d[YES_MINT_OFFSET..YES_MINT_OFFSET + 32].copy_from_slice(mint.as_ref());
        d[RESULT_OFFSET] = result;
        d[SETTLED_FLAG_OFFSET] = flag;
        d
    }

    #[test]
    fn parses_and_classifies() {
        let mint = Pubkey::new_unique();
        let v = parse(&ledger(mint, b'Y', 1)).unwrap();
        assert_eq!(v.yes_mint, mint);
        assert_eq!(classify(&v), LegOutcome::Yes);
        assert_eq!(classify(&parse(&ledger(mint, b'N', 1)).unwrap()), LegOutcome::No);
        assert_eq!(classify(&parse(&ledger(mint, 0, 0)).unwrap()), LegOutcome::Pending);
        assert_eq!(classify(&parse(&ledger(mint, b'S', 1)).unwrap()), LegOutcome::Unexpected);
        assert_eq!(classify(&parse(&ledger(mint, b'?', 1)).unwrap()), LegOutcome::Unexpected);
        assert_eq!(classify(&parse(&ledger(mint, 0, 1)).unwrap()), LegOutcome::Unexpected);
    }

    #[test]
    fn rejects_bad_layout() {
        let mint = Pubkey::new_unique();
        let mut d = ledger(mint, 0, 0);
        d[0] = 17;
        assert!(parse(&d).is_none());
        assert!(parse(&ledger(mint, 0, 0)[..567]).is_none());
    }
}
