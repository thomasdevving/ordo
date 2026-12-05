import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS, OutcomeSet, PRICE_ONE, statePrices, type Cluster, type LiveMarket } from "@predictorial/sdk";
import { fitQuotedToMids, fitToMids, legMarginals, LIVE_DEFAULTS, liveSeconds, planLive, planPreGame, stepToward, type LegQuote, type LiveMemo } from "../src/live";

const CLOSE = 1_800_000_000;
const GAME = 3 * 3600;

/** Two legs: home win (bit 0), over (bit 1). Mild positive correlation. */
function cluster(base = [0.3, 0.2, 0.15, 0.35], live = false, valid = OutcomeSet.full(4)): Cluster {
  const b = base.map((p) => BigInt(Math.floor(p * Number(PRICE_ONE))));
  return { status: 1, closeTime: CLOSE, numStates: 4, numLegs: 2, base: b, lean: b.map(() => 0n), valid, params: DEFAULT_PARAMS, live } as unknown as Cluster;
}

function liveAccount(over: Partial<LiveMarket> = {}): LiveMarket {
  return { cluster: "C" as never, liveUntil: CLOSE + GAME, freshAt: CLOSE, maxStale: 20, liveFeeBps: 100, suspended: false, ...over };
}

const q = (...mids: number[]): LegQuote[] => mids.map((mid) => ({ mid, status: "active" }));
const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

/** The program's checks on an in-play base update. */
function programAccepts(c: Cluster, next: bigint[]) {
  const r = BigInt(c.params.maxBaseMoveBps);
  next.forEach((v, w) => {
    const old = c.base[w];
    expect(v * 10_000n <= old * (10_000n + r) && v * (10_000n + r) >= old * 10_000n).toBe(true);
  });
  const total = next.reduce((a, b) => a + b, 0n);
  expect(total > 0n && total < 2n ** 64n).toBe(true);
  next.forEach((v, w) => {
    if (c.valid.contains(w)) expect(v >= (total * BigInt(c.params.pMinPpm)) / 1_000_000n).toBe(true);
    else expect(v).toBe(0n);
  });
}

describe("fitting the table to live prices", () => {
  it("hits the leg prices, sums to one and keeps the correlation", () => {
    const c = cluster();
    const fit = fitToMids(c.base, c.valid, 2, [0.7, 0.4], DEFAULT_PARAMS.pMinPpm);
    expect(fit.reduce((a, b) => a + b, 0n)).toBe(PRICE_ONE);
    const [a, b] = legMarginals(fit, 2);
    near(a, 0.7, 1e-4);
    near(b, 0.4, 1e-4);
    // IPF preserves the odds ratio between the legs.
    const ratio = (t: number[]) => (t[0] * t[3]) / (t[1] * t[2]);
    const p = fit.map(Number);
    near(ratio(p), ratio([0.3, 0.2, 0.15, 0.35]), 1e-3);
  });

  it("keeps impossible states at zero and others above the floor", () => {
    // State 2 (over without the win) impossible, e.g. "win by 5+" vs "win".
    const valid = OutcomeSet.fromStates([0, 1, 3]);
    const c = cluster([0.5, 0.2, 0, 0.3], false, valid);
    const fit = fitToMids(c.base, valid, 2, [0.98, 0.001], DEFAULT_PARAMS.pMinPpm);
    expect(fit[2]).toBe(0n);
    for (const w of [0, 1, 3]) expect(fit[w] >= (PRICE_ONE * 1000n) / 1_000_000n).toBe(true);
  });

  it("knows how long each league's games run", () => {
    expect(liveSeconds(["KXNBAGAME-26DEC05PHIATL-PHI"])).toBe(3 * 3600);
    expect(liveSeconds(["KXNFLGAME-26DEC07KCDEN-KC"])).toBe(4 * 3600);
    expect(liveSeconds(["KXSOLD26-T150"])).toBeNull();
  });

  it("says when one step can't reach the target", () => {
    const c = cluster();
    expect(stepToward(c, fitToMids(c.base, c.valid, 2, [0.52, 0.5], 1000), 30).clamped).toBe(false);
    const far = stepToward(c, fitToMids(c.base, c.valid, 2, [0.95, 0.5], 1000), 30);
    expect(far.clamped).toBe(true);
    programAccepts(c, far.step!);
  });
});

