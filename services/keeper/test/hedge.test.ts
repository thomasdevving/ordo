import { describe, expect, it } from "vitest";
import { OutcomeSet } from "@predictorial/sdk";
import { exposed, HEDGE_DEFAULTS, planVaultHedge, redeemable, reserveTopUp, yesPpm } from "../src/hedge";

const USDC = 1_000_000n;
function cluster(liability: bigint[], cash: bigint) {
  return { liability: [...liability, ...Array(256 - liability.length).fill(0n)], valid: OutcomeSet.full(liability.length), numStates: liability.length, numLegs: Math.log2(liability.length), cash };
}

describe("keeper hedging", () => {
  // Two legs; everyone backed both to hit, so the vault owes 700 USDC on state 3 against 1,000 cash.
  const lopsided = cluster([50n * USDC, 120n * USDC, 100n * USDC, 700n * USDC], 1_000n * USDC);

  it("waits until the largest liability reaches the trigger", () => {
    expect(exposed(lopsided)).toBe(true);
    expect(exposed(cluster([50n * USDC, 120n * USDC, 100n * USDC, 500n * USDC], 1_000n * USDC))).toBe(false);
    expect(planVaultHedge(cluster([50n * USDC, 120n * USDC, 100n * USDC, 500n * USDC], 1_000n * USDC), [0.5, 0.5], [0.5, 0.5])).toBeNull();
  });

  it("covers the hot outcome on the cheaper leg, within the per-hedge cap", () => {
    const h = planVaultHedge(lopsided, [0.62, 0.45], [0.6, 0.45])!;
    // Cap: 2% of 1,000 cash = 20 USDC, under the 25 USDC ceiling.
    expect(h.usdcIn).toBeLessThanOrEqual(20n * USDC);
    // Leg 1 YES (0.45 + 1.5¢) buys more cover per dollar than leg 0 YES (0.62 + 1.5¢).
    expect(h).toMatchObject({ leg: 1, side: "yes", yesPrice: 450_000, spread: HEDGE_DEFAULTS.spread, ask: 465_000n });
    expect(h.worstAfter).toBeLessThan(h.worstBefore);
  });

  it("skips legs without a usable Kalshi price", () => {
    expect(planVaultHedge(lopsided, [null, null], [0.6, 0.45])).toBeNull();
    expect(planVaultHedge(lopsided, [0.62, null], [0.6, 0.45])!.leg).toBe(0);
  });

  it("never pays much more for cover than the pool's own price", () => {
    // Leg 1 YES costs 46.5¢ on the exchange but the pool prices it at 40¢: skipped.
    expect(planVaultHedge(lopsided, [0.62, 0.45], [0.6, 0.4])!.leg).toBe(0);
    // Both legs well above the pool's price: no hedge at all.
    expect(planVaultHedge(lopsided, [0.62, 0.45], [0.5, 0.3])).toBeNull();
  });

  it("keeps the exchange reserve able to pay every token", () => {
    // Nothing sold yet: 100 tokens bought for 40 USDC need 60 more in the reserve.
    expect(reserveTopUp(null, 0n, { side: "yes", tokens: 100n, usdcIn: 40n })).toBe(60n);
    // The larger side sets the bar; a reserve already above it needs nothing.
    expect(reserveTopUp({ soldYes: 0n, soldNo: 300n }, 300n, { side: "yes", tokens: 100n, usdcIn: 40n })).toBe(0n);
    expect(reserveTopUp({ soldYes: 250n, soldNo: 0n }, 250n, { side: "yes", tokens: 100n, usdcIn: 40n })).toBe(60n);
  });

  it("redeems only legs that have settled", () => {
    const book = { yes: [5n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], no: [0n, 7n, 0n, 0n, 0n, 0n, 0n, 0n] };
    expect(redeemable(book, ["yes", "pending"])).toEqual([{ leg: 0, side: "yes" }]);
    expect(redeemable(book, ["no", "yes"])).toEqual([
      { leg: 0, side: "yes" },
      { leg: 1, side: "no" },
    ]);
  });

  it("keeps quoted prices strictly inside (0, 1)", () => {
    expect(yesPpm(0)).toBe(1_000);
    expect(yesPpm(1)).toBe(999_000);
    expect(yesPpm(0.5)).toBe(500_000);
  });
});
