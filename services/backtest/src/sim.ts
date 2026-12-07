// Replays one real game through a pool. Everything that decides money is the
// production code: the SDK's trade quote (a mirror of the program's fill,
// fees and guards), the keeper's in-play repricing and pause rules, and the
// keeper's hedge planner. What is simulated is who bets, when and how much.
import {
  applyFloor,
  applyQuote,
  ClusterStatus,
  DEFAULT_PARAMS,
  legPrices,
  liquidityAt,
  openingLiquidity,
  OutcomeSet,
  quoteTrade,
  setPrice,
  statePrices,
  toBaseVector,
  tradingEnd,
  type Cluster,
  type ClusterParams,
  type LiveMarket,
  type Quote,
} from "@predictorial/sdk";
import { exposed, HEDGE_DEFAULTS, planVaultHedge } from "@predictorial/keeper/hedge";
import { fitToMids, LIVE_DEFAULTS, planLive, planPreGame, type LegQuote, type LiveMemo } from "@predictorial/keeper/live";
import { valueAt } from "./kalshi";
import { realizedState, type GameData } from "./game";

export const USDC = 1_000_000;
/** Seconds between the keeper's in-play polls. */
const POLL = 6;

export type TraderKind = "recreational" | "kalshi-arb" | "news" | "correlation" | "insider";

export interface Scenario {
  name: string;
  /** LP deposit, USDC. Production opens pools with 2,000. */
  deposit: number;
  /** Expected recreational stake per pool, USDC. */
  recVolume: number;
  /** Share of recreational stake placed in play. */
  recInPlay: number;
  /** Take bets in play (production: yes). */
  live: boolean;
  /** Keeper keeps the pool on Kalshi's price before the game too (production: yes, since 5 December). */
  preGameReprice: boolean;
  /** Keeper fits what the pool quotes, lean included, to Kalshi (production: yes, since 5 December). */
  fitQuoted: boolean;
  /** Keeper hedges exposed vaults on the single legs (production: yes). */
  hedge: boolean;
  /** Hedge once the largest payout reaches this share of cash (production: 6,000 bps). */
  hedgeTriggerBps: number;
  /** Seconds the keeper's price trails Kalshi; traders always see Kalshi now. */
  keeperLag: number;
  /** Which informed traders are active. */
  arb: boolean;
  news: boolean;
  correlation: boolean;
  /** Share of games where an insider knows the result before kickoff. */
  insider: number;
  /** Pool parameters that differ from the SDK's defaults. */
  params?: Partial<ClusterParams>;
  /** In-play fee, when it differs from the keeper's default. */
  liveFeeBps?: number;
  /** LPs' share of every fee (the config's vault_fee_bps); production 8,000. */
  vaultFeeBps?: number;
  /**
   * Outside bets to quote, not fill, on the pool as it stands at their time
   * (Kalshi's real combo purchases, say). The result is written into `out`.
   */
  probes?: Probe[];
  seed: number;
}

export interface Probe {
  t: number;
  set: OutcomeSet;
  shares: number;
  out?: { avgPrice: number; fill: number; before: number } | null;
  /** Why the pool refused or cut it down, if it did. */
  why?: string;
}

export const BASE: Omit<Scenario, "name" | "seed"> = {
  deposit: 2_000,
  recVolume: 2_000,
  recInPlay: 0.4,
  live: true,
  preGameReprice: true,
  fitQuoted: LIVE_DEFAULTS.fitQuoted,
  hedge: true,
  hedgeTriggerBps: HEDGE_DEFAULTS.triggerBps,
  keeperLag: 0,
  arb: true,
  news: false,
  correlation: false,
  insider: 0,
};

export interface Book {
  paid: number;
  payout: number;
  fees: number;
  bets: number;
  /** Bets that filled in part or not at all because of a pool limit, by limit. */
  clipped: Record<string, number>;
  /** Shares asked for and shares filled. */
  asked: number;
  filled: number;
  /** Value of the filled shares at the pool's price before each bet: paid / fair - 1 is the cost over fair. */
  fair: number;
}

export interface GameResult {
  event: string;
  league: string;
  /** LP profit over the deposit. */
  lpReturn: number;
  lpPnl: number;
  protocolFees: number;
  volume: number;
  hedgeSpend: number;
  hedges: number;
  /** Largest amount the vault owed on any outcome, over the deposit. */
  peakExposure: number;
  inPlayMinutes: number;
  pausedMinutes: number;
  traders: Record<TraderKind, Book>;
  /** Recreational fills by "legs|stake bucket|pre or live": paid and fair value, USDC. */
  recDetail: Record<string, { paid: number; fair: number; n: number }>;
}

