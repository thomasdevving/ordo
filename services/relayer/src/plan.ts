import { LEDGER, mirror } from "@predictorial/sdk";

/** Largest write that fits a transaction next to the accounts and signature. */
export const MAX_WRITE = 800;

/**
 * Writes that bring a devnet mirror in line with its mainnet source. The
 * settlement bytes (result, flag, payout) go last, so a half-applied update
 * never shows a settled ledger with stale fields before it.
 */
export function planWrites(current: Uint8Array | null, source: Uint8Array): { offset: number; bytes: Uint8Array }[] {
  if (source.length !== LEDGER.len) throw new Error(`source ledger is ${source.length} bytes, expected ${LEDGER.len}`);
  const tail = LEDGER.resultOffset;
  const head = mirror.diffRanges(current?.subarray(0, tail) ?? null, source.subarray(0, tail), 16, MAX_WRITE);
  const rest = mirror
    .diffRanges(current?.subarray(tail) ?? null, source.subarray(tail), 16, MAX_WRITE)
    .map((r) => ({ offset: r.offset + tail, bytes: r.bytes }));
  return [...head, ...rest];
}

export function applyWrites(current: Uint8Array | null, writes: { offset: number; bytes: Uint8Array }[]): Uint8Array {
  const out = current ? Uint8Array.from(current) : new Uint8Array(LEDGER.len);
  for (const w of writes) out.set(w.bytes, w.offset);
  return out;
}
