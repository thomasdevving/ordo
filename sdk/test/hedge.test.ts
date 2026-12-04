import { describe, expect, it } from "vitest";
import { address, AccountRole } from "@solana/kit";
import {
  decodeEvent,
  decodeExchangeMarket,
  decodeHedgeBook,
  exchangeAsk,
  exchangeMintAddress,
  exchangeAddress,
  hedge,
  hedgeBookAddress,
  OutcomeSet,
  planHedge,
  redeemHedge,
  tokensFor,
  worstCase,
  Writer,
  LEDGER_MIRROR_PROGRAM_ID,
  PROGRAM_ID,
} from "../src";
import ammIdl from "../src/idl/combo_amm.json";
import mirrorIdl from "../src/idl/ledger_mirror.json";

const A = address("11111111111111111111111111111111");
const B = address("SysvarC1ock11111111111111111111111111111111");

function book(liability: bigint[], cash: bigint, valid = OutcomeSet.full(liability.length)) {
  return { liability: [...liability, ...Array(256 - liability.length).fill(0n)], valid, numStates: liability.length, numLegs: Math.log2(liability.length), cash };
}

describe("exchange pricing", () => {
  it("adds the spread to the side bought and clamps to 1–99¢", () => {
    const m = { yesPrice: 620_000, spread: 15_000 };
    expect(exchangeAsk(m, "yes")).toBe(635_000n);
    expect(exchangeAsk(m, "no")).toBe(395_000n);
    expect(exchangeAsk({ yesPrice: 999_000, spread: 15_000 }, "yes")).toBe(990_000n);
    expect(exchangeAsk({ yesPrice: 999_000, spread: 15_000 }, "no")).toBe(16_000n);
    expect(exchangeAsk({ yesPrice: 999_000, spread: 0 }, "no")).toBe(10_000n);
    expect(tokensFor(635_000n, 635_000n)).toBe(1_000_000n);
  });

  it("decodes an exchange market and a hedge book", () => {
    const disc = mirrorIdl.accounts.find((a) => a.name === "ExchangeMarket")!.discriminator;
    const m = new Writer().bytes(disc).address(A).address(B).address(A).address(B).address(A).u32(620_000).u32(15_000).i64(1_700_000_000n).u32(60).u64(5n).u64(7n).u8(254).done();
    expect(decodeExchangeMarket(m)).toMatchObject({ ledger: A, usdcMint: B, yesPrice: 620_000, spread: 15_000, quotedAt: 1_700_000_000, maxStale: 60, soldYes: 5n, soldNo: 7n });
    const hb = ammIdl.accounts.find((a) => a.name === "HedgeBook")!.discriminator;
    const wr = new Writer().bytes(hb).address(A);
    for (let i = 0; i < 16; i++) wr.u64(BigInt(i));
    const decoded = decodeHedgeBook(wr.u64(100n).u64(40n).u8(1).done());
    expect(decoded.yes).toEqual([0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n]);
    expect(decoded.no[0]).toBe(8n);
    expect([decoded.spent, decoded.redeemed]).toEqual([100n, 40n]);
  });

  it("decodes hedge events", () => {
    const disc = ammIdl.events.find((e) => e.name === "HedgePlaced")!.discriminator;
    const ev = decodeEvent(new Writer().bytes(disc).address(A).u8(1).u8(1).u64(10n).u64(16n).i64(-5n).i64(-11n).done());
    expect(ev).toEqual({ name: "HedgePlaced", cluster: A, leg: 1, side: 1, usdcIn: 10n, tokens: 16n, worstBefore: -5n, worstAfter: -11n });
  });
});

describe("planHedge", () => {
  // Two legs; state w has leg0 = bit0, leg1 = bit1. The vault owes 900 if both legs hit.
  const c = book([100n, 200n, 150n, 900n], 1_000n);

  it("computes the worst case over valid states only", () => {
    expect(worstCase(c)).toBe(-100n);
    expect(worstCase(book([100n, 200n, 150n, 900n], 1_000n, OutcomeSet.fromStates([0, 1, 2])))).toBe(-800n);
  });

  it("covers the worst state on its cheapest leg, only down to the next-worst state", () => {
    const asks = (leg: number, side: string) => (side === "yes" ? (leg === 0 ? 500_000n : 400_000n) : 500_000n);
    const p = planHedge(c, asks, { triggerBps: 5_000, maxSpend: 10_000n })!;
    // Leg 1 YES covers states 2 and 3; the next-worst uncovered state owes 200, so 700 tokens at 0.40.
    expect(p).toMatchObject({ leg: 1, side: "yes", tokens: 700n, usdcIn: 280n, worstBefore: -100n });
    // After: liabilities 100, 200, -550, 200; cash 720. Worst = 200 − 720.
    expect(p.worstAfter).toBe(-520n);
  });

  it("caps the spend and skips quiet books and missing markets", () => {
    const p = planHedge(c, () => 400_000n, { triggerBps: 5_000, maxSpend: 100n })!;
    expect(p.usdcIn).toBe(100n);
    expect(p.tokens).toBe(250n);
    expect(planHedge(c, () => 400_000n, { triggerBps: 9_500, maxSpend: 10_000n })).toBeNull();
    expect(planHedge(c, () => null, { triggerBps: 5_000, maxSpend: 10_000n })).toBeNull();
    // A flat book has no state to cover more than the others.
    expect(planHedge(book([600n, 600n, 600n, 600n], 1_000n), () => 400_000n, { triggerBps: 5_000, maxSpend: 10_000n })).toBeNull();
  });
});

describe("hedge instructions", () => {
  it("lists accounts in the program's order", async () => {
    const keeper = { address: B, signTransactions: async () => [] } as never;
    const ix = await hedge({ keeper, cluster: A, ledger: B, leg: 2, side: "no", usdcIn: 5n, minTokens: 9n, mint: A });
    const order = ammIdl.instructions.find((i) => i.name === "hedge")!.accounts;
    expect(ix.accounts!.length).toBe(order.length);
    order.forEach((acc, i) => {
      const role = ix.accounts![i].role;
      expect(role === AccountRole.WRITABLE || role === AccountRole.WRITABLE_SIGNER).toBe(!!(acc as { writable?: boolean }).writable);
    });
    const market = await exchangeAddress(B);
    expect(ix.accounts![8].address).toBe(market);
    expect(ix.accounts![10].address).toBe(await exchangeMintAddress(market, "no"));
    expect(ix.accounts![3].address).toBe(await hedgeBookAddress(A));
    expect(ix.accounts![7].address).toBe(LEDGER_MIRROR_PROGRAM_ID);
    expect(ix.programAddress).toBe(PROGRAM_ID);
    expect(Array.from(ix.data!.subarray(8))).toEqual([2, 0, 5, 0, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0]);

    const rd = await redeemHedge({ payer: keeper, cluster: A, ledger: B, leg: 2, side: "no", mint: A });
    expect(rd.accounts!.length).toBe(ammIdl.instructions.find((i) => i.name === "redeem_hedge")!.accounts.length);
  });
});