describe("going live", () => {
  const memo: LiveMemo = {};
  it("goes live in the last minutes before kickoff, only with every leg quoted", () => {
    const c = cluster();
    expect(planLive(c, null, q(0.5, 0.5), CLOSE - 3600, memo, GAME).plan.kind).toBe("idle");
    const on = planLive(c, null, q(0.5, 0.5), CLOSE - 600, memo, GAME).plan;
    expect(on).toEqual({ kind: "enable", liveUntil: CLOSE + GAME });
    expect(planLive(c, null, q(0.5, 0.5), CLOSE - 10, memo, GAME).plan.kind).toBe("idle");
    expect(planLive(c, null, [{ mid: null, status: "active" }, { mid: 0.5, status: "active" }], CLOSE - 600, memo, GAME).plan.kind).toBe("idle");
    expect(planLive(c, null, q(0.99, 0.5), CLOSE - 600, memo, GAME).plan.kind).toBe("idle");
    expect(planLive(c, null, q(0.5), CLOSE - 600, memo, GAME).plan.kind).toBe("idle");
  });

  it("never asks for a window past the program's limit", () => {
    const on = planLive(cluster(), null, q(0.5, 0.5), CLOSE - 600, {}, 9 * 3600).plan;
    expect(on).toEqual({ kind: "enable", liveUntil: CLOSE + 6 * 3600 });
  });
});

