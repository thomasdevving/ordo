/**
 * Float mirror of the onchain pricing, for quotes and UI. Fee arithmetic is
 * integer and matches the program exactly; LMSR costs agree with the program
 * to well under a cent, and the program's result is what settles.
 */
import { tradingEnd, type Cluster, type LiveMarket } from "./accounts";
import type { ClusterParams } from "./constants";
import { OutcomeSet } from "./outcome";

export const LEAN_ONE = 2 ** 40;
const CUTOFF = 44;

export function liquidityAt(b0: bigint, open: number, close: number, now: number, betaMinBps: number): number {
  const b = Number(b0);
  const floor = (b * betaMinBps) / 10_000;
  if (now <= open || close <= open) return b;
  if (now >= close) return floor;
  return Math.min(b, Math.max(floor, b * Math.sqrt((close - now) / (close - open))));
}

export function openingLiquidity(deposit: number, depthMult = 5, pMinPpm = 1000): number {
  return (depthMult * deposit) / Math.log(1_000_000 / pMinPpm);
}

/** Price of every state (invalid states 0), summing to 1. */
export function statePrices(base: bigint[], lean: bigint[], valid: OutcomeSet): number[] {
  const n = base.length;
  let top = -Infinity;
  for (let w = 0; w < n; w++) if (base[w] > 0n && valid.contains(w)) top = Math.max(top, Number(lean[w]) / LEAN_ONE);
  const weights = base.map((bw, w) => {
    if (bw === 0n || !valid.contains(w)) return 0;
    const d = top - Number(lean[w]) / LEAN_ONE;
    return d > CUTOFF ? 0 : Number(bw) * Math.exp(-d);
  });
  const total = weights.reduce((a, b) => a + b, 0);
  return weights.map((x) => x / total);
}

export function setPrice(prices: number[], set: OutcomeSet): number {
  return prices.reduce((acc, p, w) => (set.contains(w) ? acc + p : acc), 0);
}

/** Marginal YES price of each leg. */
export function legPrices(prices: number[], numLegs: number): number[] {
  return Array.from({ length: numLegs }, (_, i) => setPrice(prices, OutcomeSet.leg(numLegs, i, true)));
}

/** b * ln(1 - P + P e^(x/b)), x in shares (any unit, same as b). */
export function tradeCost(p: number, x: number, b: number): number {
  if (x === 0) return 0;
  return b * Math.log(1 - p + p * Math.exp(x / b));
}

/** Shares for a pre-fee LMSR cost c (negative c sells). Null if unreachable. */
export function sharesForCost(p: number, c: number, b: number): number | null {
  const num = Math.exp(c / b) - 1 + p;
  if (num <= 0) return null;
  return b * Math.log(num / p);
}

/** Price of S after trading x shares at depth b. */
export function priceAfter(p: number, x: number, b: number): number {
  const e = Math.exp(x / b);
  return (p * e) / (1 - p + p * e);
}

/** Fee rate in micro-bps; same integer steps as amm_math::fees. */
export function feeRateMicroBps(params: ClusterParams, shares: bigint, b: bigint, debtAfter: bigint, exposureCap: bigint): bigint {
  const M = 1_000_000n;
  const bb = b > 0n ? b : 1n;
  const size = (BigInt(params.sizeFeeBps) * M * shares) / bb;
  let capped = BigInt(params.baseFeeBps) * M + size;
  const cap = BigInt(params.feeCapBps) * M;
  if (capped > cap) capped = cap;
  let surcharge = 0n;
  if (exposureCap > 0n) {
    let u = (debtAfter * M) / exposureCap;
    if (u > M) u = M;
    const start = BigInt(params.surchargeStartBps) * 100n;
    if (u > start && start < M) surcharge = BigInt(params.surchargeMaxBps) * (((u - start) * M) / (M - start));
  }
  return capped + surcharge;
}

export function feeFor(rateMicroBps: bigint, notional: bigint): bigint {
  const denom = 10_000n * 1_000_000n;
  return (notional * rateMicroBps + denom - 1n) / denom;
}

export interface FeeSplit {
  total: bigint;
  vault: bigint;
  protocol: bigint;
  integrator: bigint;
}

export function splitFee(total: bigint, vaultBps: number, integratorBps: number, hasIntegrator: boolean): FeeSplit {
  const protocolAll = (total * BigInt(10_000 - vaultBps)) / 10_000n;
  const integrator = hasIntegrator ? (protocolAll * BigInt(integratorBps)) / 10_000n : 0n;
  return { total, vault: total - protocolAll, protocol: protocolAll - integrator, integrator };
}

export type TradeSide = "buy" | "sell";

