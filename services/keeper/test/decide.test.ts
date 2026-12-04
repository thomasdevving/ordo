import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS, OutcomeSet, PRICE_ONE, RESOLVE_GRACE_SECONDS, type Cluster } from "@predictorial/sdk";
import { decide, nextBase } from "../src/decide";

const CLOSE = 1_800_000_000;

function cluster(status: number, base: bigint[] = [PRICE_ONE / 4n, PRICE_ONE / 4n, PRICE_ONE / 4n, PRICE_ONE / 4n]): Cluster {
  return {
    status,
    closeTime: CLOSE,
    numStates: base.length,
    numLegs: 2,
    base,
    lean: base.map(() => 0n),
    valid: OutcomeSet.full(base.length),
    params: DEFAULT_PARAMS,
  } as unknown as Cluster;
}

describe("crank decisions", () => {
  it("voids a cluster that never opened", () => {
    expect(decide(cluster(0), CLOSE - 1, null).kind).toBe("wait");
    expect(decide(cluster(0), CLOSE, null)).toEqual({ kind: "void", reason: "never-opened" });
  });

  it("closes at kickoff and resolves once every leg settles", () => {
    expect(decide(cluster(1), CLOSE - 1, null).kind).toBe("wait");
    expect(decide(cluster(1), CLOSE, null).kind).toBe("close");
    expect(decide(cluster(2), CLOSE + 60, ["yes", "pending"]).kind).toBe("wait");
    expect(decide(cluster(2), CLOSE + 60, ["yes", "no"])).toEqual({ kind: "resolve", reason: "settled" });
    expect(decide(cluster(2), CLOSE + 60, ["yes", "unexpected"])).toEqual({ kind: "resolve", reason: "unexpected" });
    expect(decide(cluster(2), CLOSE + RESOLVE_GRACE_SECONDS, ["pending", "no"])).toEqual({ kind: "resolve", reason: "timeout" });
  });

  it("leaves final clusters alone", () => {
    expect(decide(cluster(3), CLOSE * 2, null).kind).toBe("wait");
    expect(decide(cluster(4), CLOSE * 2, null).kind).toBe("wait");
  });
});

describe("base updates", () => {
  it("skips tiny moves and clips big ones to the bound", () => {
    const c = cluster(1);
    expect(nextBase(c, c.base.map((v) => v + 1000n))).toBeNull();
    const target = [PRICE_ONE / 2n, PRICE_ONE / 6n, PRICE_ONE / 6n, PRICE_ONE / 6n];
    const step = nextBase(c, target)!;
    const r = BigInt(c.params.maxBaseMoveBps);
    for (let w = 0; w < 4; w++) {
      expect(step[w] * 10_000n <= c.base[w] * (10_000n + r)).toBe(true);
      expect(step[w] * (10_000n + r) >= c.base[w] * 10_000n).toBe(true);
    }
    expect(step[0]).toBeGreaterThan(c.base[0]);
    expect(step[1]).toBeLessThan(c.base[1]);
  });
});

describe("crank decisions for live clusters", () => {
  const live = { cluster: "C", liveUntil: CLOSE + 3 * 3600, freshAt: CLOSE, maxStale: 20, liveFeeBps: 100, suspended: false } as never;
  const liveCluster = () => ({ ...cluster(1), live: true }) as Cluster;

  it("keeps a live cluster open until its window ends", () => {
    expect(decide(liveCluster(), CLOSE, null, live)).toEqual({ kind: "wait", why: "in play" });
    expect(decide(liveCluster(), CLOSE + 3 * 3600 - 1, null, live).kind).toBe("wait");
    expect(decide(liveCluster(), CLOSE + 3 * 3600, null, live).kind).toBe("close");
  });

  it("never closes a live cluster without its live account", () => {
    expect(decide(liveCluster(), CLOSE + 10 * 3600, null, null)).toEqual({ kind: "wait", why: "live account not loaded" });
  });
});
