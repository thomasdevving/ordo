/**
 * Hand crypto legs to Pyth: for each entry in oracles.json, read the strike
 * from Kalshi and register an OracleSpec on the mirror. After that the relayer
 * can no longer propose a result for those legs; settle_from_pyth decides.
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts oracles \
 *     --keypair services.json [--oracles ../deploy/devnet/oracles.json] [--dry-run]
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { address } from "@solana/kit";
import { fetchRaw, KALSHI_API, mirror, mirrorLedgerAddress, oracleAddress, parseKalshiMarket } from "@predictorial/sdk";
import { arg, connect, flag, loadSigner, log, send } from "@predictorial/service-common";

interface Entry {
  source: string;
  ticker: string;
  feedId: string;
  settleTime: string;
}

const entries: Entry[] = JSON.parse(readFileSync(arg("oracles", fileURLToPath(new URL("../../deploy/devnet/oracles.json", import.meta.url)))!, "utf8"));
const dry = flag("dry-run");
const conn = connect();
const relayer = dry ? null : await loadSigner(arg("keypair")!);
const EXPO = -2; // Kalshi strikes are dollars and cents
const cents = (v: number | null) => (v === null ? undefined : BigInt(Math.round(v * 100)));

for (const e of entries) {
  const source = address(e.source);
  const m = parseKalshiMarket(await (await fetch(`${KALSHI_API}/markets/${e.ticker}`)).json());
  if (m.ticker !== e.ticker) throw new Error(`Kalshi has no market ${e.ticker}`);
  const strikeType = m.strikeType as mirror.StrikeType;
  if (!(strikeType in mirror.STRIKE)) throw new Error(`${e.ticker}: strike type "${m.strikeType}" has no Pyth rule`);
  const args: mirror.OracleArgs = {
    feedId: Uint8Array.from(Buffer.from(e.feedId, "hex")),
    strikeType,
    floor: cents(m.floorStrike),
    cap: cents(m.capStrike),
    expo: EXPO,
    settleTime: BigInt(Date.parse(e.settleTime) / 1000),
  };
  const summary = { ticker: e.ticker, strikeType, floor: m.floorStrike, cap: m.capStrike, settleTime: e.settleTime };
  if (dry) {
    log("oracles", "would register", summary);
    continue;
  }
  if (!(await fetchRaw(conn.rpc, await mirrorLedgerAddress(source)))) throw new Error(`${e.ticker}: no mirror yet; let the relayer create it first`);
  if (await fetchRaw(conn.rpc, await oracleAddress(source))) {
    log("oracles", "already registered", summary);
    continue;
  }
  const sig = await send(conn, relayer!, [await mirror.registerOracle(relayer!, source, args)]);
  log("oracles", "registered", { ...summary, sig });
}
