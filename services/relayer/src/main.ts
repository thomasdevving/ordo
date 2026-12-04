import { existsSync, readFileSync } from "node:fs";
import { address, createSolanaRpcFromTransport, type Address } from "@solana/kit";
import { fetchRaw, fetchRawMany, LEDGER, mirror, mirrorLedgerAddress, oracleAddress, parseLedger } from "@predictorial/sdk";
import { arg, connect, every, flag, loadSigner, log, politeTransport, send, settleMirror } from "@predictorial/service-common";
import { planWrites, settledResult } from "./plan";

// Copies mainnet DFlow ledgers onto the devnet mirror program so the beta
// trades on the same data as mainnet. It can't write a result directly:
//  - sports and futures legs: it proposes the mainnet result, and after the
//    30-minute challenge window anyone (this relayer, usually) finalizes it;
//  - crypto legs with an oracle spec: it hands settle_from_pyth the live Pyth
//    price account once settle time has passed; the program checks the price.
//
//   relayer --keypair relayer.json --sources sources.json [--oracles oracles.json] [--interval 20] [--once]
// MAINNET_RPC_URL is the source chain; RPC_URL / WS_URL point at devnet.

interface OracleEntry {
  source: string;
  priceAccount: string;
}

// Throttled and retried like the devnet connection; all sources are read in one request per tick.
const mainnet = createSolanaRpcFromTransport(politeTransport(process.env.MAINNET_RPC_URL ?? "https://api.mainnet-beta.solana.com"));
const devnet = connect();
const relayer = await loadSigner(arg("keypair", "~/.config/solana/id.json")!);
const sources: string[] = JSON.parse(readFileSync(arg("sources", "sources.json")!, "utf8"));
const oraclesPath = arg("oracles");
const priceAccounts = new Map<string, Address>(
  oraclesPath && existsSync(oraclesPath)
    ? (JSON.parse(readFileSync(oraclesPath, "utf8")) as OracleEntry[]).map((o) => [o.source, address(o.priceAccount)])
    : [],
);
const interval = Number(arg("interval", "20")) * 1000;

async function settleOracleLeg(source: Address, spec: Uint8Array) {
  const { settleTime } = mirror.decodeOracleSpec(spec);
  const now = Date.now() / 1000;
  if (now < Number(settleTime)) return;
  const price = priceAccounts.get(source);
  if (!price) {
    log("relayer", "oracle leg has no price account configured", { source });
    return;
  }
  if (now > Number(settleTime) + mirror.ORACLE_WINDOW_SECONDS) {
    log("relayer", "oracle window missed; post a historic Pyth update for settle time", { source });
    return;
  }
  try {
    const sig = await send(devnet, relayer, [await mirror.settleFromPyth(source, price)]);
    log("relayer", "settled from Pyth", { source, sig });
  } catch (e) {
    // Usually the sponsored feed hasn't published past settle time yet; retry next tick.
    log("relayer", "settle_from_pyth not yet accepted", { source, error: String(e).slice(0, 200) });
  }
}

await every(
  interval,
  "relayer",
  async () => {
    const all = sources.map((s) => address(s));
    const snapshots = await fetchRawMany(mainnet, all);
    for (const [i, source] of all.entries()) {
      // One failing source must not hold up the others.
      await syncSource(source, snapshots[i]).catch((e) => log("relayer", "source failed", { source, error: String(e instanceof Error ? e.message : e).slice(0, 200) }));
    }
  },
  flag("once"),
);

async function syncSource(source: Address, data: Uint8Array | null) {
  {
    {
      const target = await mirrorLedgerAddress(source);
      let current = await fetchRaw(devnet.rpc, target);
      if (current && current[LEDGER.settledFlagOffset] !== 0) return; // settled mirrors are frozen
      const spec = await fetchRaw(devnet.rpc, await oracleAddress(source));

      if (!data || !parseLedger(data)) {
        log("relayer", "source unreadable, skipped", { source });
      } else {
        if (!current) {
          await send(devnet, relayer, [await mirror.createMirror(relayer, source)]);
          current = new Uint8Array(data.length);
          log("relayer", "mirror created", { source, mirror: target });
        }
        const writes = planWrites(current, data);
        for (const w of writes) await send(devnet, relayer, [await mirror.writeMirror(relayer, source, w.offset, w.bytes)]);
        if (writes.length) log("relayer", "synced", { source, writes: writes.length });

        const result = settledResult(data);
        if (result && !spec) {
          const step = await settleMirror(devnet, relayer, source, result);
          if (step !== "settled") log("relayer", `result ${step}`, { source, result });
        }
      }
      if (spec && current) await settleOracleLeg(source, spec);
    }
  }
}