/** Ticket-size buckets used to compare with Kalshi's combo purchases. */
export function stakeBucket(usdc: number): string {
  return usdc < 10 ? "<10" : usdc < 25 ? "10-25" : usdc < 50 ? "25-50" : usdc < 100 ? "50-100" : usdc < 250 ? "100-250" : "250+";
}

/** Correlation adjustment learned from other games: realized / predicted frequency per state. */
export type Lift = (g: GameData) => number[] | null;

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const newBook = (): Book => ({ paid: 0, payout: 0, fees: 0, bets: 0, clipped: {}, asked: 0, filled: 0, fair: 0 });

export function openCluster(g: GameData, deposit: number, overrides: Partial<ClusterParams> = {}): Cluster {
  const params: ClusterParams = { ...DEFAULT_PARAMS, ...overrides };
  const k = g.legs.length;
  const n = 1 << k;
  const valid = OutcomeSet.fromHex(g.valid);
  const base = toBaseVector(applyFloor(g.probs, valid, params.pMinPpm / 1e6), valid).slice(0, n);
  const cash = BigInt(deposit * USDC);
  const nil = "11111111111111111111111111111111" as Cluster["creator"];
  return {
    creator: nil,
    keeper: nil,
    mint: nil,
    vault: nil,
    legs: [],
    id: 0n,
    valid,
    base,
    liability: Array(n).fill(0n),
    lean: Array(n).fill(0n),
    b0: BigInt(Math.floor(openingLiquidity(deposit * USDC, params.depthMult, params.pMinPpm))),
    openTime: g.open,
    closeTime: g.kickoff,
    resolvedAt: 0,
    cash,
    protocolFees: 0n,
    integratorFees: 0n,
    totalLpShares: cash,
    lpSharesOutstanding: cash,
    lpPayoutPool: 0n,
    refundLiability: 0n,
    refundPool: 0n,
    reserved: 0n,
    volume: 0n,
    tradeCount: 0n,
    params,
    realizedState: 0,
    numLegs: k,
    numStates: n,
    status: ClusterStatus.Open,
    statusName: "open",
    voidReason: 0,
    live: false,
  };
}

/** Every leg's Kalshi mid at t: minute data in play, hourly before. */
export function midsAt(g: GameData, t: number): (number | null)[] {
  return g.legs.map((l) => (t >= g.kickoff - 20 * 60 ? valueAt(l.minute, t) ?? valueAt(l.hourly, t) : valueAt(l.hourly, t)));
}

/** A table as plain probabilities. */
const asProbs = (base: bigint[]) => {
  const s = base.reduce((a, b) => a + Number(b), 0);
  return base.map((b) => Number(b) / s);
};

/** Sets a trader may want: each leg either way, and every pair and triple of them. */
function candidateSets(k: number, valid: OutcomeSet): OutcomeSet[] {
  const out: OutcomeSet[] = [];
  const legs = Array.from({ length: k }, (_, i) => i);
  const sides = (m: number) => Array.from({ length: 1 << m }, (_, s) => s);
  const add = (idx: number[]) => {
    for (const s of sides(idx.length)) {
      const cond: Record<number, boolean> = {};
      idx.forEach((leg, j) => (cond[leg] = ((s >> j) & 1) === 1));
      const set = OutcomeSet.combo(k, cond, valid);
      if (!set.isEmpty() && !valid.andNot(set).isEmpty()) out.push(set);
    }
  };
  for (const a of legs) add([a]);
  for (const a of legs) for (const b of legs) if (b > a) add([a, b]);
  for (const a of legs) for (const b of legs) for (const c of legs) if (b > a && c > b) add([a, b, c]);
  return out;
}

