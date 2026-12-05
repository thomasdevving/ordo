import { describe, expect, it } from "vitest";
import type { GameData } from "../src/game";
import { BASE, simulate, type Scenario } from "../src/sim";
import fixture from "./fixtures/games.json";

const games = fixture.games as unknown as GameData[];
const run = (over: Partial<Scenario>, seed = 1) => games.map((g) => simulate(g, { ...BASE, name: "t", seed, ...over }));

describe("back-test", () => {
  it("conserves money: the LPs' result is what bettors lost, less the protocol's fees", () => {
    for (const r of run({ hedge: false, news: true, correlation: false })) {
      const traders = Object.values(r.traders).reduce((s, b) => s + b.payout - b.paid, 0);
      expect(r.lpPnl + traders + r.protocolFees).toBeCloseTo(0, 2);
    }
  });

  it("is repeatable for a seed", () => {
    expect(run({}, 7).map((r) => r.lpPnl)).toEqual(run({}, 7).map((r) => r.lpPnl));
  });

  it("caps what an insider who knows the result can take at the exposure limit", () => {
    for (const r of run({ insider: 1 })) {
      expect(r.traders.insider.bets).toBeGreaterThan(0);
      // The vault never owes more than 35% of its cash on one outcome, so LPs keep at least 65% of the deposit.
      expect(r.lpReturn).toBeGreaterThan(-0.35);
    }
  });

  it("cuts bets only by pool rules, never by who is betting", () => {
    for (const r of run({ news: true, correlation: true, insider: 1 }))
      for (const b of Object.values(r.traders)) for (const why of Object.keys(b.clipped)) expect(["size", "minimum", "exposure", "paused", "closed"]).toContain(why);
  });
});
