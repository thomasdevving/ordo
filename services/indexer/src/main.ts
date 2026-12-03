import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { eventsFromLogs, PROGRAM_ID } from "@predictorial/sdk";
import { arg, connect, every, log } from "@predictorial/service-common";
import type { Signature } from "@solana/kit";
import { serve } from "./api";
import { Store } from "./store";

// Follows the program's transactions, folds their events into a Store and
// serves it over HTTP (see api.ts for the routes).
//
//   indexer [--port 8787] [--interval 5] [--snapshot indexer.json]

const conn = connect();
const store = new Store();
const port = Number(arg("port", "8787"));
const snapshot = arg("snapshot");

if (snapshot && existsSync(snapshot)) {
  const saved = JSON.parse(readFileSync(snapshot, "utf8")) as { sigs: [string, number, number, string[]][] };
  for (const [sig, slot, time, logs] of saved.sigs) store.applyTransaction(sig, slot, time, eventsFromLogs(logs));
  store.lastSignature = saved.sigs.at(-1)?.[0] ?? null;
  log("indexer", "snapshot loaded", { transactions: saved.sigs.length });
}
const raw: [string, number, number, string[]][] = [];

async function poll() {
  // Walk back from the tip to the last signature we know, then apply oldest first.
  const fresh: { signature: string; slot: number; blockTime: number | null }[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await conn.rpc
      .getSignaturesForAddress(PROGRAM_ID, {
        limit: 1000,
        ...(before ? { before: before as Signature } : {}),
        ...(store.lastSignature ? { until: store.lastSignature as Signature } : {}),
      })
      .send();
    for (const s of page) if (!s.err) fresh.push({ signature: s.signature, slot: Number(s.slot), blockTime: s.blockTime === null ? null : Number(s.blockTime) });
    if (page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  for (const s of fresh.reverse()) {
    const tx = await conn.rpc
      .getTransaction(s.signature as Signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed", encoding: "json" })
      .send();
    const logs = (tx?.meta?.logMessages ?? []) as string[];
    store.applyTransaction(s.signature, s.slot, s.blockTime ?? 0, eventsFromLogs(logs));
    raw.push([s.signature, s.slot, s.blockTime ?? 0, logs.filter((l) => l.startsWith("Program data: "))]);
    store.lastSignature = s.signature;
  }
  if (fresh.length) {
    log("indexer", "indexed", { transactions: fresh.length, trades: store.trades.length });
    if (snapshot) writeFileSync(snapshot, JSON.stringify({ sigs: raw }));
  }
}

serve(port, conn.rpc, store);
log("indexer", "listening", { port });
await every(Number(arg("interval", "5")) * 1000, "indexer", poll);
