import { readFileSync } from "node:fs";
import { address, createSolanaRpcFromTransport, type Address } from "@solana/kit";
import { fetchRaw, fetchRawMany, LEDGER, mirror, mirrorLedgerAddress, oracleAddress, parseLedger } from "@predictorial/sdk";
import { arg, connect, every, flag, loadSigner, log, politeTransport, send, settleMirror } from "@predictorial/service-common";
import { planWrites, settledResult } from "./plan";
import { settleFromHermes } from "./pyth";

// Copies mainnet DFlow ledgers onto the devnet mirror program so the beta
// trades on the same data as mainnet. It can't write a result directly:
//  - sports and futures legs: it proposes the mainnet result, and after the
//    30-minute challenge window anyone (this relayer, usually) finalizes it;
//  - crypto legs with an oracle spec: once settle time has passed, it fetches
//    the first Pyth update after it from Hermes, posts it and settles the leg
//    in one transaction; the program checks the price (see pyth.ts).
//
//   relayer --keypair relayer.json --sources sources.json [--interval 20] [--once]
// MAINNET_RPC_URL is the source chain; RPC_URL / WS_URL point at devnet.
// PYTH_API_KEY (Hermes, required for crypto legs) and HERMES_URL (optional).

// Throttled and retried like the devnet connection; all sources are read in one request per tick.
const mainnet = createSolanaRpcFromTransport(politeTransport(process.env.MAINNET_RPC_URL ?? "https://api.mainnet-beta.solana.com"));
const devnet = connect();
const relayer = await loadSigner(arg("keypair", "~/.config/solana/id.json")!);
const sources: string[] = JSON.parse(readFileSync(arg("sources", "sources.json")!, "utf8"));
const hermes = process.env.HERMES_URL ?? "https://hermes.pyth.network";
const pythKey = process.env.PYTH_API_KEY;
const interval = Number(arg("interval", "20")) * 1000;

/** Hermes serves an update a few seconds after it is published. */
const SETTLE_DELAY_S = 15;
/** A failed settlement costs fees; wait this long before trying a leg again. */
const RETRY_MS = 10 * 60_000;
const lastTry = new Map<string, number>();

async function settleOracleLeg(source: Address, spec: Uint8Array) {
  const { feedId, settleTime } = mirror.decodeOracleSpec(spec);
  if (Date.now() / 1000 < Number(settleTime) + SETTLE_DELAY_S) return;
  if (Date.now() - (lastTry.get(source) ?? 0) < RETRY_MS) return;
  lastTry.set(source, Date.now());
  if (!pythKey) {
    log("relayer", "crypto leg is due but PYTH_API_KEY is not set; Hermes needs a key", { source });
    return;
  }
  try {
    const { sigs, price } = await settleFromHermes(devnet, relayer, {
      source,
      feedId: Buffer.from(feedId).toString("hex"),
      settleTime: Number(settleTime),
      hermes,
      apiKey: pythKey,
    });
    log("relayer", "settled from Pyth", { source, price: price.price, expo: price.expo, publishTime: price.publishTime, sig: sigs.at(-1) });
  } catch (e) {
    log("relayer", "Pyth settlement failed; retrying in 10 minutes", { source, error: String(e instanceof Error ? e.message : e).slice(0, 500) });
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