export interface QuoteRequest {
  set: OutcomeSet;
  side: TradeSide;
  /** Shares, or USDC (pre-fee LMSR cost) when byAmount. Base units. */
  quantity: bigint;
  byAmount: boolean;
  now: number;
  vaultFeeBps?: number;
  integratorShareBps?: number;
  hasIntegrator?: boolean;
  /** Shares already held in this outcome set (needed for sells). */
  held?: bigint;
  /** The cluster's live account, when it has gone live. */
  live?: LiveMarket | null;
}

export interface Quote {
  ok: boolean;
  reason?: string;
  shares: bigint;
  /** LMSR cost before fees; negative for sells. */
  cost: bigint;
  fee: FeeSplit;
  /** What the trader pays (buys) or receives (sells), fees included. */
  total: bigint;
  priceBefore: number;
  priceAfter: number;
  /** Price paid per share including fees. */
  avgPrice: number;
  /** Fair odds: the pre-trade price as decimal odds. */
  fairOdds: number;
  b: number;
  clippedBy?: "size" | "exposure" | "position" | "solvency";
  /** States the vault owes most on after this trade, for the solvency view. */
  maxLiabilityAfter: bigint;
}

/** Replicates the program's trade fill so the UI can quote before signing. */
export function quoteTrade(cluster: Cluster, req: QuoteRequest): Quote {
  const live = cluster.live ? req.live : null;
  const inPlay = !!live && req.now >= cluster.closeTime;
  // In play, the live fee sits on top of the base fee (and lifts the cap with it).
  const p =
    inPlay && live
      ? {
          ...cluster.params,
          baseFeeBps: Math.min(10_000, cluster.params.baseFeeBps + live.liveFeeBps),
          feeCapBps: Math.min(10_000, cluster.params.feeCapBps + live.liveFeeBps),
        }
      : cluster.params;
  const b = liquidityAt(cluster.b0, cluster.openTime, cluster.closeTime, req.now, p.betaMinBps);
  const bBig = BigInt(Math.floor(b));
  const prices = statePrices(cluster.base, cluster.lean, cluster.valid);
  const P = setPrice(prices, req.set);
  const maxX = Math.floor((b * p.maxTradeBBps) / 10_000);
  const cash = cluster.cash;
  const exposureCap = (cash * BigInt(p.exposureLimitBps)) / 10_000n;
  let maxIn = -(2n ** 63n);
  let maxOut = -(2n ** 63n);
  for (let w = 0; w < cluster.numStates; w++) {
    if (!cluster.valid.contains(w)) continue;
    const l = cluster.liability[w];
    if (req.set.contains(w)) maxIn = l > maxIn ? l : maxIn;
    else maxOut = l > maxOut ? l : maxOut;
  }
  const fail = (reason: string): Quote => ({
    ok: false,
    reason,
    shares: 0n,
    cost: 0n,
    fee: { total: 0n, vault: 0n, protocol: 0n, integrator: 0n },
    total: 0n,
    priceBefore: P,
    priceAfter: P,
    avgPrice: 0,
    fairOdds: P > 0 ? 1 / P : Infinity,
    b,
    maxLiabilityAfter: maxIn > maxOut ? maxIn : maxOut,
  });
  const validSet = cluster.valid;
  if (req.set.isEmpty() || !req.set.andNot(validSet).isEmpty() || validSet.andNot(req.set).isEmpty())
    return fail("outcome set must contain a valid state and leave one out");
  if (cluster.live && !req.live) return fail("live state not loaded");
  if (cluster.status !== 1 || req.now >= tradingEnd(cluster, live)) return fail("trading is closed");
  if (live?.suspended) return fail("betting is paused while the price catches up");
  if (inPlay && live && req.now - live.freshAt > live.maxStale) return fail("waiting for a fresh in-play price");

  const vaultBps = req.vaultFeeBps ?? 8000;
  const integBps = req.integratorShareBps ?? 5000;
  const hasInteg = req.hasIntegrator ?? false;
  let clippedBy: Quote["clippedBy"];
  let wantsAll = false;
  let x: number;
  let debtAfter = 0n;
  let cap = 0n;

  if (req.side === "buy") {
    if (req.byAmount) {
      const budget = Number(req.quantity);
      x = budget >= tradeCost(P, maxX, b) ? maxX : Math.floor(sharesForCost(P, budget, b) ?? 0);
    } else x = Number(req.quantity);
    if (x > maxX) {
      x = maxX;
      clippedBy = "size";
    }
    const room = Number(exposureCap - maxIn);
    if (room <= 0) return fail("the vault already owes its exposure limit on this outcome");
    if (x > room) {
      x = room;
      clippedBy = "exposure";
    }
    debtAfter = maxIn + BigInt(x);
    cap = exposureCap;
  } else {
    const held = Number(req.held ?? 0n);
    if (held <= 0) return fail("no shares to sell");
    let s = req.byAmount ? sharesForCost(P, -Number(req.quantity), b) : -Number(req.quantity);
    s = s === null ? held : Math.ceil(-s);
    wantsAll = s >= held;
    if (s > held) {
      s = held;
      clippedBy = "position";
    }
    if (s > maxX) {
      s = maxX;
      clippedBy = "size";
    }
    // Solvency: cash after the sale must still cover every valid state.
    const solvent = (sh: number) => {
      const c = tradeCost(P, -sh, b);
      const f = splitFee(feeFor(feeRateMicroBps(p, BigInt(sh), bBig, 0n, 0n), BigInt(Math.ceil(-c))), vaultBps, integBps, hasInteg);
      const newCash = Number(cash) + c + Number(f.vault);
      return newCash >= Math.max(Number(maxOut), Number(maxIn) - sh);
    };
    if (!solvent(s)) {
      let lo = 0;
      let hi = s;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (solvent(mid)) lo = mid;
        else hi = mid;
      }
      s = lo;
      clippedBy = "solvency";
    }
    x = -s;
  }
  if (x === 0) return fail("trade is too small");

  const costF = tradeCost(P, x, b);
  const cost = BigInt(Math.ceil(costF)) + 1n;
  const absCost = cost < 0n ? -cost : cost;
  const fee = splitFee(feeFor(feeRateMicroBps(p, BigInt(Math.abs(x)), bBig, debtAfter > 0n ? debtAfter : 0n, cap), absCost), vaultBps, integBps, hasInteg);
  const closes = req.side === "sell" && (wantsAll || BigInt(-x) === (req.held ?? 0n));
  if (absCost < p.minTrade && !closes) return fail(clippedBy === "exposure" ? "the vault already owes its exposure limit on this outcome" : "below the 1 USDC minimum");
  const total = req.side === "buy" ? absCost + fee.total : absCost - fee.total;
  const after = priceAfter(P, x, b);
  return {
    ok: true,
    shares: BigInt(x),
    cost,
    fee,
    total,
    priceBefore: P,
    priceAfter: after,
    avgPrice: Number(total) / Math.abs(x),
    fairOdds: 1 / P,
    b,
    clippedBy,
    maxLiabilityAfter: (() => {
      const inAfter = maxIn + BigInt(x);
      return inAfter > maxOut ? inAfter : maxOut;
    })(),
  };
}

