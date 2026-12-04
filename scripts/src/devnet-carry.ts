/**
 * Swaps a bet for new picks and rolls a winning bet into another game on
 * devnet, through the app's own transaction code, with receipts.
 *
 *   setup   two throwaway pools: A kicks off in --minutes, B hours later. One
 *           bet on A, then an edit swaps it for "Leg 1 YES" in one transaction
 *   end     after kickoff: A closes, results are proposed (Leg 1 YES, Leg 2 NO)
 *   settle  after the 30-minute challenge window: A settles on Leg 1 YES
 *   roll    the winning bet is claimed and rolled into a bet on B in one transaction
 *   finish  settle, then roll
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts carry <setup|end|settle|roll|finish> \
 *     --operator services.json --trader trader.json --state carry-receipts.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { address, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { associatedTokenAddress, fetchCluster, fetchConfig, fetchPositions, ix, mirrorLedgerAddress, OutcomeSet } from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send, settleMirror } from "@predictorial/service-common";
import { createPool, syntheticSource, type Ctx } from "../../services/lister/src/chain";
import type { PoolPlan } from "../../services/lister/src/plan";
import { DEFAULT_SLIPPAGE_BPS, loadWalletView, planBuy, planEdit, planRoll } from "../../app/src/chain/onchain";

interface State {
  run: string;
  a?: string;
  b?: string;
  tickers?: string[];
  receipts: { step: string; instruction: string; sig: string }[];
  checks: string[];
}

const conn = connect();
const cmd = process.argv[2];
const statePath = arg("state", "carry-receipts.json")!;
const operator = await loadSigner(arg("operator")!);
const trader = await loadSigner(arg("trader")!);
const ctx: Ctx = { conn, operator };
const state: State = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { run: String(Math.floor(Date.now() / 1000)), receipts: [], checks: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const now = () => Math.floor(Date.now() / 1000);
const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const config = await fetchConfig(conn.rpc);
if (!config) throw new Error("program config not initialised");

async function record(step: string, instruction: string, ixs: Instruction[]) {
  const sig = await send(conn, trader, ixs);
  state.receipts.push({ step, instruction, sig });
  save();
  log("carry-e2e", step, { instruction, sig });
}

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(`CHECK FAILED: ${what}`);
  state.checks.push(what);
  save();
  log("carry-e2e", "ok", { what });
}

const usdc = async () => {
  const ata = await associatedTokenAddress(trader.address, config!.usdcMint);
  return BigInt((await conn.rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send()).value.amount);
};
const held = async (cluster: Address, set: OutcomeSet) =>
  (await fetchPositions(conn.rpc, trader.address)).find((p) => p.position.cluster === cluster && p.position.outcomeSet.equals(set))?.position.shares ?? 0n;
const view = async (cluster: Address) => {
  const v = await loadWalletView(conn.rpc, cluster, trader.address);
  return { v, c: { signer: trader, clusterAddress: cluster, cluster: v.cluster, live: v.live, config: v.config, now: now() } };
};

function plan(key: string, close: number, tickers: string[]): PoolPlan {
  return {
    key,
    name: "Carry test pool",
    category: "Test",
    kickoff: close,
    legs: tickers.map((t, i) => ({ ticker: t, label: `Leg ${i + 1}` })),
    probs: [0.3, 0.2, 0.2, 0.3],
    valid: OutcomeSet.fromStates([0, 1, 2, 3]),
    model: "points",
  };
}

const OLD = OutcomeSet.fromStates([0]);
const LEG1_YES = OutcomeSet.fromStates([1, 3]);
const NEXT = OutcomeSet.fromStates([0]);

if (cmd === "setup") {
  const close = now() + Number(arg("minutes", "3")) * 60;
  const tA = [`CARRYTEST-${state.run}-1`, `CARRYTEST-${state.run}-2`];
  const tB = [`CARRYTEST-${state.run}-3`, `CARRYTEST-${state.run}-4`];
  state.a = await createPool(ctx, plan(`carry-${state.run}-a`, close, tA), 200_000_000n);
  state.b = await createPool(ctx, plan(`carry-${state.run}-b`, close + 6 * 3600, tB), 200_000_000n);
  state.tickers = tA;
  save();
  const a = address(state.a);
  log("carry-e2e", "pools open", { a: state.a, b: state.b });

  let { c } = await view(a);
  await record("bet to edit later", "trade (buy)", (await planBuy(c, OLD, 3_000_000n, "Leg 1 NO, Leg 2 NO")).instructions);
  const before = await held(a, OLD);
  check(before > 0n, "the first bet is on the books");

  ({ c } = await view(a));
  const position = (await fetchPositions(conn.rpc, trader.address)).find((p) => p.position.cluster === a && p.position.outcomeSet.equals(OLD))!.position;
  await expectReject(() => planEdit(c, position, OLD, "same", "same"), /already have/, "an edit that changes nothing is refused");
  const wallet0 = await usdc();
  const edit = await planEdit(c, position, LEG1_YES, "Leg 1 NO, Leg 2 NO", "Leg 1 YES", 100);
  check(edit.instructions.length === 3, "the edit is one transaction: compute budget, sell, buy");
  await record("edit: swap the bet for Leg 1 YES", "trade (sell) + trade (buy)", edit.instructions);
  const wallet1 = await usdc();
  check((await held(a, OLD)) === 0n, "the old bet is gone");
  const got = await held(a, LEG1_YES);
  check(got === edit.quote!.shares, `the new bet holds ${Number(got) / 1e6} shares, as quoted`);
  const drift = wallet1 - wallet0;
  check(drift >= 0n && drift < 100_000n, `the swap moved ${Number(drift) / 1e6} USDC through the wallet (the cash-out paid for the new bet)`);
} else if (cmd === "end") {
  const a = address(state.a!);
  const c0 = (await fetchCluster(conn.rpc, a))!;
  if (now() < c0.closeTime + 2) await sleep(c0.closeTime + 2 - now());
  const { c } = await view(a);
  const position = (await fetchPositions(conn.rpc, trader.address)).find((p) => p.position.cluster === a && p.position.outcomeSet.equals(LEG1_YES))!.position;
  await expectReject(() => planEdit(c, position, OLD, "Leg 1 YES", "Leg 1 NO, Leg 2 NO"), /closed/, "edits stop at kickoff");
  for (let i = 0; i < 12 && (await fetchCluster(conn.rpc, a))?.statusName === "open"; i++) await sleep(10);
  if ((await fetchCluster(conn.rpc, a))?.statusName === "open") await sendOp("close pool A", [ix.closeCluster(a)]);
  check((await fetchCluster(conn.rpc, a))?.statusName === "closed", "pool A is closed");
  for (const [t, res] of state.tickers!.map((t, i) => [t, i === 0 ? "Y" : "N"] as const)) log("carry-e2e", "propose", { t, step: await settleMirror(conn, operator, syntheticSource(t), res) });
} else if (cmd === "settle" || cmd === "finish") {
  const a = address(state.a!);
  for (const [t, res] of state.tickers!.map((t, i) => [t, i === 0 ? "Y" : "N"] as const)) {
    const s = await settleMirror(conn, operator, syntheticSource(t), res);
    if (s !== "finalized" && s !== "settled") throw new Error(`${t}: ${s}; wait for the challenge window`);
  }
  for (let i = 0; i < 12 && (await fetchCluster(conn.rpc, a))?.statusName === "closed"; i++) await sleep(10);
  if ((await fetchCluster(conn.rpc, a))?.statusName === "closed") {
    const ledgers = await Promise.all(state.tickers!.map((t) => mirrorLedgerAddress(syntheticSource(t))));
    await sendOp("resolve pool A", [await ix.resolveCluster({ cluster: a, legLedgers: ledgers })]);
  }
  const { c } = await view(a);
  check(c.cluster.statusName === "settled" && c.cluster.realizedState === 1, "pool A settled on Leg 1 YES, Leg 2 NO");
  if (cmd === "finish") await roll();
} else if (cmd === "roll") {
  await roll();
} else {
  console.error("usage: carry <setup|end|settle|roll|finish>");
  process.exit(1);
}

async function roll() {
  const a = address(state.a!);
  const b = address(state.b!);
  const { c } = await view(a);
  const position = (await fetchPositions(conn.rpc, trader.address)).find((p) => p.position.cluster === a && p.position.outcomeSet.equals(LEG1_YES))!.position;
  const target = (await loadWalletView(conn.rpc, b, trader.address)).cluster;
  const before = await usdc();
  const heldB = await held(b, NEXT);
  const roll = await planRoll(c, position, "Leg 1 YES", { address: b, cluster: target, live: null, set: NEXT, label: "pool B, Leg 1 NO, Leg 2 NO" });
  await record("roll: claim the win and bet it on pool B", "claim + trade (buy)", roll.instructions);
  const after = await usdc();
  check((await held(a, LEG1_YES)) === 0n, "the winning bet was claimed");
  // The chain prices the buy a few seconds after the quote, so shares and cost move inside the slippage band.
  const got = (await held(b, NEXT)) - heldB;
  const band = (x: bigint) => (x * BigInt(DEFAULT_SLIPPAGE_BPS)) / 10_000n;
  check(got > 0n && got >= roll.quote!.shares - band(roll.quote!.shares) && got <= roll.quote!.shares + band(roll.quote!.shares), `the rolled bet is on pool B: ${got} shares, quoted ${roll.quote!.shares}`);
  const spent = position.shares - (after - before);
  check(after >= before && spent <= roll.quote!.total + band(roll.quote!.total), `the wallet kept ${Number(after - before) / 1e6} USDC: the payout minus what went into the new bet`);
  check(spent <= position.shares, "the rolled bet never costs more than the payout");
  log("carry-e2e", "done", { receipts: state.receipts.length, checks: state.checks.length });
}

async function expectReject(f: () => Promise<unknown>, re: RegExp, what: string) {
  const err = await f().then(
    () => null,
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
  check(!!err && re.test(err), what);
}

async function sendOp(step: string, ixs: Instruction[]) {
  const sig = await send(conn, operator as KeyPairSigner, ixs, 300_000);
  state.receipts.push({ step, instruction: step, sig });
  save();
}

