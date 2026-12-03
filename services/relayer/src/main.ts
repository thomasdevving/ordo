import { readFileSync } from "node:fs";
import { address, createSolanaRpc } from "@solana/kit";
import { fetchRaw, mirror, mirrorLedgerAddress, parseLedger } from "@predictorial/sdk";
import { arg, connect, every, flag, loadSigner, log, send } from "@predictorial/service-common";
import { planWrites } from "./plan";

// Copies mainnet DFlow ledgers onto the devnet mirror program so the beta
// settles from the same bytes as mainnet would.
//
//   relayer --keypair relayer.json --sources sources.json [--interval 20] [--once]
// MAINNET_RPC_URL is the source chain; RPC_URL / WS_URL point at devnet.

const mainnet = createSolanaRpc(process.env.MAINNET_RPC_URL ?? "https://api.mainnet-beta.solana.com");
const devnet = connect();
const relayer = await loadSigner(arg("keypair", "~/.config/solana/id.json")!);
const sources: string[] = JSON.parse(readFileSync(arg("sources", "sources.json")!, "utf8"));
const interval = Number(arg("interval", "20")) * 1000;

await every(
  interval,
  "relayer",
  async () => {
    for (const s of sources) {
      const source = address(s);
      const data = await fetchRaw(mainnet, source);
      if (!data || !parseLedger(data)) {
        log("relayer", "source unreadable, skipped", { source });
        continue;
      }
      const target = await mirrorLedgerAddress(source);
      let current = await fetchRaw(devnet.rpc, target);
      if (!current) {
        await send(devnet, relayer, [await mirror.createMirror(relayer, source)]);
        current = new Uint8Array(data.length);
        log("relayer", "mirror created", { source, mirror: target });
      }
      const writes = planWrites(current, data);
      for (const w of writes) await send(devnet, relayer, [await mirror.writeMirror(relayer, source, w.offset, w.bytes)]);
      if (writes.length) log("relayer", "synced", { source, writes: writes.length, outcome: parseLedger(data)!.outcome });
    }
  },
  flag("once"),
);