/**
 * The cluster as the program leaves it after filling `q` on `set`: lean and
 * liability move on the states in the set, cash takes the cost and the vault's
 * fee. Lets a second trade in the same transaction be quoted against the first.
 */
export function applyQuote(cluster: Cluster, set: OutcomeSet, q: Quote): Cluster {
  if (!q.ok) return cluster;
  const b = BigInt(Math.floor(q.b));
  const num = q.shares * BigInt(LEAN_ONE);
  const dl = num >= 0n ? (num + b - 1n) / b : (num - b + 1n) / b;
  const lean = cluster.lean.map((l, w) => (set.contains(w) ? l + dl : l));
  const liability = cluster.liability.map((l, w) => (set.contains(w) ? l + q.shares : l));
  return { ...cluster, lean, liability, cash: cluster.cash + q.cost + q.fee.vault };
}

/** LP view: worst case, expected value and the v0.1 loss bound. */
export function lpSummary(cluster: Cluster) {
  const prices = statePrices(cluster.base, cluster.lean, cluster.valid);
  let worst = 0n;
  let expected = 0;
  for (let w = 0; w < cluster.numStates; w++) {
    if (!cluster.valid.contains(w)) continue;
    const l = cluster.liability[w];
    if (l > worst) worst = l;
    expected += prices[w] * Number(l);
  }
  const pMin = cluster.params.pMinPpm / 1_000_000;
  const b0 = Number(cluster.b0);
  return {
    cash: cluster.cash,
    worstCasePayout: worst,
    /** Cash left for LPs if the worst state happens. */
    worstCaseLpValue: cluster.cash - worst,
    /** Cash minus the market's expected payout. */
    expectedLpValue: Number(cluster.cash) - expected,
    /** v0.1 reference bound: b0 * ln(1 / p_min). */
    lossBound: b0 * Math.log(1 / pMin),
    deposits: cluster.totalLpShares,
  };
}

/**
 * Max loss shown before depositing. With the default depth multiplier the
 * LMSR bound b0 * ln(1 / p_min) is six times the deposit, so the deposit is
 * the binding cap; the exposure limit keeps realised losses far below it.
 */
export function maxLossForDeposit(deposit: number, depthMult = 5, pMinPpm = 1000) {
  const b0 = openingLiquidity(deposit, depthMult, pMinPpm);
  return { b0, bound: Math.min(deposit, b0 * Math.log(1_000_000 / pMinPpm)), hardCap: deposit };
}
