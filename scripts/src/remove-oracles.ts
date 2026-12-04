/**
 * Hand legs with a Pyth oracle spec back to result proposals, so the relayer
 * settles them from their DFlow ledger like every other leg. Needs the
 * program's upgrade authority (the deployer key).
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts remove-oracles \
 *     --keypair deployer.json [--sources ../deploy/devnet/sources.json]
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { address } from "@solana/kit";
import { fetchRaw, mirror, oracleAddress } from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send } from "@predictorial/service-common";

const sources: string[] = JSON.parse(readFileSync(arg("sources", fileURLToPath(new URL("../../deploy/devnet/sources.json", import.meta.url)))!, "utf8"));
const conn = connect();
const authority = await loadSigner(arg("keypair")!);

for (const s of sources) {
  const source = address(s);
  const spec = await fetchRaw(conn.rpc, await oracleAddress(source));
  if (!spec) continue;
  const { feedId, settleTime } = mirror.decodeOracleSpec(spec);
  const sig = await send(conn, authority, [await mirror.removeOracle(authority, source)]);
  log("oracles", "removed", { source, feed: Buffer.from(feedId).toString("hex").slice(0, 8), settleTime: new Date(Number(settleTime) * 1000).toISOString(), sig });
}
