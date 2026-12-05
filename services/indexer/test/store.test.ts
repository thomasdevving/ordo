import { describe, expect, it } from "vitest";
import { decodeCluster, eventsFromLogs, OutcomeSet } from "@predictorial/sdk";
import fixture from "../../../sdk/test/fixtures/cluster.json";
import { clusterView, markPosition } from "../src/api";
import { poolName } from "../src/markets";
import { Store } from "../src/store";

const b64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));

describe("indexer store", () => {
  it("folds trades from program logs", () => {
    const store = new Store();
    const events = eventsFromLogs(fixture.logs);
    store.applyTransaction("sig1", 1, fixture.now, events);
    store.applyTransaction("sig1", 1, fixture.now, events);
    expect(store.trades).toHaveLength(2);
    const pos = [...store.positions.values()].find((p) => p.set === fixture.trade.set)!;
    expect(pos.shares).toBe(BigInt(fixture.trade.shares));
    expect(pos.spent).toBe(BigInt(fixture.trade.paid));
    const totals = store.totals();
    expect(totals.trades).toBe(2);
    expect(totals.traders).toBeGreaterThanOrEqual(1);
    const [top] = store.leaderboard(() => 0n);
    expect(top.pnl).toBeLessThan(0n);
  });

  it("marks positions and reports solvency from the account", () => {
    const c = decodeCluster(b64(fixture.clusterData));
    const view = clusterView(fixture.cluster, c, fixture.now);
    expect(view.headroom).toBeGreaterThanOrEqual(0n);
    expect(view.prices.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    const value = markPosition(c, { cluster: fixture.cluster, owner: fixture.owner, position: "", set: fixture.trade.set, shares: 10_000_000n, spent: 0n, claimed: 0n }, fixture.now);
    expect(value).toBeGreaterThan(0n);
    expect(value).toBeLessThan(10_000_000n);
  });
});


describe("pool names", () => {
  it("uses the game title when every leg is about one game", () => {
    const titles = new Map([
      ["KXNBAGAME-26DEC03WASMIA", "Washington vs Miami"],
      ["KXNBATOTAL-26DEC03WASMIA", "Washington vs Miami: Total Points"],
      ["KXNBASPREAD-26DEC03WASMIA", "Washington vs Miami: Spreads"],
    ]);
    expect(poolName(["KXNBAGAME-26DEC03WASMIA-MIA", "KXNBASPREAD-26DEC03WASMIA-MIA7", "KXNBATOTAL-26DEC03WASMIA-220"], titles)).toBe("Washington vs Miami");
  });

  it("names the NFL race and joins unrelated events", () => {
    expect(poolName(["KXNFLAFCCHAMP-27-BUF", "KXSB-27-BUF"], new Map())).toBe("Road to the Super Bowl");
    const titles = new Map([
      ["KXSOLD26-27JAN0100", "SOL price on Jan 1, 2027?"],
      ["KXBTCY-27JAN0100", "Bitcoin price on Jan 1, 2027?"],
    ]);
    expect(poolName(["KXSOLD26-27JAN0100-T99.99", "KXBTCY-27JAN0100-B62500"], titles)).toBe("SOL price on Jan 1, 2027? + Bitcoin price on Jan 1, 2027?");
    // "at" in a crypto title must not make it look like a game.
    const atTitle = new Map([["KXBTCY-27JAN0100", "Bitcoin price at the end of 2026"]]);
    expect(poolName(["KXBTCY-27JAN0100-B62500", "KXSOLD26-27JAN0100-T99.99"], atTitle)).toBe("Bitcoin price at the end of 2026 + KXSOLD26-27JAN0100");
  });
});

describe("in-play pools", () => {
  it("values open bets while betting is paused, and shows the live window", async () => {
    const live = (await import("../../../sdk/test/fixtures/live.json")).default;
    const { decodeCluster, decodeLiveMarket } = await import("@predictorial/sdk");
    const b = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
    const c = decodeCluster(b(live.clusterData));
    const l = decodeLiveMarket(b(live.liveData));
    const book = { cluster: live.cluster, owner: live.trader, position: "", set: "0000000000000008000000000000000000000000000000000000000000000000", shares: 10_000_000n, spent: 0n, claimed: 0n };
    const paused = { ...l, suspended: true, freshAt: 0 };
    expect(markPosition(c, book, live.now, paused)).toBeGreaterThan(0n);
    // Without its live account a live pool can't be priced, so it marks at zero rather than guessing.
    expect(markPosition(c, book, live.now, null)).toBe(0n);
    const view = clusterView(live.cluster, c, live.now, l);
    expect(view.live).toEqual({ until: l.liveUntil, suspended: false, freshAt: l.freshAt, maxStale: 20, feeBps: 150 });
    expect(clusterView(live.cluster, { ...c, live: false }, live.now, l).live).toBeNull();
  });
});

describe("settlement transactions", () => {
  it("remembers which transaction settled or voided a pool", () => {
    const store = new Store();
    const pool = "Pool1111111111111111111111111111111111111111";
    store.applyTransaction("settle-sig", 9, 1_700, [{ name: "ClusterSettled", cluster: pool, realizedState: 3, reserved: 0n, lpPool: 0n } as never]);
    expect(store.clusters.get(pool)).toMatchObject({ status: "settled", realizedState: 3, resolvedSig: "settle-sig", resolvedTime: 1_700 });
    store.applyTransaction("void-sig", 10, 1_800, [{ name: "ClusterVoided", cluster: "Other", reason: 1, refundPool: 0n, lpPool: 0n } as never]);
    expect(store.clusters.get("Other")).toMatchObject({ status: "voided", resolvedSig: "void-sig" });
  });
});

describe("LP results", () => {
  it("count what bettors paid in, less winning bets, protocol and app fees", () => {
    const store = new Store();
    const pool = "Pool1111111111111111111111111111111111111111";
    const win = OutcomeSet.fromStates([0, 1]).toHex();
    const lose = OutcomeSet.fromStates([2]).toHex();
    const trade = (position: string, set: string, shares: bigint, cost: bigint) =>
      ({ name: "Traded", cluster: pool, owner: position, position, outcomeSet: OutcomeSet.fromHex(set), shares, cost, fee: 1_000_000n, feeProtocol: 200_000n, feeIntegrator: 100_000n, integrator: null, priceBefore: 0.5, b: 1n }) as never;
    store.applyTransaction("dep", 1, 1, [{ name: "LiquidityDeposited", cluster: pool, owner: "lp", amount: 100_000_000n } as never]);
    store.applyTransaction("t1", 2, 2, [trade("a", win, 20_000_000n, 10_000_000n)]);
    store.applyTransaction("t2", 3, 3, [trade("b", lose, 30_000_000n, 9_000_000n)]);
    store.applyTransaction("s", 4, 4, [{ name: "ClusterSettled", cluster: pool, realizedState: 1, reserved: 0n, lpPool: 0n } as never]);
    const r = store.lpResults();
    // Paid in 21 incl. fees, owed 20 to the winner, 0.6 of fees left the vault: LPs made 0.4.
    expect(r.rows[0]).toMatchObject({ cluster: pool, deposited: 100_000_000n, lpPnl: 400_000n, returnBps: 40, bettors: 2 });
    expect(r).toMatchObject({ pools: 1, winning: 1, lpPnl: 400_000n });
  });
});
