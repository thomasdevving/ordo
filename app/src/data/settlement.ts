/** How a pool got its result: the ledger behind each pick, the proposal and challenge window, and the settling transaction. */
import { useFeed } from "./feed";

export interface LegSettlement {
  ticker: string;
  ledger: string;
  source: string | null;
  outcome: "yes" | "no" | "pending" | "unexpected" | "missing";
  events: {
    name: "ResultProposed" | "ResultChallenged" | "ResultFinalized" | "OracleRegistered" | "OracleRemoved";
    sig: string;
    time: number;
    result?: "Y" | "N" | "S";
    finalizesAt?: number;
    byOracle?: boolean;
  }[];
}

export interface Settlement {
  status: string;
  closeTime: number;
  resolvedAt: number | null;
  realizedState: number | null;
  voidReason: number | null;
  challengeSeconds: number;
  tx: { sig: string; time: number } | null;
  legs: LegSettlement[];
}

export function useSettlement(address: string | null, waiting: boolean) {
  return useFeed<Settlement>(address ? `/clusters/${address}/settlement` : null, waiting ? 60_000 : null);
}

/** Plain words for the program's void reasons (combo-amm state.rs, void_reason). */
export const VOID_REASONS: Record<number, string> = {
  0: "No result arrived within 14 days of kickoff.",
  1: "A pick's result was neither Yes nor No, for example a cancelled game.",
  2: "A result ledger changed its format, so the pool refused to read it.",
  3: "The results landed on a combination the pool treats as impossible.",
  4: "The pool never opened for betting.",
};

/** The last proposal of a leg that hasn't been struck, with when it can be finalized. */
export function openProposal(leg: LegSettlement) {
  let last: LegSettlement["events"][number] | null = null;
  for (const e of leg.events) {
    if (e.name === "ResultProposed") last = e;
    if (e.name === "ResultChallenged" || e.name === "ResultFinalized") last = null;
  }
  return last;
}
