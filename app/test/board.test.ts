import { describe, expect, it } from "vitest";
import { dayStart } from "../src/ui/Home";

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime() / 1000;

describe("betting days", () => {
  it("counts a game after midnight as tonight", () => {
    const now = at(4, 15);
    expect(dayStart(now, 1)).toBe(at(5, 6));
    expect(at(5, 0, 55)).toBeLessThan(dayStart(now, 1));
    expect(dayStart(now, 2)).toBe(at(6, 6));
  });

  it("keeps the evening's day until 6am", () => {
    expect(dayStart(at(5, 2), 0)).toBe(at(4, 6));
    expect(dayStart(at(5, 2), 1)).toBe(at(5, 6));
    expect(dayStart(at(5, 7), 0)).toBe(at(5, 6));
  });
});

import { isTestPool } from "../src/data/markets";

describe("test pools", () => {
  it("keeps the devnet test scripts' pools off the board", () => {
    expect(isTestPool("LIVETEST-1796395296")).toBe(true);
    expect(isTestPool("RECEIPT-1796378359")).toBe(true);
    expect(isTestPool("CARRYTEST-1796378359")).toBe(true);
    expect(isTestPool("Philadelphia vs Atlanta")).toBe(false);
  });
});

import { cachedMarkets, fetchMarkets, MARKETS_CACHE_MAX_AGE_S } from "../src/data/markets";
import { afterEach, vi } from "vitest";

describe("saved market list", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  afterEach(() => {
    store.clear();
    vi.unstubAllGlobals();
  });
  const row = { address: "A", name: "Philadelphia vs Atlanta", category: "NBA", status: "open", closeTime: 100, live: null, legs: [], cash: "5", volume: "0", trades: "2" };

  it("shows the last list on the next visit, test pools left out", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify([row, { ...row, address: "T", name: "LIVETEST-123" }])));
    await fetchMarkets();
    const saved = cachedMarkets();
    expect(saved?.map((m) => m.address)).toEqual(["A"]);
    expect(saved?.[0].cash).toBe(5n);
    expect(saved?.[0].trades).toBe(2);
  });

  it("ignores a list older than a day or one that can't be read", () => {
    const now = Math.floor(Date.now() / 1000);
    store.set("ordo.markets.v1", JSON.stringify({ at: now - MARKETS_CACHE_MAX_AGE_S - 1, rows: [row] }));
    expect(cachedMarkets(now)).toBeNull();
    store.set("ordo.markets.v1", "{not json");
    expect(cachedMarkets(now)).toBeNull();
  });
});
