/**
 * In-memory cluster that applies trades the way the program's trade
 * instruction does. Quotes come from the SDK's quoteTrade, so the numbers
 * shown before a trade are the numbers applied by it.
 */
import {
  legPrices,
  liquidityAt,
  OutcomeSet,
  quoteTrade,
  setPrice,
  statePrices,
  tradingEnd,
  type Cluster,
  type LiveMarket,
  type Quote,
  type TradeSide,
} from "@predictorial/sdk";

export type Address = Cluster["creator"];

export const LEAN_SHIFT = 40n;
export const YOU = "you";

export interface LegInfo {
  name: string;
  /** Axis label for the heat map. */
  short?: string;
  ticker: string;
  yesLabel: string;
  noLabel: string;
}

export interface SimPosition {
  owner: string;
  set: OutcomeSet;
  shares: bigint;
  /** Sum of LMSR costs (negative for sells), as Position.net_cost. */
  netCost: bigint;
  feesPaid: bigint;
}

export interface TradeRecord {
  owner: string;
  set: OutcomeSet;
  side: TradeSide;
  shares: bigint;
  cost: bigint;
  fee: bigint;
  priceBefore: number;
  priceAfter: number;
  at: number;
}

export interface Payout {
  owner: string;
  set: OutcomeSet;
  shares: bigint;
  amount: bigint;
}

export interface Settlement {
  state: number;
  reserved: bigint;
  lpPool: bigint;
  payouts: Payout[];
}

export interface Sim {
  address: Address;
  title: string;
  subtitle: string;
  source: "sim" | "live";
  legs: LegInfo[];
  cluster: Cluster;
  /** In-play account of a live pool. */
  live?: LiveMarket | null;
  now: number;
  positions: SimPosition[];
  /** Traders without an entry here (the crowd) have unlimited funds. */
  wallets: Record<string, bigint>;
  /** Vault's share of fees collected while this sim ran. */
  vaultFees: bigint;
  lpDeposit: bigint;
  settlement: Settlement | null;
  trades: TradeRecord[];
}

export interface TradeOptions {
  integrator?: boolean;
}

export type TradeResult = { ok: true; sim: Sim; quote: Quote } | { ok: false; reason: string; quote?: Quote };

// ---- program mirrors -------------------------------------------------------