describe("in play", () => {
  const c = () => {
    // A table already matching mids of 0.5 / 0.5.
    const t = cluster([0.3, 0.2, 0.2, 0.3], true);
    return t;
  };

  it("sends a heartbeat in play when nothing moves, and nothing before kickoff", () => {
    const cl = c();
    const memo = { mids: [0.5, 0.5] };
    expect(planLive(cl, liveAccount({ freshAt: CLOSE + 10 }), q(0.5, 0.5), CLOSE + 12, memo, GAME).plan.kind).toBe("idle");
    const beat = planLive(cl, liveAccount({ freshAt: CLOSE + 10 }), q(0.5, 0.5), CLOSE + 16, memo, GAME).plan;
    expect(beat).toEqual({ kind: "tick", why: "heartbeat", setLive: { suspended: false, liveUntil: CLOSE + GAME } });
    expect(planLive(cl, liveAccount({ freshAt: CLOSE - 900 }), q(0.5, 0.5), CLOSE - 60, memo, GAME).plan.kind).toBe("idle");
  });

  it("reprices small moves without pausing", () => {
    const cl = c();
    const { plan } = planLive(cl, liveAccount({ freshAt: CLOSE + 10 }), q(0.55, 0.5), CLOSE + 12, { mids: [0.5, 0.5] }, GAME);
    expect(plan.kind).toBe("tick");
    if (plan.kind !== "tick") return;
    expect(plan.setLive).toBeUndefined();
    programAccepts(cl, plan.base!);
    near(legMarginals(plan.base!, 2)[0], 0.55, 1e-3);
  });

  it("pauses on a goal, walks the table over, and resumes after a calm spell", () => {
    const cl = c();
    let live = liveAccount({ freshAt: CLOSE + 600 });
    let memo: LiveMemo = { mids: [0.5, 0.5] };
    let now = CLOSE + 600;
    // Home scores: win 0.5 -> 0.8, over 0.5 -> 0.62.
    const quotes = q(0.8, 0.62);
    const log: string[] = [];
    for (let i = 0; i < 40; i++) {
      now += 3;
      const r = planLive(cl, live, quotes, now, memo, GAME);
      memo = r.memo;
      if (r.plan.kind === "enable") throw new Error("already live");
      if (r.plan.kind === "idle") {
        log.push(r.plan.why);
        continue;
      }
      log.push(r.plan.why);
      if (r.plan.base) {
        programAccepts(cl, r.plan.base);
        cl.base = r.plan.base;
        live = { ...live, freshAt: now };
      }
      if (r.plan.setLive) live = { ...live, suspended: r.plan.setLive.suspended, liveUntil: r.plan.setLive.liveUntil, freshAt: now };
      if (log.includes("caught up, resuming")) break;
    }
    expect(log[0]).toBe("catching up to a price jump");
    expect(log).toContain("caught up, resuming");
    expect(live.suspended).toBe(false);
    const [a, b] = legMarginals(cl.base, 2);
    near(a, 0.8, 0.01);
    near(b, 0.62, 0.01);
    // Paused for at least the cooldown.
    expect(log.indexOf("caught up, resuming")).toBeGreaterThanOrEqual(Math.ceil(LIVE_DEFAULTS.cooldown / 3));
  });

  it("pauses on a jump even when one step would cover it", () => {
    const cl = cluster([0.3, 0.2, 0.2, 0.3], true);
    // With a 5-point jump threshold, 0.5 -> 0.56 is a jump that one clamp step covers.
    const cfg = { ...LIVE_DEFAULTS, jump: 0.05 };
    const r = planLive(cl, liveAccount({ freshAt: CLOSE + 10 }), q(0.56, 0.5), CLOSE + 12, { mids: [0.5, 0.5] }, GAME, cfg);
    expect(r.plan.kind === "tick" && r.plan.base).toBeTruthy();
    expect(r.plan).toMatchObject({ kind: "tick", why: "price jumped", setLive: { suspended: true } });
  });

  it("pauses when Kalshi stops quoting a leg, and stays paused quietly", () => {
    const cl = c();
    const gone: LegQuote[] = [{ mid: null, status: "active" }, { mid: 0.5, status: "active" }];
    const r = planLive(cl, liveAccount(), gone, CLOSE + 100, { mids: [0.5, 0.5] }, GAME);
    expect(r.plan).toMatchObject({ kind: "tick", setLive: { suspended: true, liveUntil: CLOSE + GAME } });
    expect(planLive(cl, liveAccount({ suspended: true }), gone, CLOSE + 103, r.memo, GAME).plan.kind).toBe("idle");
    const paused: LegQuote[] = [{ mid: 0.5, status: "paused" }, { mid: 0.5, status: "active" }];
    expect(planLive(cl, liveAccount(), paused, CLOSE + 100, {}, GAME).plan).toMatchObject({ setLive: { suspended: true } });
  });

  it("ends betting once a leg is decided or Kalshi closes it", () => {
    const cl = c();
    const now = CLOSE + 5000;
    expect(planLive(cl, liveAccount(), q(0.985, 0.5), now, {}, GAME).plan).toEqual({ kind: "tick", why: "a leg is decided", setLive: { suspended: true, liveUntil: now } });
    const closed: LegQuote[] = [{ mid: 0.5, status: "closed" }, { mid: 0.5, status: "active" }];
    expect(planLive(cl, liveAccount(), closed, now, {}, GAME).plan).toMatchObject({ setLive: { suspended: true, liveUntil: now } });
  });

  it("does not end betting before kickoff on a lopsided leg", () => {
    const cl = c();
    const r = planLive(cl, liveAccount(), q(0.985, 0.5), CLOSE - 300, { mids: [0.98, 0.5] }, GAME).plan;
    expect(r.kind === "tick" && r.setLive?.liveUntil).not.toBe(CLOSE - 300);
  });

  it("does nothing once the window is over or the cluster is closed", () => {
    expect(planLive(c(), liveAccount(), q(0.5, 0.5), CLOSE + GAME, {}, GAME).plan.kind).toBe("idle");
    const closed = { ...c(), status: 2 } as Cluster;
    expect(planLive(closed, liveAccount(), q(0.5, 0.5), CLOSE + 60, {}, GAME).plan.kind).toBe("idle");
    expect(planLive(c(), null, q(0.5, 0.5), CLOSE + 60, {}, GAME).plan.kind).toBe("idle");
  });

  it("resumes after a restart if the chain says paused but all is calm", () => {
    const cl = c();
    const r = planLive(cl, liveAccount({ suspended: true }), q(0.5, 0.5), CLOSE + 60, {}, GAME);
    expect(r.plan).toMatchObject({ kind: "tick", why: "caught up, resuming", setLive: { suspended: false } });
  });

  it("survives a random in-play session without a rejected update", () => {
    const cl = cluster([0.3, 0.2, 0.2, 0.3], true);
    let live = liveAccount({ freshAt: CLOSE });
    let memo: LiveMemo = {};
    let mids = [0.5, 0.5];
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let t = 1; t < 1200; t++) {
      const now = CLOSE + t * 3;
      // Drift, with the odd scoring jump.
      mids = mids.map((m) => Math.min(0.96, Math.max(0.04, m + (rand() - 0.5) * 0.02 + (rand() < 0.01 ? (rand() - 0.5) * 0.5 : 0))));
      const r = planLive(cl, live, q(...mids), now, memo, GAME);
      memo = r.memo;
      if (r.plan.kind === "tick") {
        if (r.plan.base) {
          programAccepts(cl, r.plan.base);
          cl.base = r.plan.base;
          live = { ...live, freshAt: now };
        }
        if (r.plan.setLive) live = { ...live, ...r.plan.setLive, freshAt: now };
      }
      // Never tradeable on a stale price.
      if (!live.suspended) expect(now - live.freshAt).toBeLessThanOrEqual(live.maxStale);
    }
  });
});

