import type { Address } from "@solana/kit";
import { eq, Reader, tickerString } from "./bytes";
import { MAX_LEGS, MAX_STATES, STATUS_NAMES, type ClusterParams, type ClusterStatus } from "./constants";
import idl from "./idl/combo_amm.json";
import { OutcomeSet } from "./outcome";

const DISC: Record<string, number[]> = Object.fromEntries(idl.accounts.map((a) => [a.name, a.discriminator]));

function check(data: Uint8Array, name: string) {
  if (!eq(data.subarray(0, 8), DISC[name])) throw new Error(`not a ${name} account`);
}

export interface Config {
  admin: Address;
  treasury: Address;
  usdcMint: Address;
  ledgerProgram: Address;
  vaultFeeBps: number;
  integratorShareBps: number;
}

export function decodeConfig(data: Uint8Array): Config {
  check(data, "Config");
  const r = new Reader(data, 8);
  return {
    admin: r.address(),
    treasury: r.address(),
    usdcMint: r.address(),
    ledgerProgram: r.address(),
    vaultFeeBps: r.u16(),
    integratorShareBps: r.u16(),
  };
}

export interface Leg {
  ledger: Address;
  yesMint: Address;
  ticker: string;
  kickoff: number;
}

export function decodeLeg(data: Uint8Array): Leg {
  check(data, "Leg");
  const r = new Reader(data, 8);
  return { ledger: r.address(), yesMint: r.address(), ticker: tickerString(r.bytes(48)), kickoff: Number(r.i64()) };
}

/** Byte offsets of the zero-copy Cluster account (including the discriminator). */
export const CLUSTER_LAYOUT = {
  size: 6736,
  creator: 8,
  keeper: 40,
  mint: 72,
  vault: 104,
  legs: 136,
  id: 392,
  valid: 400,
  base: 432,
  liability: 2480,
  lean: 4528,
  b0: 6576,
  params: 6704,
  realizedState: 6728,
  numLegs: 6730,
  live: 6735,
} as const;

export interface Cluster {
  creator: Address;
  keeper: Address;
  mint: Address;
  vault: Address;
  legs: Address[];
  id: bigint;
  valid: OutcomeSet;
  base: bigint[];
  liability: bigint[];
  lean: bigint[];
  b0: bigint;
  openTime: number;
  closeTime: number;
  resolvedAt: number;
  cash: bigint;
  protocolFees: bigint;
  integratorFees: bigint;
  totalLpShares: bigint;
  lpSharesOutstanding: bigint;
  lpPayoutPool: bigint;
  refundLiability: bigint;
  refundPool: bigint;
  reserved: bigint;
  volume: bigint;
  tradeCount: bigint;
  params: ClusterParams;
  realizedState: number;
  numLegs: number;
  numStates: number;
  status: ClusterStatus;
  statusName: (typeof STATUS_NAMES)[number];
  voidReason: number;
  /** In-play trading was turned on; trades and lifecycle calls must pass the live account. */
  live: boolean;
}

