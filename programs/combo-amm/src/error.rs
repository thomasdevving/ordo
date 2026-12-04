use anchor_lang::prelude::*;

#[error_code]
pub enum AmmError {
    #[msg("Signer is not allowed to do this")]
    Unauthorized,
    #[msg("Invalid parameters")]
    InvalidParameters,
    #[msg("Cluster must have between 1 and 8 legs")]
    InvalidLegCount,
    #[msg("Leg account does not match the cluster")]
    LegMismatch,
    #[msg("Ledger account failed the DFlow layout checks")]
    LedgerLayout,
    #[msg("Ledger account is not the one registered for this leg")]
    LedgerMismatch,
    #[msg("Ledger already holds a result")]
    LedgerAlreadySettled,
    #[msg("Prior must sum to one, give every valid state at least p_min and invalid states zero")]
    InvalidPrior,
    #[msg("Base update moves a state further than allowed")]
    BaseMoveTooLarge,
    #[msg("Cluster is not in the required stage")]
    WrongStatus,
    #[msg("Trading is closed for this cluster")]
    TradingClosed,
    #[msg("Close time has not been reached")]
    TooEarly,
    #[msg("Outcome set must contain a valid state, leave one out, and only use valid states")]
    InvalidOutcomeSet,
    #[msg("Outcome set hash does not match")]
    OutcomeHashMismatch,
    #[msg("Trade is below the minimum size")]
    TradeTooSmall,
    #[msg("Vault already owes the exposure limit on this outcome")]
    ExposureLimit,
    #[msg("Price moved past the slippage limit")]
    SlippageExceeded,
    #[msg("Position has no shares to sell")]
    NothingToSell,
    #[msg("Trade would leave the vault unable to pay")]
    Insolvent,
    #[msg("Not every leg has a result yet")]
    NotResolved,
    #[msg("Nothing to claim")]
    NothingToClaim,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Token account has the wrong mint or owner")]
    BadTokenAccount,
    #[msg("Vault has no liquidity")]
    NoLiquidity,
    #[msg("In-play trading is paused while the price catches up")]
    LiveSuspended,
    #[msg("In-play price is out of date")]
    PriceStale,
    #[msg("Live cluster needs its live account")]
    LiveAccountMissing,
    #[msg("In-play window is out of range")]
    LiveWindowInvalid,
    #[msg("A hedge must improve the vault's worst case")]
    HedgeDoesNotHelp,
    #[msg("A hedge may not cost more than the pool's own price for that pick")]
    HedgeTooExpensive,
    #[msg("Redeem the vault's hedges first")]
    HedgesOutstanding,
    #[msg("A trader can't be their own integrator")]
    SelfReferral,
}

impl From<amm_math::MathError> for AmmError {
    fn from(_: amm_math::MathError) -> Self {
        AmmError::MathOverflow
    }
}
