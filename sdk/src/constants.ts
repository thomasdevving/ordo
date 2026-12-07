import { address, type Address } from "@solana/kit";
import idl from "./idl/combo_amm.json";

export const PROGRAM_ID: Address = address(idl.address);
/** PDA ["__event_authority"] of the program; signs the self-CPI that carries each event (emit_cpi). */
export const EVENT_AUTHORITY: Address = address("D1hbZbQputSAryWxTTr2aLrknBFqSyYQj9FVJDyEa5Qr");
/** Pyth's Solana receiver program: owner of every verified PriceUpdateV2 account. */
export const PYTH_RECEIVER_PROGRAM_ID: Address = address("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
export const LEDGER_MIRROR_PROGRAM_ID: Address = address("6wGrPDQSWTPToFXg4fTUTqbbyoQM7J8cojmroqMFoZYk");
export const DFLOW_PROGRAM_ID: Address = address("pReDicTmksnPfkfiz33ndSdbe2dY43KYPg4U2dbvHvb");
export const TOKEN_PROGRAM_ID: Address = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const SYSTEM_PROGRAM_ID: Address = address("11111111111111111111111111111111");
export const BPF_LOADER_UPGRADEABLE_ID: Address = address("BPFLoaderUpgradeab1e11111111111111111111111");
export const ATA_PROGRAM_ID: Address = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const USDC_MINT_MAINNET: Address = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

export const USDC_DECIMALS = 6;
export const USDC = 1_000_000n;
export const MAX_LEGS = 8;
export const MAX_STATES = 256;
export const RESOLVE_GRACE_SECONDS = 14 * 24 * 60 * 60;
/** Prices and base vectors are fixed point summing to 2^63. */
export const PRICE_ONE = 1n << 63n;

export const SEEDS = {
  config: "config",
  leg: "leg",
  cluster: "cluster",
  vault: "vault",
  lp: "lp",
  position: "pos",
  live: "live",
} as const;

/** In-play limits, as enforced by set_live. */
export const MAX_LIVE_SECONDS = 6 * 60 * 60;
export const MAX_LIVE_FEE_BPS = 1000;
export const MIN_STALE_SECONDS = 5;
export const MAX_STALE_SECONDS = 120;

export const ClusterStatus = {
  Funding: 0,
  Open: 1,
  Closed: 2,
  Settled: 3,
  Voided: 4,
} as const;
export type ClusterStatus = (typeof ClusterStatus)[keyof typeof ClusterStatus];

export const VoidReason = {
  Timeout: 0,
  ScalarOrUnknown: 1,
  Layout: 2,
  ImpossibleState: 3,
  NeverOpened: 4,
} as const;

export const STATUS_NAMES = ["funding", "open", "closed", "settled", "voided"] as const;

export interface ClusterParams {
  baseFeeBps: number;
  sizeFeeBps: number;
  feeCapBps: number;
  surchargeMaxBps: number;
  surchargeStartBps: number;
  exposureLimitBps: number;
  maxTradeBBps: number;
  betaMinBps: number;
  depthMult: number;
  maxBaseMoveBps: number;
  pMinPpm: number;
  minTrade: bigint;
}

/**
 * Values chosen by the pricing sweep of 6 December 2026 (services/backtest
 * `sweep`). Kalshi's real combo purchases were priced on back-test pools
 * loaded with simulated flow, and these are the settings that undercut
 * Kalshi's price on 2-pick combos up to $50, before kickoff and in play,
 * while LPs still earn and hold up best against informed traders. Deep pools
 * with no liquidity decay keep bets cheap; the size fee charges large bets,
 * and a surcharge near the exposure limit charges flow that piles onto one
 * outcome.
 */
export const DEFAULT_PARAMS: ClusterParams = {
  baseFeeBps: 250,
  sizeFeeBps: 2500,
  feeCapBps: 2000,
  surchargeMaxBps: 500,
  surchargeStartBps: 9800,
  exposureLimitBps: 3500,
  maxTradeBBps: 2500,
  betaMinBps: 10_000,
  depthMult: 20,
  maxBaseMoveBps: 2000,
  pMinPpm: 1000,
  minTrade: USDC,
};
