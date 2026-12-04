/**
 * Devnet run of the relayer's Pyth posting.
 *
 *  1. Replays the latest update Pyth's own pusher posted to devnet: rebuilds
 *     its VAA and Merkle proof from chain history, posts them through our
 *     instructions, and checks the account is a fully verified PriceUpdateV2
 *     for the same price. No API key needed.
 *  2. Registers a throwaway crypto leg and checks settle_from_pyth refuses
 *     that update (published before the leg's settle time), and that the
 *     encoded VAA account is closed again after the failure.
 *  3. With PYTH_API_KEY set: registers a throwaway leg settling in ~40 s,
 *     waits, then settles it exactly as the relayer does and checks the
 *     result against the price.
 *
 *   RPC_URL=https://api.devnet.solana.com [PYTH_API_KEY=…] pnpm --filter @predictorial/scripts pyth \
 *     --keypair services.json [--state pyth-receipts.json]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { address, getBase58Encoder, type Address, type KeyPairSigner, type Signature } from "@solana/kit";
import { fetchRaw, mirror, mirrorLedgerAddress, parseLedger } from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send } from "@predictorial/service-common";
import { openLedgerWrites, syntheticSource } from "../../services/lister/src/chain";
import {
  encodedVaaRent,
  parsePriceMessage,
  planPost,
  RECEIVER_PROGRAM,
  runPlan,
  settleFromHermes,
  WORMHOLE_PROGRAM,
  type MerkleUpdate,
} from "../../services/relayer/src/pyth";

const PUSH_ORACLE = address("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

interface State {
  run: string;
  receipts: { step: string; sig: string }[];
  checks: string[];
}

const conn = connect();
const relayer = (await loadSigner(arg("keypair")!)) as KeyPairSigner;
const statePath = arg("state", "pyth-receipts.json")!;
const state: State = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { run: String(Math.floor(Date.now() / 1000)), receipts: [], checks: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const now = () => Math.floor(Date.now() / 1000);
const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const b58 = (s: string) => Uint8Array.from(getBase58Encoder().encode(s));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(`CHECK FAILED: ${what}`);
  state.checks.push(what);
  save();
  log("pyth-e2e", "ok", { what });
}

function receipt(step: string, sig: string) {
  state.receipts.push({ step, sig });
  save();
  log("pyth-e2e", step, { sig });
}

type ParsedIx = { programId: string; accounts?: string[]; data?: string };
async function instructionsOf(sig: string): Promise<ParsedIx[]> {
  const tx = await conn.rpc.getTransaction(sig as Signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }).send();
  return (tx?.transaction.message.instructions ?? []) as unknown as ParsedIx[];
}

/** The VAA and Merkle update from Pyth's latest devnet push, rebuilt from its transactions. */
async function latestPush(): Promise<{ vaa: Uint8Array; update: MerkleUpdate; feedId: string }> {
  const sigs = await conn.rpc.getSignaturesForAddress(PUSH_ORACLE, { limit: 20 }).send();
  for (const s of sigs) {
    if (s.err) continue;
    const push = (await instructionsOf(s.signature)).find((i) => i.programId === PUSH_ORACLE && i.data);
    if (!push?.data || !push.accounts) continue;
    // update_price_feed: disc, message bytes, proof vec<[u8; 20]>, treasury u8, shard u16, feed [u8; 32]
    const d = b58(push.data);
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    let o = 8;
    const len = v.getUint32(o, true);
    const message = d.slice(o + 4, o + 4 + len);
    o += 4 + len;
    const n = v.getUint32(o, true);
    const proof = Array.from({ length: n }, (_, k) => d.slice(o + 4 + 20 * k, o + 24 + 20 * k));
    const encoded = push.accounts[2];
    // The VAA was written to `encoded` by write_encoded_vaa (disc, index u32, bytes).
    const chunks: { index: number; data: Uint8Array }[] = [];
    for (const t of await conn.rpc.getSignaturesForAddress(address(encoded), { limit: 10 }).send()) {
      for (const i of await instructionsOf(t.signature)) {
        if (i.programId !== WORMHOLE_PROGRAM || !i.data || i.accounts?.[1] !== encoded) continue;
        const w = b58(i.data);
        if (hex(w.subarray(0, 8)) !== "c7d06eb1964c762a") continue;
        const wv = new DataView(w.buffer, w.byteOffset, w.byteLength);
        chunks.push({ index: wv.getUint32(8, true), data: w.slice(16, 16 + wv.getUint32(12, true)) });
      }
    }
    chunks.sort((a, b) => a.index - b.index);
    if (!chunks.length || chunks.some((c, k) => c.index !== (k ? chunks[k - 1].index + chunks[k - 1].data.length : 0))) continue;
    const vaa = Uint8Array.from(Buffer.concat(chunks.map((c) => c.data)));
    return { vaa, update: { message, proof }, feedId: parsePriceMessage(message).feedId };
  }
  throw new Error("no complete Pyth push found in recent devnet history");
}

