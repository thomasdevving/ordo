import { describe, expect, it } from "vitest";
import { address } from "@solana/kit";
import { Store } from "../src/store";

const C = address("11111111111111111111111111111111");

describe("hedge events", () => {
  it("track what the vault spent, holds and got back", () => {
    const s = new Store();
    s.applyTransaction("a", 1, 1, [{ name: "HedgePlaced", cluster: C, leg: 1, side: 1, usdcIn: 3_000_000n, tokens: 6_451_610n, worstBefore: -1n, worstAfter: -2n }]);
    s.applyTransaction("b", 2, 2, [{ name: "HedgePlaced", cluster: C, leg: 1, side: 1, usdcIn: 1_000_000n, tokens: 2_000_000n, worstBefore: -2n, worstAfter: -3n }]);
    let h = s.clusters.get(C)!.hedges;
    expect([h.count, h.spent, h.held.get("1:1")]).toEqual([2, 4_000_000n, 8_451_610n]);
    s.applyTransaction("c", 3, 3, [{ name: "HedgeRedeemed", cluster: C, leg: 1, side: 1, tokens: 8_451_610n, paid: 8_451_610n }]);
    h = s.clusters.get(C)!.hedges;
    expect([h.redeemed, h.held.size]).toEqual([8_451_610n, 0]);
  });
});
