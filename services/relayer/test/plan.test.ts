import { describe, expect, it } from "vitest";
import { LEDGER } from "@predictorial/sdk";
import { applyWrites, MAX_WRITE, planWrites, settledResult, SETTLEMENT_BYTES } from "../src/plan";

function ledger(seed: number): Uint8Array {
  const d = new Uint8Array(LEDGER.len);
  for (let i = 0; i < d.length; i++) d[i] = (i * 31 + seed) & 0xff;
  return d;
}

describe("mirror sync", () => {
  it("copies a fresh ledger in chunks that fit a transaction, minus the settlement bytes", () => {
    const src = ledger(1);
    const empty = new Uint8Array(LEDGER.len);
    const writes = planWrites(empty, src);
    expect(writes.every((w) => w.bytes.length <= MAX_WRITE)).toBe(true);
    const out = applyWrites(empty, writes);
    for (let i = 0; i < LEDGER.len; i++) expect(out[i]).toBe((SETTLEMENT_BYTES as readonly number[]).includes(i) ? 0 : src[i]);
  });

  it("sends only what changed and never touches the result", () => {
    const old = ledger(1);
    const src = Uint8Array.from(old);
    src[100] ^= 1;
    src[LEDGER.resultOffset] = 0x59;
    src[LEDGER.settledFlagOffset] = 1;
    const writes = planWrites(old, src);
    expect(writes).toHaveLength(1);
    expect(writes[0].offset).toBe(100);
    const out = applyWrites(old, writes);
    expect(out[LEDGER.resultOffset]).toBe(old[LEDGER.resultOffset]);
    expect(out[LEDGER.settledFlagOffset]).toBe(old[LEDGER.settledFlagOffset]);
    expect(planWrites(out, src)).toHaveLength(0);
    expect(settledResult(src)).toBe("Y");
    expect(settledResult(old.fill(0, LEDGER.settledFlagOffset, LEDGER.settledFlagOffset + 1))).toBeNull();
  });
});