export function simulate(g: GameData, sc: Scenario, lift: Lift | null = null): GameResult {
  const rand = rng(sc.seed ^ hash(g.event));
  const k = g.legs.length;
  let c = openCluster(g, sc.deposit, sc.params);
  const liveFeeBps = sc.liveFeeBps ?? LIVE_DEFAULTS.feeBps;
  let live = null as LiveMarket | null;
  let memo: LiveMemo = { mids: undefined, unsettledAt: undefined } as LiveMemo;
  const sets = candidateSets(k, c.valid);
  const wStar = realizedState(g);
  const books = Object.fromEntries((["recreational", "kalshi-arb", "news", "correlation", "insider"] as TraderKind[]).map((t) => [t, newBook()])) as Record<TraderKind, Book>;
  const positions: { kind: TraderKind; set: OutcomeSet; shares: bigint }[] = [];
  let protocolFees = 0;
  let volume = 0;
  let hedgeSpend = 0;
  let hedges = 0;
  let lastHedge = -Infinity;
  let peak = 0;
  let inPlayMinutes = 0;
  let pausedMinutes = 0;

  const liveQuoteFor = (now: number) => (c.live ? live : null);

  const trade = (kind: TraderKind, set: OutcomeSet, now: number, req: { shares?: number; stake?: number }): Quote | null => {
    const book = books[kind];
    const q = quoteTrade(c, {
      set,
      side: "buy",
      quantity: BigInt(Math.floor(req.shares ?? req.stake! * USDC)),
      byAmount: req.shares === undefined,
      now,
      live: liveQuoteFor(now),
      vaultFeeBps: sc.vaultFeeBps,
    });
    book.bets++;
    const askedShares = req.shares ?? (req.stake! * USDC) / Math.max(0.01, setPrice(statePrices(c.base, c.lean, c.valid), set));
    book.asked += askedShares;
    if (!q.ok) {
      const why = q.reason?.includes("exposure") ? "exposure" : q.reason?.includes("paused") || q.reason?.includes("fresh") ? "paused" : q.reason?.includes("closed") ? "closed" : q.reason?.includes("small") || q.reason?.includes("minimum") ? "minimum" : "other";
      book.clipped[why] = (book.clipped[why] ?? 0) + 1;
      return null;
    }
    if (q.clippedBy) book.clipped[q.clippedBy] = (book.clipped[q.clippedBy] ?? 0) + 1;
    c = applyQuote(c, set, q);
    book.filled += Number(q.shares);
    book.fair += q.priceBefore * Number(q.shares);
    book.paid += Number(q.total);
    book.fees += Number(q.fee.total);
    protocolFees += Number(q.fee.protocol + q.fee.integrator);
    volume += Number(q.total);
    positions.push({ kind, set, shares: q.shares });
    const maxL = c.liability.reduce((m, l, w) => (c.valid.contains(w) && l > m ? l : m), 0n);
    peak = Math.max(peak, Number(maxL));
    return q;
  };

  /** Buy the sets whose fair value beats the pool's price plus fees, best edge first. */
  const takeEdges = (kind: TraderKind, fair: number[], now: number, maxTrades = 4, minEdge = 0.01) => {
    for (let i = 0; i < maxTrades; i++) {
      const prices = statePrices(c.base, c.lean, c.valid);
      const inPlay = c.live && now >= c.closeTime;
      const fee = (c.params.baseFeeBps + (inPlay ? live?.liveFeeBps ?? 0 : 0)) / 10_000;
      let best: { set: OutcomeSet; p: number; q: number; edge: number } | null = null;
      for (const set of sets) {
        const p = setPrice(prices, set);
        const q = setPrice(fair, set);
        const edge = q - p * (1 + fee);
        if (edge > minEdge && (!best || edge / p > best.edge / best.p)) best = { set, p, q, edge };
      }
      if (!best) return;
      // Shares that move the price to where the next one is worth no more than it costs.
      const b = liquidityAt(c.b0, c.openTime, c.closeTime, now, c.params.betaMinBps);
      const target = Math.min(0.995, (best.q - minEdge / 2) / (1 + fee + 0.02));
      if (target <= best.p) return;
      let shares = b * Math.log((target * (1 - best.p)) / (best.p * (1 - target)));
      let q: Quote | null = null;
      for (let tries = 0; tries < 4 && shares >= USDC; tries++) {
        const probe = quoteTrade(c, { set: best.set, side: "buy", quantity: BigInt(Math.floor(shares)), byAmount: false, now, live: liveQuoteFor(now) });
        if (probe.ok && probe.avgPrice < best.q - minEdge / 2) {
          q = trade(kind, best.set, now, { shares: Math.floor(shares) });
          break;
        }
        if (!probe.ok) {
          // A limit the pool applies to everyone; count it and stop.
          trade(kind, best.set, now, { shares: Math.floor(shares) });
          return;
        }
        shares /= 2;
      }
      if (!q) return;
    }
  };

  // ---- recreational flow, planned up front
  const recBets: { t: number; stake: number; set: OutcomeSet; legs: number }[] = [];
  const recDetail: GameResult["recDetail"] = {};
  const meanStake = 14;
  const nRec = poisson(rand, sc.recVolume / meanStake);
  const legsWanted = [1, 2, 2, 2, 3, 3, 3, 4, 4, 5];
  for (let i = 0; i < nRec; i++) {
    const inPlay = sc.live && rand() < sc.recInPlay;
    // Pre-game bets bunch up toward kickoff.
    const t = inPlay ? g.kickoff + Math.floor(rand() * 0.75 * (g.end - g.kickoff)) : Math.floor(g.kickoff - 60 - (g.kickoff - g.open - 60) * rand() ** 2);
    const stake = Math.min(250, Math.max(1, Math.exp(Math.log(8) + 1.05 * normal(rand))));
    const m = Math.min(k, legsWanted[Math.floor(rand() * legsWanted.length)]);
    const legs = shuffle(Array.from({ length: k }, (_, j) => j), rand).slice(0, m);
    const cond: Record<number, boolean> = {};
    // The public leans to favourites and overs.
    for (const leg of legs) cond[leg] = rand() < 0.58;
    const set = OutcomeSet.combo(k, cond, c.valid);
    if (set.isEmpty() || c.valid.andNot(set).isEmpty()) continue;
    recBets.push({ t, stake, set, legs: m });
  }
  recBets.sort((a, b) => a.t - b.t);
  let nextRec = 0;

  const insiderGame = sc.insider > 0 && rand() < sc.insider;
  const insiderAt = g.kickoff - 2 * 3600;
  let insiderDone = false;
  const learned = sc.correlation && lift ? lift(g) : null;

  // ---- the clock: hourly before the game; from 20 minutes before kickoff the
  // keeper polls every 6 seconds as in production, and traders look once a minute.
  const ticks: number[] = [];
  const near = Math.max(g.open, g.kickoff - 20 * 60);
  for (let t = g.open; t < near; t += 3600) ticks.push(t);
  for (let t = near; t <= g.end; t += POLL) ticks.push(t);

  const probes = [...(sc.probes ?? [])].sort((a, b) => a.t - b.t);
  let nextProbe = 0;
  for (let ti = 0; ti < ticks.length; ti++) {
    const t = ticks[ti];
    const dt = (ticks[ti + 1] ?? t + POLL) - t;
    const minuteMark = t < near || (t - near) % 60 === 0;
    const mids = midsAt(g, t);
    const keeperMids = sc.keeperLag ? midsAt(g, t - sc.keeperLag) : mids;

    // Keeper: in play exactly as production; before the game only if the scenario says so.
    if (sc.live && t >= g.kickoff - LIVE_DEFAULTS.enableFrom - 60) {
      const legs: LegQuote[] = keeperMids.map((m) => ({ mid: m, status: m === null ? "unopened" : "active" }));
      const { plan, memo: next } = planLive(c, live, legs, t, memo, g.end - g.kickoff, { ...LIVE_DEFAULTS, fitQuoted: sc.fitQuoted });
      memo = next;
      if (plan.kind === "enable") {
        c = { ...c, live: true };
        live = { cluster: c.creator, liveUntil: plan.liveUntil, freshAt: t, maxStale: LIVE_DEFAULTS.maxStale, liveFeeBps, suspended: false };
      } else if (plan.kind === "tick" && live) {
        if (plan.base) c = { ...c, base: plan.base.slice(0, c.numStates) };
        const was: LiveMarket = live;
        live = plan.setLive ? { ...was, freshAt: t, suspended: plan.setLive.suspended, liveUntil: plan.setLive.liveUntil } : { ...was, freshAt: t };
      }
    } else if (sc.preGameReprice && t < g.kickoff) {
      // The keeper cranks every 30 seconds, so within the hour it takes as many clamped steps as it needs.
      for (let i = 0; i < 6; i++) {
        const step = planPreGame(c, keeperMids, t, { ...LIVE_DEFAULTS, fitQuoted: sc.fitQuoted });
        if (!step) break;
        c = { ...c, base: step.slice(0, c.numStates) };
      }
    }
    const open = t < tradingEnd(c, live);
    if (!open && t > g.kickoff) break;
    if (c.live && t >= g.kickoff && open) {
      inPlayMinutes += dt / 60;
      if (live?.suspended) pausedMinutes += dt / 60;
    }

    // Outside bets due by now: quoted on the pool as it is, never filled.
    while (nextProbe < probes.length && probes[nextProbe].t <= t) {
      const pr = probes[nextProbe++];
      const q = quoteTrade(c, { set: pr.set, side: "buy", quantity: BigInt(Math.floor(pr.shares)), byAmount: false, now: t, live: liveQuoteFor(t), vaultFeeBps: sc.vaultFeeBps });
      pr.out = q.ok && q.shares > 0n ? { avgPrice: Number(q.total) / Number(q.shares), fill: Number(q.shares) / pr.shares, before: q.priceBefore } : null;
      pr.why = q.ok ? q.clippedBy : q.reason;
    }

    // Recreational bets due by now.
    while (nextRec < recBets.length && recBets[nextRec].t <= t) {
      const r = recBets[nextRec++];
      const q = trade("recreational", r.set, t, { stake: r.stake / 1.04 });
      if (q) {
        const key = `${r.legs}|${stakeBucket(r.stake)}|${t >= g.kickoff ? "live" : "pre"}`;
        const d = (recDetail[key] ??= { paid: 0, fair: 0, n: 0 });
        d.paid += Number(q.total) / USDC;
        d.fair += (q.priceBefore * Number(q.shares)) / USDC;
        d.n++;
      }
    }

    if (minuteMark && mids.every((m) => m !== null)) {
      const fairNow = asProbs(fitToMids(c.base, c.valid, k, mids as number[], c.params.pMinPpm));
      // Anyone can see Kalshi: buy whatever the pool prices below it.
      if (sc.arb) takeEdges("kalshi-arb", fairNow, t);
      // Trades where Kalshi will be in three hours (news before the market has it).
      if (sc.news && t < g.kickoff - 3 * 3600) {
        const ahead = midsAt(g, t + 3 * 3600);
        if (ahead.every((m) => m !== null)) takeEdges("news", asProbs(fitToMids(c.base, c.valid, k, ahead as number[], c.params.pMinPpm)), t);
      }
      // Knows how these legs really move together, from other games.
      if (learned) {
        const tilted = fairNow.map((p, w) => p * learned[w]);
        const s = tilted.reduce((a, b) => a + b, 0);
        const start = toBaseVector(tilted.map((p) => p / s), c.valid).slice(0, c.numStates);
        takeEdges("correlation", asProbs(fitToMids(start, c.valid, k, mids as number[], c.params.pMinPpm)), t);
      }
    }
    // Knows the result: buys the outcome that will happen until the pool stops selling.
    if (insiderGame && !insiderDone && t >= insiderAt) {
      insiderDone = true;
      const truth = sets.filter((s) => s.contains(wStar)).sort((a, b) => a.count() - b.count());
      for (const set of truth.slice(0, 12)) for (let i = 0; i < 6; i++) if (!trade("insider", set, t, { shares: Number(c.b0) * 0.25 })) break;
    }

    // Keeper hedge, every five minutes at most, on Kalshi's price plus the spread.
    if (sc.hedge && t - lastHedge >= HEDGE_DEFAULTS.every && t < tradingEnd(c, live) && exposed(c, sc.hedgeTriggerBps)) {
      const poolYes = legPrices(statePrices(c.base, c.lean, c.valid), k);
      const h = planVaultHedge(c, keeperMids, poolYes, { ...HEDGE_DEFAULTS, triggerBps: sc.hedgeTriggerBps });
      if (h) {
        const legBit = h.leg;
        const yes = h.side === "yes";
        c = {
          ...c,
          cash: c.cash - h.usdcIn,
          liability: c.liability.map((l, w) => (c.valid.contains(w) && (((w >> legBit) & 1) === 1) === yes ? l - h.tokens : l)),
        };
        hedgeSpend += Number(h.usdcIn);
        hedges++;
        lastHedge = t;
      }
    }
  }

  // ---- settle on the real result
  for (const p of positions) if (p.set.contains(wStar)) books[p.kind].payout += Number(p.shares);
  const lpPnl = Number(c.cash - c.liability[wStar]) - sc.deposit * USDC;
  const scale = (b: Book): Book => ({ ...b, paid: b.paid / USDC, payout: b.payout / USDC, fees: b.fees / USDC, asked: b.asked / USDC, filled: b.filled / USDC, fair: b.fair / USDC });
  return {
    event: g.event,
    league: g.league,
    lpReturn: lpPnl / (sc.deposit * USDC),
    lpPnl: lpPnl / USDC,
    protocolFees: protocolFees / USDC,
    volume: volume / USDC,
    hedgeSpend: hedgeSpend / USDC,
    hedges,
    peakExposure: peak / (sc.deposit * USDC),
    inPlayMinutes,
    pausedMinutes,
    traders: Object.fromEntries(Object.entries(books).map(([kind, b]) => [kind, scale(b)])) as Record<TraderKind, Book>,
    recDetail,
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function normal(rand: () => number): number {
  const u = Math.max(1e-12, rand());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

function poisson(rand: () => number, mean: number): number {
  if (mean > 50) return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal(rand)));
  let k = 0;
  let p = Math.exp(-mean);
  let s = p;
  const u = rand();
  while (u > s) {
    k++;
    p *= mean / k;
    s += p;
  }
  return k;
}

function shuffle<T>(a: T[], rand: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
