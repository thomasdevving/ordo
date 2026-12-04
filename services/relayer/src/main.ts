import { readFileSync } from "node:fs";
import { address, createSolanaRpcFromTransport, type Address } from "@solana/kit";
import { fetchRaw, fetchRawMany, LEDGER, mirror, mirrorLedgerAddress, oracleAddress, parseLedger } from "@predictorial/sdk";
import { arg, connect, every, flag, loadSigner, log, politeTransport, send, settleMirror } from "@predictorial/service-common";
import { planWrites, settledResult } from "./plan";

// Copies mainnet DFlow ledgers onto the devnet mirror program so the beta
// trades on the same data as mainnet. It can't write a result directly: it
// proposes the mainnet result, and after the 30-minute challenge window
// anyone (this relayer, usually) finalizes it. Game, futures and crypto
// (SOL, BTC year-end) legs all settle this way, from the DFlow ledger of
// their Kalshi market.
//
//   relayer --keypair relayer.json --sources sources.json [--interval 20] [--once]
// MAINNET_RPC_URL is the source chain; RPC_URL / WS_URL point at devnet.

// Throttled and retried like the devnet connection; all sources are read in one request per tick.
const mainnet = createSolanaRpcFromTransport(politeTransport(process.env.MAINNET_RPC_URL ?? "https://api.mainnet-beta.solana.com"));
const devnet = connect();
const relayer = await loadSigner(arg("keypair", "~/.config/solana/id.json")!);
const sources: string[] = JSON.parse(readFileSync(arg("sources", "sources.json")!, "utf8"));
const interval = Number(arg("interval", "20")) * 1000;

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
        if (result && spec) {
          // A leg with a Pyth oracle can't take a proposal; the upgrade authority removes it first.
          log("relayer", "result waiting: this leg still has a Pyth oracle spec", { source, result });
        } else if (result) {
          const step = await settleMirror(devnet, relayer, source, result);
          if (step !== "settled") log("relayer", `result ${step}`, { source, result });
        }
      }
    }
  }
}
