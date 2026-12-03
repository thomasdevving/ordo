import { readFileSync, writeFileSync } from "node:fs";
import { address } from "@solana/kit";
import { clusterAddress, fetchConfig, fetchLeg, ix } from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send } from "@predictorial/service-common";
import { buildPriorLive, priorToJson, type ClusterSpec } from "./build";

// prior-builder build  --spec spec.json [--out prior.json]
// prior-builder create --spec spec.json --keypair ~/.config/solana/id.json [--keeper <addr>] [--id 1]
//   registers missing legs (admin only), creates the cluster with the prior and
//   writes the rest of the base vector in update_base chunks.

const cmd = process.argv[2];
const spec: ClusterSpec = JSON.parse(readFileSync(arg("spec") ?? "spec.json", "utf8"));
const prior = await buildPriorLive(spec);
log("prior", "built", { model: prior.model, rates: prior.rates, states: prior.probs.length });

if (cmd === "build") {
  const out = arg("out");
  const json = JSON.stringify(priorToJson(prior), null, 2);
  if (out) writeFileSync(out, json);
  else console.log(json);
} else if (cmd === "create") {
  const conn = connect();
  const signer = await loadSigner(arg("keypair", "~/.config/solana/id.json")!);
  const config = await fetchConfig(conn.rpc);
  if (!config) throw new Error("program config not initialised");
  const kickoff = Math.floor(Date.parse(spec.kickoff) / 1000);
  for (const leg of spec.legs) {
    if (await fetchLeg(conn.rpc, address(leg.ledger))) continue;
    const reg = await ix.registerLeg({ admin: signer, ledger: address(leg.ledger), yesMint: address(leg.yesMint), ticker: leg.ticker, kickoff });
    log("prior", "registered leg", { ticker: leg.ticker, sig: await send(conn, signer, [reg]) });
  }
  const id = BigInt(arg("id") ?? Date.now());
  const cluster = await clusterAddress(signer.address, id);
  const create = await ix.createCluster({
    creator: signer,
    id,
    legLedgers: spec.legs.map((l) => address(l.ledger)),
    valid: prior.valid,
    keeper: address(arg("keeper") ?? signer.address),
    mint: config.usdcMint,
    prior: prior.base.slice(0, 64),
  });
  log("prior", "created cluster", { cluster, sig: await send(conn, signer, [create], 400_000) });
  for (const chunk of ix.updateBaseChunks({ authority: signer, cluster, values: prior.base, from: 64 }))
    await send(conn, signer, [chunk], 400_000);
} else {
  console.error("usage: prior-builder <build|create> --spec spec.json");
  process.exit(1);
}