export function isqrt(v: bigint): bigint {
  if (v < 2n) return v;
  let x = 1n << BigInt(Math.ceil(v.toString(2).length / 2));
  for (;;) {
    const y = (x + v / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/** Integer b(t), as lmsr::liquidity_at. */
export function programLiquidity(c: Cluster, now: number): bigint {
  const b0 = c.b0;
  const floor = (b0 * BigInt(c.params.betaMinBps)) / 10_000n;
  if (now <= c.openTime || c.closeTime <= c.openTime) return b0;
  if (now >= c.closeTime) return floor;
  const rem = BigInt(Math.floor(c.closeTime - now));
  const span = BigInt(c.closeTime - c.openTime);
  const scaled = isqrt(((b0 * b0) / span) * rem);
  const v = scaled > floor ? scaled : floor;
  return v < b0 ? v : b0;
}

/** (x << 40) / b rounded away from zero, as lmsr::lean_delta. */
export function leanDelta(x: bigint, b: bigint): bigint {
  const num = x << LEAN_SHIFT;
  return num >= 0n ? (num + b - 1n) / b : (num - b + 1n) / b;
}

export function maxLiability(c: Cluster): bigint {
  let m = 0n;
  for (let w = 0; w < c.numStates; w++) if (c.valid.contains(w) && c.liability[w] > m) m = c.liability[w];
  return m;
}

export function exposureCap(c: Cluster): bigint {
  return (c.cash * BigInt(c.params.exposureLimitBps)) / 10_000n;
}

// ---- reads -----------------------------------------------------------------

export function prices(sim: Sim): number[] {
  const c = sim.cluster;
  return statePrices(c.base, c.lean, c.valid);
}

export function marginals(sim: Sim): number[] {
  return legPrices(prices(sim), sim.cluster.numLegs);
}

export function priceOf(sim: Sim, set: OutcomeSet): number {
  return setPrice(prices(sim), set);
}

export function currentB(sim: Sim): number {
  const c = sim.cluster;
  return liquidityAt(c.b0, c.openTime, c.closeTime, sim.now, c.params.betaMinBps);
}

export function isOpen(sim: Sim): boolean {
  return sim.cluster.status === 1 && sim.now < tradingEnd(sim.cluster, sim.live) && !sim.settlement;
}

export function positionOf(sim: Sim, owner: string, set: OutcomeSet): SimPosition | undefined {
  return sim.positions.find((p) => p.owner === owner && p.set.equals(set));
}

export function walletOf(sim: Sim, owner: string): bigint | null {
  return owner in sim.wallets ? sim.wallets[owner] : null;
}

// ---- quotes ----------------------------------------------------------------

export function quote(sim: Sim, set: OutcomeSet, side: TradeSide, quantity: bigint, held?: bigint, opts: TradeOptions = {}): Quote {
  return quoteTrade(sim.cluster, {
    set,
    side,
    quantity,
    byAmount: false,
    now: sim.now,
    held,
    hasIntegrator: opts.integrator ?? false,
    live: sim.live,
  });
}

/** Largest buy whose total (fees included) fits in `stake`. */
export function quoteForStake(sim: Sim, set: OutcomeSet, stake: bigint, opts: TradeOptions = {}): Quote {
  const top = quote(sim, set, "buy", 10n ** 15n, undefined, opts);
  if (!top.ok || top.total <= stake) return top;
  let lo = 0n;
  let hi = top.shares;
  let best: Quote | null = null;
  let last: Quote = top;
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    const q = quote(sim, set, "buy", mid, undefined, opts);
    last = q;
    if (!q.ok) {
      // Below the minimum: more shares are needed, not fewer.
      if (q.reason?.includes("minimum")) lo = mid;
      else return q;
    } else if (q.total <= stake) {
      lo = mid;
      best = q;
    } else hi = mid;
  }
  if (best) return { ...best, clippedBy: undefined };
  return last.ok ? { ...last, ok: false, reason: "below the 1 USDC minimum" } : last;
}

export function quoteCashOut(sim: Sim, pos: SimPosition): Quote {
  return quote(sim, pos.set, "sell", pos.shares, pos.shares);
}

// ---- writes ----------------------------------------------------------------

function cloneCluster(c: Cluster): Cluster {
  return { ...c, liability: [...c.liability], lean: [...c.lean], base: [...c.base] };
}

/** Apply a filled quote to a copy of the sim, exactly as the program does. */
export function applyQuote(sim: Sim, owner: string, set: OutcomeSet, side: TradeSide, q: Quote): TradeResult {
  if (!q.ok) return { ok: false, reason: q.reason ?? "quote failed", quote: q };
  const wallet = walletOf(sim, owner);
  if (side === "buy" && wallet !== null && wallet < q.total) return { ok: false, reason: "not enough USDC in the wallet", quote: q };

  const c = cloneCluster(sim.cluster);
  const b = programLiquidity(c, sim.now);
  const dl = leanDelta(q.shares, b);
  for (let w = 0; w < c.numStates; w++) {
    if (!set.contains(w)) continue;
    c.liability[w] += q.shares;
    c.lean[w] += dl;
  }
  c.cash = c.cash + q.cost + q.fee.vault;
  if (c.cash < maxLiability(c)) return { ok: false, reason: "trade would leave the vault insolvent", quote: q };
  c.protocolFees += q.fee.protocol;
  c.integratorFees += q.fee.integrator;
  c.volume += q.cost < 0n ? -q.cost : q.cost;
  c.tradeCount += 1n;

  const positions = sim.positions.map((p) => ({ ...p }));
  let pos = positions.find((p) => p.owner === owner && p.set.equals(set));
  if (!pos) {
    pos = { owner, set, shares: 0n, netCost: 0n, feesPaid: 0n };
    positions.push(pos);
  }
  pos.shares += q.shares;
  pos.netCost += q.cost;
  pos.feesPaid += q.fee.total;

  const wallets = { ...sim.wallets };
  if (wallet !== null) wallets[owner] = side === "buy" ? wallet - q.total : wallet + q.total;

  const record: TradeRecord = {
    owner,
    set,
    side,
    shares: q.shares,
    cost: q.cost,
    fee: q.fee.total,
    priceBefore: q.priceBefore,
    priceAfter: q.priceAfter,
    at: sim.now,
  };
  return {
    ok: true,
    quote: q,
    sim: {
      ...sim,
      cluster: c,
      positions: positions.filter((p) => p.shares > 0n || p.owner === YOU),
      wallets,
      vaultFees: sim.vaultFees + q.fee.vault,
      trades: [record, ...sim.trades].slice(0, 200),
    },
  };
}

export function buyShares(sim: Sim, owner: string, set: OutcomeSet, shares: bigint, opts: TradeOptions = {}): TradeResult {
  return applyQuote(sim, owner, set, "buy", quote(sim, set, "buy", shares, undefined, opts));
}

export function buyStake(sim: Sim, owner: string, set: OutcomeSet, stake: bigint, opts: TradeOptions = {}): TradeResult {
  return applyQuote(sim, owner, set, "buy", quoteForStake(sim, set, stake, opts));
}

export function sell(sim: Sim, owner: string, set: OutcomeSet, shares: bigint): TradeResult {
  const pos = positionOf(sim, owner, set);
  if (!pos || pos.shares === 0n) return { ok: false, reason: "no shares to sell" };
  return applyQuote(sim, owner, set, "sell", quote(sim, set, "sell", shares, pos.shares));
}

export function cashOut(sim: Sim, owner: string, set: OutcomeSet): TradeResult {
  const pos = positionOf(sim, owner, set);
  if (!pos || pos.shares === 0n) return { ok: false, reason: "no shares to sell" };
  return sell(sim, owner, set, pos.shares);
}

export function setClock(sim: Sim, now: number): Sim {
  return { ...sim, now };
}

/** Resolve to a realized state: winners get one USDC per share, LPs the rest. */
export function settle(sim: Sim, state: number): Sim {
  const c = cloneCluster(sim.cluster);
  if (!c.valid.contains(state)) throw new Error("cannot settle on an invalid state");
  const reserved = c.liability[state] > 0n ? c.liability[state] : 0n;
  if (c.cash < reserved) throw new Error("vault cannot cover the realized state");
  c.reserved = reserved;
  c.lpPayoutPool = c.cash - reserved;
  c.lpSharesOutstanding = c.totalLpShares;
  c.realizedState = state;
  c.status = 3;
  c.statusName = "settled";
  c.resolvedAt = sim.now;
  const payouts: Payout[] = sim.positions
    .filter((p) => p.shares > 0n)
    .map((p) => ({ owner: p.owner, set: p.set, shares: p.shares, amount: p.set.contains(state) ? p.shares : 0n }));
  const wallets = { ...sim.wallets };
  for (const p of payouts) if (p.owner in wallets) wallets[p.owner] += p.amount;
  return { ...sim, cluster: c, wallets, settlement: { state, reserved, lpPool: c.lpPayoutPool, payouts } };
}

// ---- LP --------------------------------------------------------------------

/** What the LP pool is worth if the cluster settled on each state now. */
export function lpValueByState(sim: Sim): { state: number; value: bigint; pnl: bigint }[] {
  const c = sim.cluster;
  const out: { state: number; value: bigint; pnl: bigint }[] = [];
  for (let w = 0; w < c.numStates; w++) {
    if (!c.valid.contains(w)) continue;
    const l = c.liability[w] > 0n ? c.liability[w] : 0n;
    const value = c.cash - l;
    out.push({ state: w, value, pnl: value - sim.lpDeposit });
  }
  return out;
}

// ---- crowd flow ------------------------------------------------------------

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random combo over one to three legs, restricted to valid states. */
export function randomSet(sim: Sim, rand: () => number): OutcomeSet | null {
  const k = sim.cluster.numLegs;
  const conds: Record<number, boolean> = {};
  const n = 1 + Math.floor(rand() * Math.min(3, k));
  for (let i = 0; i < n; i++) conds[Math.floor(rand() * k)] = rand() < 0.5;
  const set = OutcomeSet.combo(k, conds, sim.cluster.valid);
  if (set.isEmpty() || sim.cluster.valid.andNot(set).isEmpty()) return null;
  return set;
}

/** Random trades by other traders, so the book and the heat map have something on them. */
export function crowdFlow(sim: Sim, count: number, rand: () => number = Math.random): Sim {
  let s = sim;
  for (let i = 0; i < count; i++) {
    const owner = `trader-${1 + Math.floor(rand() * 12)}`;
    const mine = s.positions.filter((p) => p.owner === owner && p.shares > 0n);
    let r: TradeResult | null = null;
    if (mine.length && rand() < 0.25) {
      const pos = mine[Math.floor(rand() * mine.length)];
      const part = rand() < 0.5 ? pos.shares : (pos.shares * BigInt(1 + Math.floor(rand() * 9))) / 10n;
      r = sell(s, owner, pos.set, part > 0n ? part : pos.shares);
    } else {
      const set = randomSet(s, rand);
      if (!set) continue;
      const stake = BigInt(Math.round((2 + rand() ** 2 * 250) * 1e6));
      r = buyStake(s, owner, set, stake, { integrator: rand() < 0.3 });
    }
    if (r.ok) s = r.sim;
  }
  return s;
}
