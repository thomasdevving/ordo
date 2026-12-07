import { clampBaseMove, LEAN_ONE, leagueOf, MAX_LIVE_SECONDS, PRICE_ONE, statePrices, tradingEnd, type Cluster, type LiveMarket, type OutcomeSet } from "@predictorial/sdk";

// In-play pricing. Once a game kicks off, the keeper re-fits the cluster's
// joint table to Kalshi's live leg prices every few seconds, pauses betting
// while a price jumps (a goal, a touchdown) until the table has caught up,
// and stops in-play betting once a leg is all but decided or Kalshi stops
// trading. Everything here is pure so it can be tested without a chain.

export interface LiveConfig {
  /** Extra fee on in-play trades. */
  feeBps: number;
  /** Seconds a posted price stays tradeable; the program enforces it. */
  maxStale: number;
  /** Refresh the price stamp this often when nothing moved. */
  heartbeat: number;
  /** A leg moving more than this between polls pauses betting. */
  jump: number;
  /** Seconds of calm, with the table caught up, before betting resumes. */
  cooldown: number;
  /** A leg priced within this of 0 or 1 is treated as decided. */
  decided: number;
  /** Go live at most this many seconds before kickoff... */
  enableFrom: number;
  /** ...and at least this many. */
  enableUntil: number;
  /** Smallest base move worth a transaction, in bps of a state. */
  minMoveBps: number;
  /** Fit what the pool quotes (base and lean) to Kalshi, not the base alone. */
  fitQuoted: boolean;
}

export const LIVE_DEFAULTS: LiveConfig = {
  // No extra in-play fee: in-play bets already pay the pool's fee, and the
  // pricing sweep found an extra one priced small combos above Kalshi's.
  feeBps: 0,
  maxStale: 20,
  heartbeat: 6,
  jump: 0.08,
  cooldown: 10,
  decided: 0.03,
  enableFrom: 15 * 60,
  enableUntil: 30,
  minMoveBps: 30,
  fitQuoted: true,
};

/** How long a game usually runs from kickoff, with room for overtime. */
const GAME_SECONDS: Record<string, number> = {
  NBA: 3 * 3600,
  NFL: 4 * 3600,
  NHL: 3 * 3600,
  EPL: 2.5 * 3600,
  UCL: 2.5 * 3600,
};

/** Kalshi statuses after which a market never trades again. */
const FINISHED = new Set(["closed", "determined", "settled", "finalized", "inactive"]);

export interface LegQuote {
  mid: number | null;
  status: string;
}

/** What the keeper remembers about a cluster between polls. */
export interface LiveMemo {
  mids?: number[];
  /** Last time something was unsettled: a jump, a missing price, a clamped move. */
  unsettledAt?: number;
}

export type LivePlan =
  | { kind: "idle"; why: string }
  | { kind: "enable"; liveUntil: number }
  | {
      kind: "tick";
      why: string;
      /** New base table, when it should move. */
      base?: bigint[];
      /** set_live call, when the pause flag, the window or the stamp changes. */
      setLive?: { suspended: boolean; liveUntil: number };
    };

/** In-play window length for a cluster, from its first leg's league. */
export function liveSeconds(tickers: string[]): number | null {
  const league = tickers.map(leagueOf).find(Boolean);
  return league ? GAME_SECONDS[league.key] ?? 3 * 3600 : null;
}

/** Probability that each leg settles YES under a base table. */
export function legMarginals(base: bigint[], numLegs: number): number[] {
  const total = base.reduce((a, b) => a + Number(b), 0);
  return Array.from({ length: numLegs }, (_, i) => {
    let s = 0;
    base.forEach((v, w) => {
      if ((w >> i) & 1) s += Number(v);
    });
    return total > 0 ? s / total : 0;
  });
}

/**
 * Iterative proportional fitting: the table closest to `base` (in the
 * KL sense) whose leg marginals equal `mids`. Keeps the correlations the
 * table already encodes, keeps invalid states at zero, and keeps every
 * valid state above the program's floor. Returns a table summing to 2^63.
 */
