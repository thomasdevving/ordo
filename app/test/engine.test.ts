import { describe, expect, it } from "vitest";
import { decodeCluster, footballJoint, liquidityAt, OutcomeSet, PROGRAM_ID, USDC } from "@predictorial/sdk";
import fixture from "../../sdk/test/fixtures/cluster.json";
import {
  buyShares,
  buyStake,
  cashOut,
  crowdFlow,
  exposureCap,
  leanDelta,
  lpValueByState,
  marginals,
  maxLiability,
  mulberry32,
  positionOf,
  priceOf,
  prices,
  programLiquidity,
  quoteForStake,
  setClock,
  settle,
  YOU,
  type Sim,
} from "../src/sim/engine";
import { createDemoSim, demoPrior, KICKOFF, MATCH_LEGS } from "../src/sim/demo";
import { naivePrice, parseComboLink, selectionFromSet, selectionSet, shareLinks } from "../src/sim/combo";

const combo = (sim: Sim, conds: Record<number, boolean>) => OutcomeSet.combo(sim.cluster.numLegs, conds, sim.cluster.valid);
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  return r as Extract<T, { ok: true }>;
};

describe("demo prior", () => {
  it("matches footballJoint on the match legs and rules out impossible states", () => {
    const { probs, valid, lh, la } = demoPrior();
    const match = footballJoint(MATCH_LEGS, lh, la);
    for (let w = 0; w < 8; w++) expect(probs[w] + probs[w | 8]).toBeCloseTo(match.probs[w], 12);
    // Saka cannot score in a match Arsenal do not score in: 0-0, 1-0, 2-0, 3-0.
    expect(valid.contains(0b1000)).toBe(false);
    expect(valid.contains(0b1010)).toBe(false);
    expect(valid.count()).toBe(12);
  });

  it("prices sum to one and invalid states are zero", () => {
    const sim = createDemoSim();
    const p = prices(sim);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    for (let w = 0; w < 16; w++) if (!sim.cluster.valid.contains(w)) expect(p[w]).toBe(0);
    const m = marginals(sim);
    expect(m[0]).toBeCloseTo(0.6, 1);
  });

  it("prices a correlated combo above the naive product", () => {
    const sim = createDemoSim();
    const sel = { picks: ["yes", null, null, "yes"] as ("yes" | "no" | null)[] };
    const joint = priceOf(sim, selectionSet(sel, 4, sim.cluster.valid));
    expect(joint).toBeGreaterThan(naivePrice(sel, marginals(sim))!);
  });
});

describe("trades", () => {
  it("moves the lean by the program's rounded delta and fills the quoted price", () => {
    const sim = createDemoSim();
    const set = combo(sim, { 0: true, 1: true });
    const r = ok(buyShares(sim, YOU, set, 100n * USDC));
    const b = programLiquidity(sim.cluster, sim.now);
    const dl = leanDelta(100n * USDC, b);
    for (let w = 0; w < 16; w++) {
      expect(r.sim.cluster.lean[w]).toBe(set.contains(w) ? dl : 0n);
      expect(r.sim.cluster.liability[w]).toBe(set.contains(w) ? 100n * USDC : 0n);
    }
    expect(priceOf(r.sim, set)).toBeCloseTo(r.quote.priceAfter, 6);
    expect(r.sim.cluster.cash).toBe(sim.cluster.cash + r.quote.cost + r.quote.fee.vault);
    expect(r.sim.wallets[YOU]).toBe(sim.wallets[YOU] - r.quote.total);
    expect(leanDelta(-1n, 3n)).toBe(-((1n << 40n) + 2n) / 3n);
  });

  it("buying then selling everything returns no more than the stake", () => {
    let sim = createDemoSim();
    const set = combo(sim, { 0: true, 2: true });
    const stake = 50n * USDC;
    const before = sim.wallets[YOU];
    sim = ok(buyStake(sim, YOU, set, stake)).sim;
    expect(before - sim.wallets[YOU]).toBeLessThanOrEqual(stake);
    const out = ok(cashOut(sim, YOU, set));
    expect(out.sim.wallets[YOU]).toBeLessThanOrEqual(before);
    expect(out.quote.total).toBeLessThanOrEqual(stake);
    expect(positionOf(out.sim, YOU, set)!.shares).toBe(0n);
  });

  it("fits the total, fees included, inside the stake", () => {
    const sim = createDemoSim();
    const set = combo(sim, { 3: true });
    const q = quoteForStake(sim, set, 25n * USDC);
    expect(q.ok).toBe(true);
    expect(q.total).toBeLessThanOrEqual(25n * USDC);
    expect(q.total).toBeGreaterThan(24n * USDC);
    expect(quoteForStake(sim, set, USDC / 2n).ok).toBe(false);
  });

  it("clips a buy at the exposure cap", () => {
    let sim = createDemoSim();
    const set = combo(sim, { 0: true, 1: true, 2: true, 3: true });
    for (let i = 0; i < 10; i++) {
      const r = buyShares(sim, "whale", set, 2_000n * USDC);
      if (!r.ok) break;
      sim = r.sim;
    }
    const cap = exposureCap(sim.cluster);
    for (const w of set.states(16)) expect(sim.cluster.liability[w]).toBeLessThanOrEqual(cap + USDC);
  });

  it("decays b toward kickoff like the program", () => {
    const sim = createDemoSim();
    for (const h of [72, 48, 12, 1, 0]) {
      const s = setClock(sim, KICKOFF - h * 3600);
      const c = s.cluster;
      const f = liquidityAt(c.b0, c.openTime, c.closeTime, s.now, c.params.betaMinBps);
      expect(Math.abs(Number(programLiquidity(c, s.now)) - f)).toBeLessThan(2);
    }
    expect(programLiquidity(sim.cluster, KICKOFF)).toBe((sim.cluster.b0 * BigInt(sim.cluster.params.betaMinBps)) / 10_000n);
  });
});

