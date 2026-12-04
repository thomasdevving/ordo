import { LEDGER, mirror } from "@predictorial/sdk";

/** Largest write that fits a transaction next to the accounts and signature. */
export const MAX_WRITE = 800;

/** Bytes only settlement writes: result, settled flag and YES payout. */
export const SETTLEMENT_BYTES = [LEDGER.resultOffset, LEDGER.settledFlagOffset, 564, 565, 566, 567] as const;

/**
 * Writes that bring a devnet mirror in line with its mainnet source, except
 * the settlement bytes: write_mirror refuses those, they go through
 * propose_result and finalize_result (or settle_from_pyth) instead.
 */
export function planWrites(current: Uint8Array | null, source: Uint8Array): { offset: number; bytes: Uint8Array }[] {
  if (source.length !== LEDGER.len) throw new Error(`source ledger is ${source.length} bytes, expected ${LEDGER.len}`);
  const target = Uint8Array.from(source);
  for (const i of SETTLEMENT_BYTES) target[i] = current?.[i] ?? 0;
  return mirror.diffRanges(current, target, 16, MAX_WRITE);
}

/** "Y", "N" or "S" once the mainnet ledger has settled, else null. */
export function settledResult(source: Uint8Array): "Y" | "N" | "S" | null {
  if (source[LEDGER.settledFlagOffset] === 0) return null;
  const r = String.fromCharCode(source[LEDGER.resultOffset]);
  return r === "Y" || r === "N" ? r : "S";
}

export function applyWrites(current: Uint8Array | null, writes: { offset: number; bytes: Uint8Array }[]): Uint8Array {
  const out = current ? Uint8Array.from(current) : new Uint8Array(LEDGER.len);
  for (const w of writes) out.set(w.bytes, w.offset);
  return out;
}