export function decodeCluster(data: Uint8Array): Cluster {
  check(data, "Cluster");
  if (data.length < CLUSTER_LAYOUT.size) throw new Error("cluster account too short");
  const r = new Reader(data, 8);
  const creator = r.address();
  const keeper = r.address();
  const mint = r.address();
  const vault = r.address();
  const legsAll = Array.from({ length: MAX_LEGS }, () => r.address());
  const id = r.u64();
  const valid = new OutcomeSet([r.u64(), r.u64(), r.u64(), r.u64()]);
  const base = Array.from({ length: MAX_STATES }, () => r.u64());
  const liability = Array.from({ length: MAX_STATES }, () => r.i64());
  const lean = Array.from({ length: MAX_STATES }, () => r.i64());
  const b0 = r.u64();
  const openTime = Number(r.i64());
  const closeTime = Number(r.i64());
  const resolvedAt = Number(r.i64());
  const cash = r.u64();
  const protocolFees = r.u64();
  const integratorFees = r.u64();
  const totalLpShares = r.u64();
  const lpSharesOutstanding = r.u64();
  const lpPayoutPool = r.u64();
  const refundLiability = r.u64();
  const refundPool = r.u64();
  const reserved = r.u64();
  const volume = r.u64();
  const tradeCount = r.u64();
  const minTrade = r.u64();
  const pMinPpm = r.u32();
  const [baseFeeBps, sizeFeeBps, feeCapBps, surchargeMaxBps, surchargeStartBps, exposureLimitBps, maxTradeBBps, betaMinBps, depthMult, maxBaseMoveBps] =
    Array.from({ length: 10 }, () => r.u16());
  const realizedState = r.u16();
  const numLegs = r.u8();
  const status = r.u8() as ClusterStatus;
  r.u8();
  r.u8();
  const voidReason = r.u8();
  const live = r.u8() === 1;
  const n = 1 << numLegs;
  return {
    creator,
    keeper,
    mint,
    vault,
    legs: legsAll.slice(0, numLegs),
    id,
    valid,
    base: base.slice(0, n),
    liability: liability.slice(0, n),
    lean: lean.slice(0, n),
    b0,
    openTime,
    closeTime,
    resolvedAt,
    cash,
    protocolFees,
    integratorFees,
    totalLpShares,
    lpSharesOutstanding,
    lpPayoutPool,
    refundLiability,
    refundPool,
    reserved,
    volume,
    tradeCount,
    params: {
      baseFeeBps,
      sizeFeeBps,
      feeCapBps,
      surchargeMaxBps,
      surchargeStartBps,
      exposureLimitBps,
      maxTradeBBps,
      betaMinBps,
      depthMult,
      maxBaseMoveBps,
      pMinPpm,
      minTrade,
    },
    realizedState,
    numLegs,
    numStates: n,
    status,
    statusName: STATUS_NAMES[status],
    voidReason,
    live,
  };
}

export interface LiveMarket {
  cluster: Address;
  /** Trading may continue past closeTime until this unix time. */
  liveUntil: number;
  /** When the keeper last posted a price. */
  freshAt: number;
  /** In-play trades fail once the price is older than this many seconds. */
  maxStale: number;
  liveFeeBps: number;
  suspended: boolean;
}

export function decodeLiveMarket(data: Uint8Array): LiveMarket {
  check(data, "LiveMarket");
  const r = new Reader(data, 8);
  return {
    cluster: r.address(),
    liveUntil: Number(r.i64()),
    freshAt: Number(r.i64()),
    maxStale: r.u32(),
    liveFeeBps: r.u16(),
    suspended: r.bool(),
  };
}

export type LivePhase = "pre-match" | "in-play" | "paused" | "stale" | "ended";

/**
 * When trading stops: closeTime, or the end of the in-play window. Clusters
 * that never went live, or whose live account isn't loaded, stop at closeTime.
 */
export function tradingEnd(cluster: Cluster, live: LiveMarket | null | undefined): number {
  return cluster.live && live ? Math.max(cluster.closeTime, live.liveUntil) : cluster.closeTime;
}

/** Where a live cluster stands at `now`, mirroring the program's trade checks. */
export function livePhase(cluster: Cluster, live: LiveMarket | null | undefined, now: number): LivePhase {
  if (cluster.status !== 1 || now >= tradingEnd(cluster, live)) return "ended";
  if (live?.suspended) return "paused";
  if (now < cluster.closeTime) return "pre-match";
  if (live && now - live.freshAt > live.maxStale) return "stale";
  return "in-play";
}

export interface Position {
  cluster: Address;
  owner: Address;
  outcomeSet: OutcomeSet;
  shares: bigint;
  netCost: bigint;
  feesPaid: bigint;
}

export const POSITION_OWNER_OFFSET = 40;
export const POSITION_CLUSTER_OFFSET = 8;

export function decodePosition(data: Uint8Array): Position {
  check(data, "Position");
  const r = new Reader(data, 8);
  return {
    cluster: r.address(),
    owner: r.address(),
    outcomeSet: new OutcomeSet([r.u64(), r.u64(), r.u64(), r.u64()]),
    shares: r.u64(),
    netCost: r.i64(),
    feesPaid: r.u64(),
  };
}

export interface LpPosition {
  cluster: Address;
  owner: Address;
  shares: bigint;
  deposited: bigint;
}

export function decodeLpPosition(data: Uint8Array): LpPosition {
  check(data, "LpPosition");
  const r = new Reader(data, 8);
  return { cluster: r.address(), owner: r.address(), shares: r.u64(), deposited: r.u64() };
}

export const ACCOUNT_DISCRIMINATORS = DISC;
