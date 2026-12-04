import { describe, expect, it } from "vitest";
import { categoryOf, constrainedJoint, constraintMask, fitLadder, legLabel, noLabel, normCdf, OutcomeSet, pointsJoint, pointsPropsJoint } from "../src";

const marginal = (probs: number[], leg: number) => probs.reduce((s, p, w) => (((w >> leg) & 1) === 1 ? s + p : s), 0);

describe("normal helpers", () => {
  it("normCdf matches known values", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7);
    expect(normCdf(1.959964)).toBeCloseTo(0.975, 5);
    expect(normCdf(-1)).toBeCloseTo(0.158655, 5);
  });

  it("recovers mean and sd from a ladder of 'beats the line' prices", () => {
    const truth = { mean: 6, sd: 12 };
    const ladder = [-10, -4, 0, 3.5, 6.5, 9.5, 14, 20].map((line) => ({ line, p: 1 - normCdf((line - truth.mean) / truth.sd) }));
    const fit = fitLadder(ladder, 10);
    expect(fit.mean).toBeCloseTo(6, 1);
    expect(fit.sd).toBeCloseTo(12, 1);
  });

  it("falls back to a default spread when the ladder has one usable rung", () => {
    const fit = fitLadder([{ line: 220.5, p: 0.5 }, { line: 260.5, p: 0.01 }], 18);
    expect(fit).toEqual({ mean: 220.5, sd: 18 });
  });
});

describe("pointsJoint", () => {
  // Legs: favourite wins, favourite covers 6.5, over 219.5, over 229.5.
  const legs = [
    { on: "margin" as const, line: 0 },
    { on: "margin" as const, line: 6.5 },
    { on: "total" as const, line: 219.5 },
    { on: "total" as const, line: 229.5 },
  ];
  const margin = { mean: 6, sd: 12 };
  const total = { mean: 222, sd: 18 };
  const { probs, valid } = pointsJoint(legs, margin, total);

  it("rules out covering without winning and the high total without the low one", () => {
    const cover = 1 << 1;
    const highTotal = 1 << 3;
    for (let w = 0; w < 16; w++) {
      const impossible = ((w & cover) !== 0 && (w & 1) === 0) || ((w & highTotal) !== 0 && (w & (1 << 2)) === 0);
      expect(valid.contains(w)).toBe(!impossible);
      if (impossible) expect(probs[w]).toBe(0);
    }
    expect(valid.count()).toBe(9);
  });

  it("matches each leg's own probability", () => {
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(marginal(probs, 0)).toBeCloseTo(1 - normCdf(-6 / 12), 9);
    expect(marginal(probs, 1)).toBeCloseTo(1 - normCdf(0.5 / 12), 9);
    expect(marginal(probs, 2)).toBeCloseTo(1 - normCdf(-2.5 / 18), 9);
  });

  it("treats margin and total as independent", () => {
    const winAndOver = probs.reduce((s, p, w) => ((w & 0b101) === 0b101 ? s + p : s), 0);
    expect(winAndOver).toBeCloseTo(marginal(probs, 0) * marginal(probs, 2), 9);
  });
});

describe("constrained races", () => {
  // Legs: A wins conference, B wins conference, A wins final, B wins final.
  const valid = constraintMask(4, { exclusive: [[0, 1], [2, 3]], implies: [[2, 0], [3, 1]] });

  it("keeps only states the rules allow", () => {
    expect(valid.contains(0b0101)).toBe(true); // A wins both
    expect(valid.contains(0b0100)).toBe(false); // A wins final without the conference
    expect(valid.contains(0b0011)).toBe(false); // both win the conference
    expect(valid.count()).toBe(5);
  });

  it("matches the marginals it is given", () => {
    const probs = constrainedJoint([0.45, 0.3, 0.2, 0.12], valid);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    [0.45, 0.3, 0.2, 0.12].forEach((m, i) => expect(marginal(probs, i)).toBeCloseTo(m, 6));
    for (let w = 0; w < 16; w++) if (!valid.contains(w)) expect(probs[w]).toBe(0);
  });

  it("works on a single-state-free table", () => {
    const probs = constrainedJoint([0.5], OutcomeSet.full(2));
    expect(probs).toEqual([0.5, 0.5]);
  });
});

