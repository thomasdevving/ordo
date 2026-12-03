import { describe, expect, it } from "vitest";
import { PRICE_ONE } from "@predictorial/sdk";
import { buildPrior, parseMarket, specTickers, type ClusterSpec } from "../src/build";

const spec: ClusterSpec = {
  name: "Wolves v Arsenal",
  kickoff: "2026-12-06T15:00:00Z",
  football: { home: "WOL", draw: "TIE", away: "ARS", over25: "O25" },
  legs: [
    { ticker: "ARS", ledger: "11111111111111111111111111111111", yesMint: "11111111111111111111111111111111", event: "AWAY" },
    { ticker: "O25", ledger: "11111111111111111111111111111111", yesMint: "11111111111111111111111111111111", event: "OVER25" },
    { ticker: "BTTS", ledger: "11111111111111111111111111111111", yesMint: "11111111111111111111111111111111", event: "BTTS" },
  ],
};
const mids = { WOL: 0.17, TIE: 0.22, ARS: 0.63, O25: 0.55 };

describe("kalshi prices", () => {
  it("reads cents and dollar fields", () => {
    expect(parseMarket({ market: { ticker: "X", yes_bid: 40, yes_ask: 44, last_price: 41 } }).mid).toBeCloseTo(0.42);
    expect(parseMarket({ market: { ticker: "X", yes_bid_dollars: "0.4000", yes_ask_dollars: "0.4400" } }).mid).toBeCloseTo(0.42);
  });
  it("falls back to last trade on a one-sided book", () => {
    expect(parseMarket({ market: { yes_bid: 0, yes_ask: 100, last_price: 37 } }).mid).toBeCloseTo(0.37);
    expect(parseMarket({ market: { yes_bid: 0, yes_ask: 100, last_price: 0 } }).mid).toBeNull();
  });
});

describe("prior", () => {
  it("fits a football joint and keeps the marginals", () => {
    expect(specTickers(spec).sort()).toEqual(["ARS", "O25", "TIE", "WOL"]);
    const p = buildPrior(spec, mids);
    expect(p.model).toBe("football");
    expect(p.base.reduce((a, b) => a + b, 0n)).toBe(PRICE_ONE);
    const away = p.probs.reduce((s, q, w) => s + (w & 1 ? q : 0), 0);
    expect(Math.abs(away - 0.63 / 1.02)).toBeLessThan(0.02);
    // Away win, under 2.5 and both teams scoring needs 1-2 or worse: three goals, so impossible.
    expect(p.valid.contains(0b101)).toBe(false);
  });

  it("uses a copula for legs without a football event", () => {
    const s: ClusterSpec = { ...spec, football: undefined, correlation: [[1, 0.5, 0], [0.5, 1, 0], [0, 0, 1]] };
    const p = buildPrior(s, { ARS: 0.6, O25: 0.5, BTTS: 0.5 });
    expect(p.model).toBe("copula");
    expect(p.valid.count()).toBe(8);
    expect(p.probs[0b011]).toBeGreaterThan(0.6 * 0.5 * 0.5);
  });
});
