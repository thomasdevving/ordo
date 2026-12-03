import { readFileSync } from "node:fs";
import { address, type Address } from "@solana/kit";
import {
  fetchAllClusters,
  fetchLedger,
  fetchLegByAddress,
  ix,
  statePrices,
  type Cluster,
  type LegOutcome,
} from "@predictorial/sdk";
import { buildPriorLive, type ClusterSpec } from "@predictorial/prior-builder";
import { arg, connect, every, flag, loadSigner, log, send } from "@predictorial/service-common";
import { decide, nextBase } from "./decide";

// Cranks every cluster on the program: close at kickoff, resolve from the DFlow
// ledgers (or void), and, for clusters this keeper manages, walk the base
// prior toward fresh Kalshi prices within the per-update bound.
//
//   keeper --keypair keeper.json [--specs specs.json] [--interval 30] [--once]
// specs.json maps cluster address -> path of the spec used by the prior builder.

const conn = connect();
const keeper = await loadSigner(arg("keypair", "~/.config/solana/id.json")!);
const interval = Number(arg("interval", "30")) * 1000;
const specs: Record<string, string> = arg("specs") ? JSON.parse(readFileSync(arg("specs")!, "utf8")) : {};
const baseEvery = Number(arg("base-interval", "300")) * 1000;
const lastBase = new Map<string, number>();
const legLedgers = new Map<string, Address>();

async function ledgersOf(c: Cluster): Promise<{ ledgers: Address[]; outcomes: LegOutcome[] }> {
  const ledgers: Address[] = [];
  const outcomes: LegOutcome[] = [];
  for (const leg of c.legs.slice(0, c.numLegs)) {
    let ledger = legLedgers.get(leg);
    if (!ledger) {
      const l = await fetchLegByAddress(conn.rpc, leg);
      if (!l) throw new Error(`leg ${leg} missing`);
      ledger = l.ledger;
      legLedgers.set(leg, ledger);
    }
    ledgers.push(ledger);
    // A ledger that cannot be parsed is passed through; the program voids on it.
    outcomes.push((await fetchLedger(conn.rpc, ledger))?.outcome ?? "unexpected");
  }
  return { ledgers, outcomes };
}

async function crank(addr: Address, c: Cluster, now: number) {
  const needLedgers = c.status === 2 || (c.status === 1 && now >= c.closeTime);
  const legs = needLedgers ? await ledgersOf(c) : null;
  const action = decide(c, now, legs?.outcomes ?? null);
  if (action.kind === "wait") return action.why === "trading" ? maybeUpdateBase(addr, c) : undefined;
  if (action.kind === "close") {
    log("keeper", "close", { cluster: addr, sig: await send(conn, keeper, [ix.closeCluster(addr)]) });
  } else if (action.kind === "void") {
    log("keeper", "void", { cluster: addr, reason: action.reason, sig: await send(conn, keeper, [ix.voidCluster(addr)]) });
  } else {
    const resolve = await ix.resolveCluster({ cluster: addr, legLedgers: legs!.ledgers });
    log("keeper", "resolve", { cluster: addr, reason: action.reason, sig: await send(conn, keeper, [resolve], 300_000) });
  }
}

async function maybeUpdateBase(addr: Address, c: Cluster) {
  const specPath = specs[addr];
  if (!specPath || c.keeper !== keeper.address) return;
  if (Date.now() - (lastBase.get(addr) ?? 0) < baseEvery) return;
  lastBase.set(addr, Date.now());
  const spec: ClusterSpec = JSON.parse(readFileSync(specPath, "utf8"));
  const prior = await buildPriorLive(spec);
  const step = nextBase(c, prior.base);
  if (!step) return;
  const before = statePrices(c.base, c.lean, c.valid);
  for (const chunk of ix.updateBaseChunks({ authority: keeper, cluster: addr, values: step }))
    await send(conn, keeper, [chunk], 300_000);
  log("keeper", "base updated", { cluster: addr, top: before.indexOf(Math.max(...before)) });
}

await every(
  interval,
  "keeper",
  async () => {
    const now = Math.floor(Date.now() / 1000);
    const clusters = await fetchAllClusters(conn.rpc);
    for (const { address: a, cluster } of clusters) {
      try {
        await crank(address(a), cluster, now);
      } catch (e) {
        log("keeper", "crank failed", { cluster: a, error: String(e instanceof Error ? e.message : e) });
      }
    }
  },
  flag("once"),
);
