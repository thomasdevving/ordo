import { describe, expect, it } from "vitest";
import { applyFloor, ClusterStatus, DEFAULT_PARAMS, openingLiquidity, OutcomeSet, toBaseVector, type Cluster } from "@predictorial/sdk";
import { maxStake, parsePicks, QuoteError, quoteCombo } from "../src/quote";

function pool(deposit = 2000): Cluster {
  const valid = OutcomeSet.full(4);
  const base = toBaseVector(applyFloor([0.3, 0.2, 0.2, 0.3], valid, 0.001), valid).slice(0, 4);
  const cash = BigInt(deposit * 1e6);
  const nil = "11111111111111111111111111111111" as Cluster["creator"];
  return {
    creator: nil, keeper: nil, mint: nil, vault: nil, legs: [], id: 0n, valid, base,
    liability: [0n, 0n, 0n, 0n], lean: [0n, 0n, 0n, 0n],
    b0: BigInt(Math.floor(openingLiquidity(deposit * 1e6))), openTime: 1_000, closeTime: 100_000, resolvedAt: 0,
    cash, protocolFees: 0n, integratorFees: 0n, totalLpShares: cash, lpSharesOutstanding: cash, lpPayoutPool: 0n,
    refundLiability: 0n, refundPool: 0n, reserved: 0n, volume: 0n, tradeCount: 0n, params: DEFAULT_PARAMS,
    realizedState: 0, numLegs: 2, numStates: 4, status: ClusterStatus.Open, statusName: "open", voidReason: 0, live: false,
  };
}

describe("picks", () => {
  it("reads leg and side", () => {
    expect(parsePicks("0y, 1:no", 2)).toEqual({ 0: true, 1: false });
  });
  it("refuses bad picks with a readable reason", () => {
    expect(() => parsePicks("", 2)).toThrow(QuoteError);
    expect(() => parsePicks("3y", 2)).toThrow(/legs 0 to 1/);
    expect(() => parsePicks("0y,0n", 2)).toThrow(/twice/);
  });
});

describe("quotes", () => {
  it("charges the stake asked for, fees included", () => {
    const q = quoteCombo("p", pool(), null, 2_000, { 0: true, 1: true }, { stake: 10 });
    expect(q.ok).toBe(true);
    expect(q.stake).toBeCloseTo(10, 1);
    expect(q.price).toBeCloseTo(0.3, 2);
    expect(q.payout).toBeGreaterThan(q.stake);
    expect(q.integratorFee).toBe(0);
  });
  it("pays a routing app a share of the fee", () => {
    const q = quoteCombo("p", pool(), null, 2_000, { 0: true }, { stake: 50 }, true);
    expect(q.integratorFee).toBeGreaterThan(0);
    expect(q.integratorFee).toBeLessThan(q.fee);
  });
  it("gives the same cap to everyone, and a deeper pool a higher one", () => {
    const small = maxStake(pool(2000), null, OutcomeSet.combo(2, { 0: true, 1: true }), 2_000);
    const big = maxStake(pool(10_000), null, OutcomeSet.combo(2, { 0: true, 1: true }), 2_000);
    expect(small).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(small * 4);
  });
});