describe("fitting what the pool quotes", () => {
  const LEAN = 2 ** 40;
  const quotedLegs = (c: Cluster) => {
    const p = statePrices(c.base, c.lean, c.valid);
    return [p[1] + p[3], p[2] + p[3]];
  };

  it("lands the quoted price on Kalshi even when trades have leaned the pool", () => {
    // Bettors bought state 3 (home and over) heavily, so it quotes above its base.
    const c = { ...cluster(), lean: [0n, 0n, 0n, BigInt(Math.floor(0.6 * LEAN))] } as Cluster;
    const baseOnly = { ...c, base: fitToMids(c.base, c.valid, 2, [0.6, 0.5], DEFAULT_PARAMS.pMinPpm) };
    const quoted = { ...c, base: fitQuotedToMids(c, [0.6, 0.5]) };
    // Fitting the base alone leaves the lean on top: the pool quotes past Kalshi.
    expect(quotedLegs(baseOnly)[0]).toBeGreaterThan(0.65);
    quotedLegs(quoted).forEach((p, i) => near(p, [0.6, 0.5][i], 1e-4));
  });

  it("is the plain fit when nothing has traded", () => {
    const c = cluster();
    const a = fitQuotedToMids(c, [0.7, 0.4]);
    const b = fitToMids(c.base, c.valid, 2, [0.7, 0.4], DEFAULT_PARAMS.pMinPpm);
    a.forEach((v, w) => near(Number(v) / Number(PRICE_ONE), Number(b[w]) / Number(PRICE_ONE), 1e-6));
  });

  it("steps an open pool toward Kalshi before kickoff, within the program's bounds", () => {
    const c = cluster();
    const step = planPreGame(c, [0.62, 0.45], CLOSE - 3600)!;
    expect(step).not.toBeNull();
    programAccepts(c, step);
    expect(planPreGame(c, [0.62, null], CLOSE - 3600)).toBeNull();
    expect(planPreGame(c, [0.62, 0.45], CLOSE + 1)).toBeNull();
    expect(planPreGame({ ...c, live: true } as Cluster, [0.62, 0.45], CLOSE - 60)).toBeNull();
    // Already on Kalshi's prices: nothing to send.
    const on = quotedLegs(c);
    expect(planPreGame(c, on, CLOSE - 3600)).toBeNull();
  });
});
