import { describe, expect, it } from "vitest";
import { LEDGER } from "@predictorial/sdk";
import { applyWrites, MAX_WRITE, planWrites } from "../src/plan";

function ledger(seed: number): Uint8Array {
  const d = new Uint8Array(LEDGER.len);
  for (let i = 0; i < d.length; i++) d[i] = (i * 31 + seed) & 0xff;
  return d;
}

describe("mirror sync", () => {
  it("copies a fresh ledger in chunks that fit a transaction", () => {
    const src = ledger(1);
    const writes = planWrites(null, src);
    expect(writes.every((w) => w.bytes.length <= MAX_WRITE)).toBe(true);
    expect(applyWrites(null, writes)).toEqual(src);
  });

  it("sends only what changed, settlement bytes last", () => {
    const old = ledger(1);
    const src = Uint8Array.from(old);
    src[100] ^= 1;
    src[LEDGER.resultOffset] = 0x59;
    src[LEDGER.settledFlagOffset] = 1;
    const writes = planWrites(old, src);
    expect(writes).toHaveLength(2);
    expect(writes[0].offset).toBe(100);
    expect(writes[1].offset).toBeGreaterThanOrEqual(LEDGER.resultOffset);
    expect(applyWrites(old, writes)).toEqual(src);
    expect(planWrites(src, src)).toHaveLength(0);
  });
});
