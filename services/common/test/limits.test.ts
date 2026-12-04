import { describe, expect, it } from "vitest";
import { clientIp, RateLimiter, readBody } from "../src/index";

const req = (headers: Record<string, string>, remote = "10.0.0.9") => ({ headers, socket: { remoteAddress: remote } });

describe("clientIp", () => {
  it("prefers the edge's X-Real-IP", () => {
    expect(clientIp(req({ "x-real-ip": "1.2.3.4", "x-forwarded-for": "6.6.6.6" }))).toBe("1.2.3.4");
  });
  it("ignores spoofed X-Forwarded-For entries and keeps the proxy's hop", () => {
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 7.7.7.7, 1.2.3.4" }))).toBe("1.2.3.4");
  });
  it("falls back to the socket", () => {
    expect(clientIp(req({}))).toBe("10.0.0.9");
  });
});

describe("RateLimiter", () => {
  it("limits per key inside the window", () => {
    const r = new RateLimiter(2, 1_000);
    expect([r.hit("a", 0), r.hit("a", 10), r.hit("a", 20)]).toEqual([false, false, true]);
    expect(r.hit("b", 20)).toBe(false);
    expect(r.hit("a", 1_500)).toBe(false);
  });
  it("never holds more than maxKeys", () => {
    const r = new RateLimiter(5, 1_000, 3);
    for (let i = 0; i < 100; i++) r.hit(`ip${i}`, i);
    expect(r.size).toBe(3);
  });
});

describe("readBody", () => {
  it("refuses oversized bodies", async () => {
    async function* chunks() {
      for (let i = 0; i < 10; i++) yield "x".repeat(1_000);
    }
    await expect(readBody(chunks(), 4096)).rejects.toThrow("body too large");
  });
});
