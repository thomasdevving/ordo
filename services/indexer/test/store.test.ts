import { describe, expect, it } from "vitest";
import { decodeCluster, eventsFromLogs } from "@predictorial/sdk";
import fixture from "../../../sdk/test/fixtures/cluster.json";
import { clusterView, markPosition } from "../src/api";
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
