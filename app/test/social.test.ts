import { describe, expect, it } from "vitest";
import { parseRoute, href } from "../src/route";
import { NAME_RULE, parseBettor, signedText } from "../src/data/social";

const A = "62sQSvJsuSnHnL1nhEyh1Bek2ny6sG9ysPbqvNzSP7KZ";
const SET = "0".repeat(63) + "a";

describe("social routes", () => {
  it("opens profiles, the leaderboard and groups", () => {
    expect(parseRoute(`#/u/${A}`)).toEqual({ page: "profile", address: A });
    expect(parseRoute("#/u/not-an-address")).toEqual({ page: "leaders" });
    expect(parseRoute("#/leaders")).toEqual({ page: "leaders" });
    expect(parseRoute("#/g/AbC_12-x")).toEqual({ page: "group", id: "AbC_12-x" });
    for (const r of [{ page: "profile", address: A }, { page: "leaders" }, { page: "group", id: "AbC_12-x" }] as const) expect(parseRoute(href(r))).toEqual(r);
  });

  it("keeps who shared a combo, with or without a stake", () => {
    expect(parseRoute(`#/c/Pool1/${SET}/25/${A}`)).toEqual({ page: "combo", cluster: "Pool1", set: SET, amount: 25, ref: A });
    expect(parseRoute(`#/c/Pool1/${SET}/0/${A}`)).toEqual({ page: "combo", cluster: "Pool1", set: SET, ref: A });
    expect(parseRoute(`#/c/Pool1/${SET}/0/junk`)).toEqual({ page: "combo", cluster: "Pool1", set: SET });
    expect(href({ page: "combo", cluster: "Pool1", set: SET, ref: A })).toBe(`#/c/Pool1/${SET}/0/${A}`);
    expect(href({ page: "combo", cluster: "Pool1", set: SET, amount: 5 })).toBe(`#/c/Pool1/${SET}/5`);
  });
});

describe("records from the indexer", () => {
  it("signs the same text the indexer checks", () => {
    // Must stay byte-identical to services/indexer/src/social.ts.
    expect(signedText.name(A, "sunday", 1700000000)).toBe(`Ordo username\nName: sunday\nWallet: ${A}\nTime: 1700000000`);
    expect(signedText.joinGroup(A, "g1", 5)).toBe(`Ordo group: join\nGroup: g1\nWallet: ${A}\nTime: 5`);
    expect(NAME_RULE.test("ab")).toBe(false);
    expect(NAME_RULE.test("sunday_parlays")).toBe(true);
  });

  it("reads amounts back as bigints", () => {
    const b = parseBettor({
      owner: A,
      name: null,
      bets: [{ position: "p", cluster: "c", set: SET, result: "won", staked: "4000000", value: "10000000", pnl: "6000000", shares: "10000000", firstAt: 1, lastAt: 2, sigs: ["s"] }],
      totals: { bets: 1, open: 0, won: 1, lost: 0, settledStake: "4000000", settledPnl: "6000000", pnl: "6000000", roiBps: 15000, winRate: 1 },
      copies: { trades: 2, copiers: 1, earned: "1200" },
      groups: [],
    });
    expect(b.bets[0].pnl).toBe(6_000_000n);
    expect(b.totals.roiBps).toBe(15000);
    expect(b.copies.earned).toBe(1200n);
  });
});