describe("solvency and settlement", () => {
  it("keeps the vault above its worst state over random flow", () => {
    const rand = mulberry32(42);
    let sim = createDemoSim();
    for (let step = 0; step < 40; step++) {
      sim = crowdFlow(sim, 10, rand);
      sim = setClock(sim, sim.now + 1800);
      expect(sim.cluster.cash).toBeGreaterThanOrEqual(maxLiability(sim.cluster));
      for (const v of lpValueByState(sim)) expect(v.value).toBeGreaterThanOrEqual(0n);
    }
    expect(sim.cluster.tradeCount).toBeGreaterThan(100n);
  });

  it("pays one USDC per share to sets holding the realized state", () => {
    const rand = mulberry32(7);
    let sim = crowdFlow(createDemoSim(), 30, rand);
    const mine = combo(sim, { 0: false, 1: false });
    sim = ok(buyStake(sim, YOU, mine, 40n * USDC)).sim;
    const held = positionOf(sim, YOU, mine)!.shares;
    const w = mine.states(16)[0];
    const wallet = sim.wallets[YOU];
    const done = settle(sim, w);
    const s = done.settlement!;
    const winners = s.payouts.filter((p) => p.set.contains(w)).reduce((a, p) => a + p.amount, 0n);
    expect(winners).toBe(sim.cluster.liability[w]);
    expect(s.reserved).toBe(sim.cluster.liability[w]);
    expect(s.lpPool).toBe(sim.cluster.cash - s.reserved);
    expect(done.wallets[YOU]).toBe(wallet + held);
    for (const p of s.payouts) if (!p.set.contains(w)) expect(p.amount).toBe(0n);
    expect(() => settle(sim, 0b1000)).toThrow();
  });
});

describe("share links", () => {
  it("round-trips a combo through the Blink wrapper", () => {
    const sim = createDemoSim();
    const set = combo(sim, { 0: true, 3: false });
    // Shared links only ever point at real pools; any valid address stands in.
    const pool = PROGRAM_ID;
    const { action, blink } = shareLinks(pool, set, 20);
    for (const url of [action, blink, "solana-action:" + action]) {
      const link = parseComboLink(url);
      expect(link.cluster).toBe(pool);
      expect(link.set.equals(set)).toBe(true);
      expect(link.amount).toBe(20);
    }
    const sel = selectionFromSet(set, 4, sim.cluster.valid);
    expect(sel.picks).toEqual(["yes", null, null, "no"]);
    const odd = OutcomeSet.fromStates([1, 6]);
    expect(selectionFromSet(odd, 4, sim.cluster.valid).custom).toBeDefined();
  });
});

describe("decoded onchain cluster", () => {
  it("trades a real cluster account the way the program filled it", () => {
    const cluster = decodeCluster(Uint8Array.from(Buffer.from(fixture.clusterData, "base64")));
    const sim: Sim = {
      ...createDemoSim(),
      address: fixture.cluster as Sim["address"],
      source: "live",
      legs: cluster.legs.map((_, i) => ({ name: `Leg ${i + 1}`, ticker: `L${i + 1}`, yesLabel: `L${i + 1}`, noLabel: `not L${i + 1}` })),
      cluster,
      now: fixture.now,
      lpDeposit: cluster.totalLpShares,
    };
    const set = OutcomeSet.fromHex(fixture.trade.set);
    const r = ok(buyShares(sim, "fixture", set, BigInt(fixture.trade.shares)));
    expect(Math.abs(Number(r.quote.total - BigInt(fixture.trade.paid)))).toBeLessThanOrEqual(5);
    expect(r.sim.cluster.cash).toBeGreaterThanOrEqual(maxLiability(r.sim.cluster));
    for (const w of set.states(cluster.numStates)) expect(r.sim.cluster.liability[w] - cluster.liability[w]).toBe(BigInt(fixture.trade.shares));
  });
});
