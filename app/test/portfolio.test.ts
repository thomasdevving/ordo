import { describe, expect, it } from "vitest";
import { portfolioOf } from "../src/data/portfolio";
import type { BetRecord } from "../src/data/social";
import { clip } from "../src/data/history";
import { isFollowed, teamKey } from "../src/data/favourites";
import { openProposal } from "../src/data/settlement";

const bet = (over: Partial<BetRecord>): BetRecord => ({
  position: Math.random().toString(36),
  cluster: "nba1",
  set: "00",
  result: "won",
  staked: 10_000_000n,
  value: 0n,
  pnl: 0n,
  shares: 25_000_000n,
  firstAt: 100,
  lastAt: 200,
  sigs: [],
  ...over,
});

describe("portfolio", () => {
  const games = { nba1: { name: "A vs B", category: "NBA", legs: [] }, epl1: { name: "C vs D", category: "Premier League", legs: [] } };
  const bets = [
    bet({ result: "won", pnl: 15_000_000n, lastAt: 300 }),
    bet({ result: "lost", pnl: -10_000_000n, lastAt: 400, cluster: "epl1" }),
    bet({ result: "lost", pnl: -5_000_000n, staked: 5_000_000n, lastAt: 500 }),
    bet({ result: "open", value: 8_000_000n, staked: 6_000_000n, lastAt: 600, cluster: "epl1" }),
    bet({ result: "void", pnl: 0n, lastAt: 450 }),
  ];
  const p = portfolioOf({ bets, games });

  it("builds a cumulative P&L curve over settled bets, oldest first", () => {
    expect(p.curve).toEqual([
      [100, 0],
      [300, 15],
      [400, 5],
      [450, 5],
      [500, 0],
    ]);
  });

  it("breaks results down by sport, biggest stake first, voids left out of P&L", () => {
    expect(p.bySport.map((r) => [r.sport, r.bets, r.settled, r.won, r.pnl, r.roiBps])).toEqual([
      ["NBA", 3, 2, 1, 10_000_000n, 6_666],
      ["Premier League", 2, 1, 0, -10_000_000n, -10_000],
    ]);
  });

  it("tracks open value, highlights and the current streak", () => {
    expect(p.openValue).toBe(8_000_000n);
    expect(p.openStake).toBe(6_000_000n);
    expect(p.best?.pnl).toBe(15_000_000n);
    expect(p.worst?.pnl).toBe(-10_000_000n);
    expect(p.streak).toEqual({ kind: "lost", n: 2 });
  });
});

describe("game page helpers", () => {
  it("clips a series to a window and starts it at the edge", () => {
    expect(clip([[1, 0.2], [5, 0.3], [9, 0.4]], 4, 8)).toEqual([[4, 0.2], [5, 0.3]]);
  });

  it("follows a game when it or either team is starred", () => {
    const f = { games: ["pool1"], teams: [teamKey("Atlético Madrid")] };
    expect(isFollowed(f, "pool1", null)).toBe(true);
    expect(isFollowed(f, "pool2", ["Atletico Madrid", "Getafe"])).toBe(true);
    expect(isFollowed(f, "pool2", ["Chelsea", "Liverpool"])).toBe(false);
  });

  it("knows which proposal is still open", () => {
    const ev = (name: "ResultProposed" | "ResultChallenged" | "ResultFinalized", sig: string) => ({ name, sig, time: 0 });
    expect(openProposal({ ticker: "", ledger: "", source: null, outcome: "pending", events: [ev("ResultProposed", "a")] })?.sig).toBe("a");
    expect(openProposal({ ticker: "", ledger: "", source: null, outcome: "pending", events: [ev("ResultProposed", "a"), ev("ResultChallenged", "b")] })).toBeNull();
    expect(openProposal({ ticker: "", ledger: "", source: null, outcome: "yes", events: [ev("ResultProposed", "a"), ev("ResultFinalized", "c")] })).toBeNull();
  });
});