export function fitToMids(base: bigint[], valid: OutcomeSet, numLegs: number, mids: number[], pMinPpm: number): bigint[] {
  const n = 1 << numLegs;
  const total = base.slice(0, n).reduce((a, b) => a + Number(b), 0);
  let p = Array.from({ length: n }, (_, w) => (valid.contains(w) && total > 0 ? Number(base[w]) / total : 0));
  // A floor a little above the program's so rounding never trips it.
  const floor = (pMinPpm / 1_000_000) * 1.5;
  for (let round = 0; round < 2; round++) {
    for (let iter = 0; iter < 200; iter++) {
      let err = 0;
      for (let i = 0; i < numLegs; i++) {
        let m = 0;
        for (let w = 0; w < n; w++) if ((w >> i) & 1) m += p[w];
        err = Math.max(err, Math.abs(m - mids[i]));
        if (m <= 0 || m >= 1) continue;
        const up = mids[i] / m;
        const down = (1 - mids[i]) / (1 - m);
        for (let w = 0; w < n; w++) p[w] *= (w >> i) & 1 ? up : down;
      }
      if (err < 1e-9) break;
    }
    p = p.map((v, w) => (valid.contains(w) ? Math.max(v, floor) : 0));
    const s = p.reduce((a, b) => a + b, 0);
    p = p.map((v) => v / s);
  }
  const out = p.map((v) => BigInt(Math.floor(v * Number(PRICE_ONE))));
  // Put the rounding remainder on the largest state.
  const sum = out.reduce((a, b) => a + b, 0n);
  const top = out.indexOf(out.reduce((a, b) => (b > a ? b : a), 0n));
  out[top] += PRICE_ONE - sum;
  return out;
}

/**
 * A base that makes the prices the pool actually quotes (its base and the lean
 * trading has added, together) match Kalshi's mids. Fitting the base alone
 * leaves the lean on top, so once the base has caught up with Kalshi the lean
 * of the trades that moved it there pushes the price past Kalshi, and the
 * next trader gets the other side cheap.
 */
export function fitQuotedToMids(c: Pick<Cluster, "base" | "lean" | "valid" | "numLegs" | "numStates" | "params">, mids: number[]): bigint[] {
  const n = c.numStates;
  const base = c.base.slice(0, n);
  const lean = c.lean.slice(0, n);
  const quoted = statePrices(base, lean, c.valid);
  const target = fitToMids(
    quoted.map((p) => BigInt(Math.floor(p * Number(PRICE_ONE)))),
    c.valid,
    c.numLegs,
    mids,
    c.params.pMinPpm,
  );
  // The pool quotes base[w] * exp(lean[w]) normalised, so divide the lean back out.
  let top = -Infinity;
  for (let w = 0; w < n; w++) if (base[w] > 0n && c.valid.contains(w)) top = Math.max(top, Number(lean[w]) / LEAN_ONE);
  let w8 = target.map((t, w) => (base[w] > 0n && c.valid.contains(w) ? Number(t) / Math.exp(Number(lean[w]) / LEAN_ONE - top) : 0));
  const floor = (c.params.pMinPpm / 1_000_000) * 1.5;
  for (let round = 0; round < 2; round++) {
    const s = w8.reduce((a, b) => a + b, 0);
    w8 = w8.map((v, w) => (base[w] > 0n && c.valid.contains(w) ? Math.max(v / s, floor) : 0));
  }
  const s = w8.reduce((a, b) => a + b, 0);
  return w8.map((v) => BigInt(Math.floor((v / s) * Number(PRICE_ONE))));
}

/**
 * One clamped step from the current table toward `target`, as update_base
 * accepts it, and whether the clamp held it back (the table hasn't caught up).
 */
export function stepToward(c: Cluster, target: bigint[], minMoveBps: number): { step: bigint[] | null; clamped: boolean } {
  const n = c.numStates;
  const current = c.base.slice(0, n);
  const have = current.reduce((a, b) => a + b, 0n);
  const want = target.slice(0, n).reduce((a, b) => a + b, 0n);
  const scaled = target.slice(0, n).map((t) => (want === 0n ? t : (t * have) / want));
  const step = clampBaseMove(current, scaled, c.params.maxBaseMoveBps);
  let clamped = false;
  let biggest = 0;
  for (let w = 0; w < n; w++) {
    if (current[w] === 0n) continue;
    // A state stuck more than 1% short of its target means another step is needed.
    if (scaled[w] > 0n && Math.abs(Number(((scaled[w] - step[w]) * 10_000n) / scaled[w])) > 100) clamped = true;
    biggest = Math.max(biggest, Math.abs(Number(((step[w] - current[w]) * 10_000n) / current[w])));
  }
  return { step: biggest >= minMoveBps ? step : null, clamped };
}

/** Smallest pre-game base move worth a transaction, in bps of a state. */
export const PRE_GAME_MIN_MOVE_BPS = 50;

/**
 * Before kickoff, one clamped step of an open pool's table toward Kalshi's
 * current prices, or null when it already matches or a leg has no usable
 * price. Without it a pool keeps its listing price for up to a day while
 * Kalshi moves, and anyone watching Kalshi takes the difference from the LPs.
 */
