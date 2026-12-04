// How a pool got its result, step by step, with a transaction for each step:
// the result ledger each pick reads, who proposed its result and when the
// challenge window closed, and the transaction that settled the pool. Built
// from chain data only, so anyone can check it against Solana Explorer.
import type { Address, Signature } from "@solana/kit";
import { fetchLedger, fetchLegByAddress, mirror, type Cluster, type Rpc } from "@predictorial/sdk";
import type { ClusterStats } from "./store";

export interface LegSettlement {
  ticker: string;
  /** The devnet result ledger this pick reads. */
  ledger: string;
  /** The mainnet DFlow ledger it mirrors, when a mirror event names it. */
  source: string | null;
  outcome: "yes" | "no" | "pending" | "unexpected" | "missing";
  events: {
    name: mirror.MirrorEvent["name"];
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
  /** The combo-amm transaction that settled or voided the pool. */
  tx: { sig: string; time: number } | null;
  legs: LegSettlement[];
}

/** Transactions looked at per ledger; the result steps are the newest ones. */
const SIGS_PER_LEDGER = 25;

async function legEvents(rpc: Rpc, ledger: Address): Promise<{ source: string | null; events: LegSettlement["events"] }> {
  const sigs = await rpc.getSignaturesForAddress(ledger, { limit: SIGS_PER_LEDGER }).send();
  let source: string | null = null;
  const events: LegSettlement["events"] = [];
  for (const s of [...sigs].reverse()) {
    if (s.err) continue;
    const tx = await rpc
      .getTransaction(s.signature as Signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed", encoding: "json" })
      .send();
    const logs = tx?.meta?.logMessages ?? [];
    for (const e of mirror.mirrorEventsFromLogs(logs)) {
      source ??= e.source;
      if (e.name === "MirrorCreated") continue;
      events.push({
        name: e.name,
        sig: s.signature,
        time: Number(s.blockTime ?? 0),
        ...("result" in e ? { result: e.result } : {}),
        ...("finalizesAt" in e ? { finalizesAt: e.finalizesAt } : {}),
        ...("byOracle" in e ? { byOracle: e.byOracle } : {}),
      });
    }
  }
  return { source, events };
}

export async function settlementOf(rpc: Rpc, c: Cluster, stats: ClusterStats | null): Promise<Settlement> {
  const legs: LegSettlement[] = [];
  for (const legAddress of c.legs.slice(0, c.numLegs)) {
    const leg = await fetchLegByAddress(rpc, legAddress as Address);
    if (!leg) {
      legs.push({ ticker: "", ledger: legAddress, source: null, outcome: "missing", events: [] });
      continue;
    }
    const [view, history] = await Promise.all([fetchLedger(rpc, leg.ledger).catch(() => null), legEvents(rpc, leg.ledger).catch(() => ({ source: null, events: [] }))]);
    legs.push({ ticker: leg.ticker, ledger: leg.ledger, source: history.source, outcome: view?.outcome ?? "missing", events: history.events });
  }
  const done = c.statusName === "settled" || c.statusName === "voided";
  return {
    status: c.statusName,
    closeTime: c.closeTime,
    resolvedAt: done && c.resolvedAt > 0 ? c.resolvedAt : null,
    realizedState: c.statusName === "settled" ? c.realizedState : null,
    voidReason: c.statusName === "voided" ? c.voidReason : null,
    challengeSeconds: mirror.CHALLENGE_SECONDS,
    tx: stats?.resolvedSig ? { sig: stats.resolvedSig, time: stats.resolvedTime ?? 0 } : null,
    legs,
  };
}
