//! Combinatorial prediction AMM.
//!
//! Prices every combination of up to 8 related Kalshi yes/no markets from one
//! joint probability table per cluster, backs each cluster with one USDC vault,
//! and settles by reading DFlow's onchain market ledgers.

use anchor_lang::prelude::*;

pub mod constants;
pub mod error;
pub mod events;
pub mod ledger;
pub mod state;
pub mod token_util;

declare_id!("3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD");

#[program]
pub mod combo_amm {
    use super::*;
}