describe("Kalshi labels", () => {
  const m = (ticker: string, yesSubTitle: string) => ({ ticker, title: "", yesSubTitle });
  it("reads like a bet slip", () => {
    expect(legLabel(m("KXNBAGAME-26DEC03WASMIA-MIA", "Miami"))).toBe("Miami win");
    expect(legLabel(m("KXEPLGAME-26DEC05CFCLFC-TIE", "Tie"))).toBe("Draw");
    expect(legLabel(m("KXEPLTOTAL-26DEC05CFCLFC-3", "Over 2.5 goals scored"))).toBe("Over 2.5 goals");
    expect(legLabel(m("KXEPLBTTS-26DEC05CFCLFC-BTTS", "Both Teams To Score"))).toBe("Both teams score");
    expect(legLabel(m("KXSB-27-BUF", "Buffalo"))).toBe("Buffalo win the Super Bowl");
    expect(legLabel(m("KXSOLD26-27JAN0100-T99.99", "100 or above"))).toBe("SOL $100 or above");
    expect(categoryOf("KXBTCY-27JAN0100-B62500")).toBe("Crypto");
    expect(categoryOf("KXUCLGAME-26DEC08VIKFEY-VIK")).toBe("Champions League");
  });
});

describe("player props", () => {
  const legs = [
    { on: "margin" as const, line: 0 },
    { on: "margin" as const, line: 5.5 },
    { on: "total" as const, line: 226.5 },
  ];
  const margin = { mean: 4, sd: 12 };
  const total = { mean: 226, sd: 18 };
  const star = { p: 0.48, total: 0.35, margin: 0.15 };
  const rival = { p: 0.52, total: 0.35, margin: -0.15 };
  const { probs, valid } = pointsPropsJoint(legs, margin, total, [star, rival]);
  const legP = (i: number) => probs.reduce((s, p, w) => (((w >> i) & 1) === 1 ? s + p : s), 0);
  const both = (i: number, j: number) => probs.reduce((s, p, w) => (((w >> i) & 1) && ((w >> j) & 1) ? s + p : s), 0);

  it("keeps each leg at its own price", () => {
    const game = pointsJoint(legs, margin, total);
    for (let i = 0; i < 3; i++) expect(legP(i)).toBeCloseTo(game.probs.reduce((s, p, w) => (((w >> i) & 1) === 1 ? s + p : s), 0), 6);
    expect(legP(3)).toBeCloseTo(0.48, 6);
    expect(legP(4)).toBeCloseTo(0.52, 6);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  });

  it("ties props to the game: stars land with the over, and with their own team winning", () => {
    expect(both(3, 2)).toBeGreaterThan(legP(3) * legP(2) + 0.02);
    expect(both(4, 3)).toBeGreaterThan(legP(4) * legP(3));
    // The favourite's star goes with the favourite winning; the underdog's against it.
    expect(both(3, 0)).toBeGreaterThan(legP(3) * legP(0));
    expect(both(4, 0)).toBeLessThan(legP(4) * legP(0));
  });

  it("keeps impossible game combos out, whatever the props do", () => {
    // Covering 5.5 while losing can't happen.
    for (let w = 0; w < 32; w++) if ((w & 2) && !(w & 1)) expect(valid.contains(w)).toBe(false);
    expect(valid.count()).toBe(pointsJoint(legs, margin, total).valid.count() * 4);
  });

  it("labels props in plain words, both ways", () => {
    expect(legLabel({ ticker: "KXNBAPTS-26DEC04PHIATL-ATLOOKONGWU17-15", title: "", yesSubTitle: "Onyeka Okongwu: 15+" })).toBe("Onyeka Okongwu 15+ points");
    expect(legLabel({ ticker: "KXNFLTD-26DEC06CINCLE-CLEHFANNIN44-1", title: "", yesSubTitle: "Harold Fannin Jr.: 1+" })).toBe("Harold Fannin Jr. scores a touchdown");
    expect(legLabel({ ticker: "KXNHLGOAL-26DEC04SJNYI-SJAGAUDETTE81-1", title: "", yesSubTitle: "Adam Gaudette: 1+" })).toBe("Adam Gaudette scores");
    expect(noLabel("Onyeka Okongwu 15+ points")).toBe("Onyeka Okongwu under 15 points");
    expect(noLabel("Harold Fannin Jr. scores a touchdown")).toBe("Harold Fannin Jr. doesn't score a touchdown");
    expect(noLabel("Adam Gaudette scores")).toBe("Adam Gaudette doesn't score");
    expect(categoryOf("KXNHLGOAL-26DEC04SJNYI-SJAGAUDETTE81-1")).toBe("NHL");
  });
});