/** A throwaway mirror with an oracle spec: YES if `feedId` is above `floor` (cents) at `settleTime`. */
async function throwawayLeg(tag: string, feedId: string, floor: bigint, settleTime: number): Promise<Address> {
  const source = syntheticSource(`PYTHTEST-${state.run}-${tag}`);
  if (!(await fetchRaw(conn.rpc, await mirrorLedgerAddress(source)))) {
    const writes = await Promise.all(openLedgerWrites(source).map((w) => mirror.writeMirror(relayer, source, w.offset, w.bytes)));
    receipt(`create mirror ${tag}`, await send(conn, relayer, [await mirror.createMirror(relayer, source), ...writes]));
    const args: mirror.OracleArgs = { feedId: Uint8Array.from(Buffer.from(feedId, "hex")), strikeType: "greater", floor, cap: undefined, expo: -2, settleTime: BigInt(settleTime) };
    receipt(`register oracle ${tag}`, await send(conn, relayer, [await mirror.registerOracle(relayer, source, args)]));
  }
  return source;
}

async function outcomeOf(source: Address) {
  return parseLedger((await fetchRaw(conn.rpc, await mirrorLedgerAddress(source)))!)?.outcome ?? "missing";
}

// 1. Replay Pyth's latest devnet push through our instructions, keeping the account to read it.
const push = await latestPush();
const msg = parsePriceMessage(push.update.message);
log("pyth-e2e", "replaying devnet push", { feed: push.feedId.slice(0, 8), price: msg.price, expo: msg.expo, publishTime: msg.publishTime, vaaBytes: push.vaa.length });
const rent = await encodedVaaRent(conn.rpc, push.vaa.length);
const kept = await planPost(relayer, push.vaa, push.update, rent, async () => [], true);
const sigs = await runPlan(conn, relayer, kept);
sigs.forEach((sig, k) => receipt(`replay: ${kept.steps[k].what}`, sig));
const acc = await conn.rpc.getAccountInfo(kept.priceUpdate, { encoding: "base64", commitment: "confirmed" }).send();
if (!acc.value) throw new Error("price update account not found");
const data = Uint8Array.from(Buffer.from(acc.value.data[0], "base64"));
check(acc.value.owner === RECEIVER_PROGRAM, "the posted account belongs to Pyth's receiver program");
check(data[40] === 1, "Wormhole verified every guardian signature (verification level Full)");
check(hex(data.subarray(41, 73)) === push.feedId, "it holds the pushed feed");
const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
check(v.getBigInt64(73, true) === msg.price && Number(v.getBigInt64(93, true)) === msg.publishTime, "with the same price and publish time");
receipt("replay: close the price account", await send(conn, relayer, [kept.reclaim!]));
check(!(await conn.rpc.getAccountInfo(kept.priceUpdate, { commitment: "confirmed" }).send()).value, "the rent came back");

// 2. A leg that settles after that update must refuse it, and the VAA account must not leak.
const early = await throwawayLeg("early", push.feedId, 1n, now() + 600);
const refused = await planPost(relayer, push.vaa, push.update, rent, async (pu) => [await mirror.settleFromPyth(early, pu)]);
const error = await runPlan(conn, relayer, refused).then(
  () => null,
  (e: unknown) => String(e instanceof Error ? e.message : e),
);
log("pyth-e2e", "settle refused", { error: error?.slice(0, 400) });
check(!!error && error.startsWith("post the price and settle") && /OutsideWindow/.test(error), "settle_from_pyth refuses an update published before settle time (OutsideWindow)");
const vaaAccount = refused.closeVaa.accounts![1].address;
check(!(await conn.rpc.getAccountInfo(vaaAccount, { commitment: "confirmed" }).send()).value, "the encoded VAA account was closed after the failure");
check((await outcomeOf(early)) === "pending", "the leg is still unsettled");

// 3. The real thing, if there's a Hermes key.
const apiKey = process.env.PYTH_API_KEY;
if (!apiKey) {
  log("pyth-e2e", "PYTH_API_KEY not set; skipping the Hermes settlement");
} else {
  const settleTime = now() + 40;
  const floor = (msg.price * 100n) / 10n ** BigInt(-msg.expo); // today's SOL price in cents: a coin flip
  const leg = await throwawayLeg("live", SOL_FEED, floor, settleTime);
  await sleep(Math.max(0, settleTime - now()) + 20);
  const { sigs: settled, price } = await settleFromHermes(conn, relayer, {
    source: leg,
    feedId: SOL_FEED,
    settleTime,
    hermes: process.env.HERMES_URL ?? "https://hermes.pyth.network",
    apiKey,
  });
  settled.forEach((sig, k) => receipt(`hermes: ${["write the VAA", "verify the VAA", "post the price and settle"][k]}`, sig));
  check(price.prevPublishTime < settleTime && price.publishTime >= settleTime, `Hermes gave the first update after settle time (published ${price.publishTime - settleTime}s after)`);
  const expected = price.price * 100n > floor * 10n ** BigInt(-price.expo) ? "yes" : "no";
  check((await outcomeOf(leg)) === expected, `the leg settled ${expected.toUpperCase()}: SOL at ${Number(price.price) * 10 ** price.expo} against $${Number(floor) / 100}`);
}
log("pyth-e2e", "done", { checks: state.checks.length });
