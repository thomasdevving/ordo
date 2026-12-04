import { describe, expect, it } from "vitest";
import { candlePoints, PriceHistory } from "../src/history";
import { politeFetch } from "../src/markets";

describe("price history", () => {
  it("keeps a sample when a pick moves, or every half hour when nothing does", () => {
    const h = new PriceHistory();
    expect(h.record("pool", 1_000, [0.5, 0.3])).toBe(true);
    expect(h.record("pool", 1_010, [0.5005, 0.3])).toBe(false);
    expect(h.record("pool", 1_020, [0.51, 0.3])).toBe(true);
    expect(h.record("pool", 1_020 + 1_800, [0.51, 0.3])).toBe(true);
    expect(h.record("pool", 900, [0.2, 0.2])).toBe(false);
    expect(h.get("pool")!.t).toEqual([1_000, 1_020, 2_820]);
  });

  it("thins the older half once a pool has too many points", () => {
    const h = new PriceHistory();
    for (let i = 0; i <= 2_000; i++) h.record("pool", i, [i % 2 ? 0.4 : 0.6]);
    const s = h.get("pool")!;
    expect(s.t.length).toBeLessThan(1_600);
    expect(s.t.at(-1)).toBe(2_000);
    expect(s.t.length).toBe(s.p.length);
  });

  it("refuses broken prices", () => {
    const h = new PriceHistory();
    expect(h.record("pool", 1, [Number.NaN])).toBe(false);
    expect(h.record("pool", 1, [])).toBe(false);
  });
});

describe("Kalshi candles", () => {
  it("uses the bid-ask mid, the last price when a side is missing, and skips empty candles", () => {
    const pts = candlePoints({
      candlesticks: [
        { end_period_ts: 10, yes_bid: { close_dollars: "0.40" }, yes_ask: { close_dollars: "0.42" }, price: {} },
        { end_period_ts: 20, yes_bid: { close_dollars: "0" }, yes_ask: { close_dollars: "0.5" }, price: { previous_dollars: "0.45" } },
        { end_period_ts: 30, price: {} },
      ],
    });
    expect(pts).toEqual([
      [10, 0.41],
      [20, 0.45],
    ]);
  });

  it("never runs more requests at once than allowed", async () => {
    let active = 0;
    let peak = 0;
    const slow = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return new Response("{}");
    };
    const polite = politeFetch(slow, { concurrency: 2, gapMs: 0 });
    await Promise.all(Array.from({ length: 7 }, (_, i) => polite(String(i))));
    expect(peak).toBe(2);
  });

  it("queues requests and retries once after a 429", async () => {
    const calls: string[] = [];
    let first = true;
    const fake = async (url: string) => {
      calls.push(url);
      if (url === "a" && first) {
        first = false;
        return new Response("", { status: 429 });
      }
      return new Response("{}", { status: 200 });
    };
    const polite = politeFetch(fake, { concurrency: 1, gapMs: 0, wait: async () => {} });
    const [a, b] = await Promise.all([polite("a"), polite("b")]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(calls).toEqual(["a", "a", "b"]);
  });
});
