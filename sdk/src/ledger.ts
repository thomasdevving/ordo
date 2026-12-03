import type { Address } from "@solana/kit";
import { Reader } from "./bytes";

/** DFlow market ledger layout, reverse-engineered from mainnet. */
export const LEDGER = {
  len: 568,
  tag: 16n,
  settlementVaultOffset: 200,
  yesMintOffset: 488,
  resultOffset: 561,
  settledFlagOffset: 563,
  payoutOffset: 564,
} as const;

export type LegOutcome = "yes" | "no" | "pending" | "unexpected";

export interface LedgerView {
  yesMint: Address;
  settlementVault: Address;
  result: number;
  resultChar: string;
  settled: number;
  /** YES payout in 1/10,000 of $1. */
  yesPayout: number;
  outcome: LegOutcome;
}

export function parseLedger(data: Uint8Array): LedgerView | null {
  if (data.length !== LEDGER.len) return null;
  const r = new Reader(data);
  if (r.at(0).u64() !== LEDGER.tag) return null;
  const yesMint = r.at(LEDGER.yesMintOffset).address();
  const settlementVault = r.at(LEDGER.settlementVaultOffset).address();
  const result = data[LEDGER.resultOffset];
  const settled = data[LEDGER.settledFlagOffset];
  const yesPayout = r.at(LEDGER.payoutOffset).u32();
  return {
    yesMint,
    settlementVault,
    result,
    resultChar: result === 0 ? "" : String.fromCharCode(result),
    settled,
    yesPayout,
    outcome: classify(settled, result),
  };
}

/** Same decision table as the program's resolve_cluster. */
export function classify(settled: number, result: number): LegOutcome {
  if (settled === 0) return "pending";
  if (settled === 1 && result === 0x59) return "yes";
  if (settled === 1 && result === 0x4e) return "no";
  return "unexpected";
}

/** Realized state from leg outcomes, or null if any leg is not a clean Y/N. */
export function realizedState(outcomes: LegOutcome[]): number | null {
  let w = 0;
  for (let i = 0; i < outcomes.length; i++) {
    if (outcomes[i] === "yes") w |= 1 << i;
    else if (outcomes[i] !== "no") return null;
  }
  return w;
}
