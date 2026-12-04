import { describe, expect, it } from "vitest";
import { staleWhileRevalidate } from "../src/markets";

describe("label cache", () => {
  it("serves the old value at once after expiry and refreshes behind it", async () => {
    let now = 0;
    let calls = 0;
    let value = "v1";
    const get = staleWhileRevalidate(async () => (calls++, value), 1000, () => now);
    expect(await get("k")).toBe("v1");
    now = 5000;
    value = "v2";
    // Expired: the caller gets v1 straight away, the refresh runs behind it.
    expect(await get("k")).toBe("v1");
    await new Promise((r) => setTimeout(r, 0));
    expect(await get("k")).toBe("v2");
    expect(calls).toBe(2);
  });

  it("shares one fetch between callers and keeps the last good value on failure", async () => {
    let now = 0;
    let calls = 0;
    let fail = false;
    const get = staleWhileRevalidate(
      async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 5));
        if (fail) throw new Error("Kalshi down");
        return "ok";
      },
      1000,
      () => now,
    );
    expect(await Promise.all([get("k"), get("k"), get("k")])).toEqual(["ok", "ok", "ok"]);
    expect(calls).toBe(1);
    now = 5000;
    fail = true;
    expect(await get("k")).toBe("ok");
    await new Promise((r) => setTimeout(r, 20));
    expect(await get("k")).toBe("ok");
  });

  it("retries a miss after a minute instead of waiting out the whole TTL", async () => {
    let now = 0;
    let answer: string | null = null;
    const get = staleWhileRevalidate(async () => answer, 30 * 60_000, () => now, 60_000);
    expect(await get("k")).toBeNull();
    answer = "Sharks at Islanders";
    now = 30_000;
    expect(await get("k")).toBeNull(); // still inside the retry window
    now = 61_000;
    expect(await get("k")).toBeNull(); // served stale, refreshing behind it
    await new Promise((r) => setTimeout(r, 0));
    expect(await get("k")).toBe("Sharks at Islanders");
  });
});
