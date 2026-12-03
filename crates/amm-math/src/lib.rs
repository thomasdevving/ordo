//! Pricing math shared by the onchain program, tests and tooling.

pub mod fees;
pub mod fixed;
pub mod lmsr;
pub mod set;
mod tables;

pub use fees::{FeeSchedule, FeeSplit};
pub use lmsr::{MathError, PRICE_ONE};
pub use set::OutcomeSet;