export function planPreGame(c: Cluster, mids: (number | null)[], now: number, cfg: LiveConfig = LIVE_DEFAULTS): bigint[] | null {
  if (c.status !== 1 || c.live || now >= c.closeTime) return null;
  if (mids.length !== c.numLegs) return null;
  const m = mids.filter((x): x is number => x !== null && x > cfg.decided && x < 1 - cfg.decided);
  if (m.length !== c.numLegs) return null;
  const target = cfg.fitQuoted ? fitQuotedToMids(c, m) : fitToMids(c.base, c.valid, c.numLegs, m, c.params.pMinPpm);
  return stepToward(c, target, PRE_GAME_MIN_MOVE_BPS).step;
}

/**
 * What to do with one cluster at `now`, given Kalshi's current quotes for its
 * legs (in leg order). Mirrors the program's rules so every transaction it
 * asks for is one the program accepts.
 */
export function planLive(
  c: Cluster,
  live: LiveMarket | null,
  legs: LegQuote[],
  now: number,
  memo: LiveMemo,
  gameSeconds: number,
  cfg: LiveConfig = LIVE_DEFAULTS,
): { plan: LivePlan; memo: LiveMemo } {
  if (c.status !== 1) return { plan: { kind: "idle", why: "not open" }, memo };
  const priced = legs.length === c.numLegs && legs.every((l) => l.mid !== null && l.status === "active");
  const mids = legs.map((l) => l.mid ?? NaN);
  const open = (m: number) => m > cfg.decided && m < 1 - cfg.decided;

  if (!c.live) {
    if (now < c.closeTime - cfg.enableFrom) return { plan: { kind: "idle", why: "too early" }, memo };
    if (now >= c.closeTime - cfg.enableUntil) return { plan: { kind: "idle", why: "missed the window" }, memo };
    if (!priced || !mids.every(open)) return { plan: { kind: "idle", why: "Kalshi not quoting every leg" }, memo };
    const liveUntil = Math.min(c.closeTime + MAX_LIVE_SECONDS, c.closeTime + gameSeconds);
    return { plan: { kind: "enable", liveUntil }, memo: { mids, unsettledAt: undefined } };
  }

  if (!live) return { plan: { kind: "idle", why: "live account not loaded" }, memo };
  if (now >= tradingEnd(c, live)) return { plan: { kind: "idle", why: "window over" }, memo };
  const inPlay = now >= c.closeTime;
  const end = { suspended: true, liveUntil: Math.max(now, c.closeTime) };

  // Kalshi stopped trading a leg for good, or a leg is all but decided: stop.
  if (inPlay && legs.some((l) => FINISHED.has(l.status))) return { plan: { kind: "tick", why: "Kalshi closed a leg", setLive: end }, memo };
  if (inPlay && priced && !mids.every(open)) return { plan: { kind: "tick", why: "a leg is decided", setLive: end }, memo };

  const keep = live.liveUntil;
  // No usable price: pause and wait.
  if (!priced) {
    const next: LiveMemo = { mids: memo.mids, unsettledAt: now };
    return live.suspended
      ? { plan: { kind: "idle", why: "waiting for Kalshi" }, memo: next }
      : { plan: { kind: "tick", why: "Kalshi price missing", setLive: { suspended: true, liveUntil: keep } }, memo: next };
  }

  let unsettledAt = memo.unsettledAt;
  if (memo.mids && memo.mids.some((m, i) => Number.isFinite(m) && Math.abs(mids[i] - m) > cfg.jump)) unsettledAt = now;

  const target = cfg.fitQuoted ? fitQuotedToMids(c, mids) : fitToMids(c.base, c.valid, c.numLegs, mids, c.params.pMinPpm);
  const { step, clamped } = stepToward(c, target, cfg.minMoveBps);
  if (clamped) unsettledAt = now;
  const suspended = unsettledAt !== undefined && now - unsettledAt < cfg.cooldown;
  const next: LiveMemo = { mids, unsettledAt };

  const flip = suspended !== live.suspended;
  // update_base stamps the price; otherwise refresh it before it goes stale.
  const stale = inPlay && !suspended && !step && now - live.freshAt >= cfg.heartbeat;
  const why = flip ? (suspended ? (clamped ? "catching up to a price jump" : "price jumped") : "caught up, resuming") : step ? "repricing" : stale ? "heartbeat" : "steady";
  if (!flip && !step && !stale) return { plan: { kind: "idle", why }, memo: next };
  return {
    plan: { kind: "tick", why, ...(step ? { base: step } : {}), ...(flip || stale ? { setLive: { suspended, liveUntil: keep } } : {}) },
    memo: next,
  };
}
