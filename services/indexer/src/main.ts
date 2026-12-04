import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { eventLinesFromTransaction, eventsFromLogs, PROGRAM_ID } from "@predictorial/sdk";
import { arg, connect, log, sleep } from "@predictorial/service-common";
import type { Signature } from "@solana/kit";
import { serve } from "./api";
import { PriceHistory } from "./history";
import { Social } from "./social";
import { Store } from "./store";

// Follows the program's transactions, folds their events into a Store and
// serves it over HTTP (see api.ts for the routes). A websocket log
// subscription wakes the poller as soon as the program runs; the interval is
// the fallback when the socket drops. Events come from emit_cpi inner
// instructions, so a long log can't truncate them.
//
//   indexer [--port 8787] [--interval 5] [--snapshot indexer.json]
//   DATA_DIR=/data puts the snapshot on a volume so restarts don't replay history.

const conn = connect();
const store = new Store();
const port = Number(arg("port", "8787"));
const snapshot = arg("snapshot") ?? (process.env.DATA_DIR ? `${process.env.DATA_DIR}/indexer.json` : undefined);

type Saved = [sig: string, slot: number, time: number, eventLines: string[]];
const raw: Saved[] = [];
if (snapshot && existsSync(snapshot)) {
  const saved = JSON.parse(readFileSync(snapshot, "utf8")) as { sigs: Saved[] };
  for (const row of saved.sigs) {
    store.applyTransaction(row[0], row[1], row[2], eventsFromLogs(row[3]));
    raw.push(row);
  }
  store.lastSignature = saved.sigs.at(-1)?.[0] ?? null;
  log("indexer", "snapshot loaded", { transactions: saved.sigs.length });
}

function save() {
  if (!snapshot) return;
  mkdirSync(dirname(snapshot), { recursive: true });
  const tmp = `${snapshot}.tmp`;
  writeFileSync(tmp, JSON.stringify({ sigs: raw }));
  renameSync(tmp, snapshot); // atomic: a crash mid-write leaves the old file
}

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
    const lines = tx ? eventLinesFromTransaction(tx as unknown as Parameters<typeof eventLinesFromTransaction>[0], PROGRAM_ID) : [];
    store.applyTransaction(s.signature, s.slot, s.blockTime ?? 0, eventsFromLogs(lines));
    raw.push([s.signature, s.slot, s.blockTime ?? 0, lines]);
    store.lastSignature = s.signature;
  }
  if (fresh.length) {
    log("indexer", "indexed", { transactions: fresh.length, trades: store.trades.length });
    save();
  }
}

// Wake the poller when the program logs anything; reconnect with backoff.
let wake: () => void = () => {};
async function listen() {
  for (let attempt = 0; ; attempt++) {
    try {
      const abort = new AbortController();
      const stream = await conn.subs.logsNotifications({ mentions: [PROGRAM_ID] }, { commitment: "confirmed" }).subscribe({ abortSignal: abort.signal });
      log("indexer", "websocket subscribed");
      attempt = 0;
      for await (const _ of stream) wake();
    } catch (e) {
      log("indexer", "websocket dropped", { error: String(e instanceof Error ? e.message : e) });
    }
    await sleep(Math.min(60_000, 2_000 * 2 ** attempt));
  }
}

// Usernames and groups sit next to the snapshot, so they survive restarts on the same volume.
const socialFile = snapshot ? `${dirname(snapshot)}/social.json` : undefined;
// The API gets its own RPC queue, so visitors can't hold up indexing.
const history = new PriceHistory(snapshot ? `${dirname(snapshot)}/prices.json` : undefined);
serve(port, connect().rpc, store, new Social(socialFile), history);
setInterval(() => {
  try {
    history.save();
  } catch (e) {
    log("indexer", "price history not saved", { error: String(e instanceof Error ? e.message : e) });
  }
}, 60_000).unref();
log("indexer", "listening", { port });
void listen();
const intervalMs = Number(arg("interval", "5")) * 1000;
for (;;) {
  try {
    await poll();
  } catch (e) {
    log("indexer", "tick failed", { error: String(e instanceof Error ? e.message : e) });
  }
  await Promise.race([sleep(intervalMs), new Promise<void>((r) => (wake = r))]);
}
