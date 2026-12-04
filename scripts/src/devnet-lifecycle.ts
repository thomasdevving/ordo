/**
 * Walks two throwaway pools through every instruction on devnet and records
 * each signature, for docs/devnet-receipts.md.
 *
 *   setup    pool A (settles) and pool B (voids on a scalar leg) open with liquidity,
 *            the trader buys a combo in each; pool C is created and never funded
 *   propose  after close: close A and B, propose A = Y/N and B = S, and show
 *            a challenge: a wrong proposal on A's second leg is struck by the
 *            upgrade authority and proposed again
 *   finish   after the 30-minute window: finalize, resolve A (settles),
 *            resolve B (voids), void C, claim both positions, withdraw LP
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts lifecycle <setup|propose|finish> \
 *     --operator services.json --trader trader.json --authority deployer.json --state receipts.json
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { address, type Address, type KeyPairSigner } from "@solana/kit";
import { associatedTokenAddress, fetchCluster, fetchConfig, ix, mirror, mirrorLedgerAddress, OutcomeSet } from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send, settleMirror } from "@predictorial/service-common";
import { createPool, syntheticSource, type Ctx } from "../../services/lister/src/chain";
import type { PoolPlan } from "../../services/lister/src/plan";
import { buildMessage, loadWalletView, planBuy, planClaim, simulate } from "../../app/src/chain/onchain";

interface Receipt {
  step: string;
  instruction: string;
  sig: string;
}
interface State {
  run: string;
  pools: Record<"A" | "B" | "C", { cluster: string; tickers: string[] }>;
  receipts: Receipt[];
}

const conn = connect();
const url = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const cmd = process.argv[2];
const statePath = arg("state", "receipts.json")!;
const operator = await loadSigner(arg("operator")!);
const trader = await loadSigner(arg("trader")!);
const ctx: Ctx = { conn, operator };
const state: State = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { run: String(Math.floor(Date.now() / 1000)), pools: {} as State["pools"], receipts: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const now = () => Math.floor(Date.now() / 1000);

async function record(step: string, instruction: string, signer: KeyPairSigner, ixs: Parameters<typeof send>[2], cu?: number) {
  const sig = await send(conn, signer, ixs, cu);
  state.receipts.push({ step, instruction, sig });
  save();
  log("lifecycle", step, { instruction, sig });
  return sig;
}

/** Latest signature for an address (createPool sends its own transactions). */
async function lastSig(a: Address): Promise<string> {
  const [s] = await conn.rpc.getSignaturesForAddress(a, { limit: 1 }).send();
  return s.signature;
}

function plan(name: string, close: number): PoolPlan {
  const tickers = [`RECEIPT-${state.run}-${name}1`, `RECEIPT-${state.run}-${name}2`];
  return {
    key: `receipts-${state.run}-${name}`,
    name: `Receipts pool ${name}`,
    category: "Test",
    kickoff: close,
    legs: tickers.map((t, i) => ({ ticker: t, label: `Leg ${i + 1}` })),
    probs: [0.3, 0.2, 0.2, 0.3],
    valid: OutcomeSet.fromStates([0, 1, 2, 3]),
    model: "points",
  };
}

async function buy(cluster: Address, set: OutcomeSet, usd: number, step: string) {
  const v = await loadWalletView(conn.rpc, cluster, trader.address);
  const p = await planBuy({ signer: trader, clusterAddress: cluster, cluster: v.cluster, live: v.live, config: v.config, now: now() }, set, BigInt(usd * 1e6), step);
  const { value: lifetime } = await conn.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const sim = await simulate(conn.rpc, buildMessage(trader, lifetime, p.instructions));
  if (!sim.ok) throw new Error(`${step} failed in simulation:\n${sim.logs.slice(-8).join("\n")}`);
  await record(step, "trade (buy)", trader, p.instructions);
}

async function claim(cluster: Address, step: string) {
  const v = await loadWalletView(conn.rpc, cluster, trader.address);
  for (const pos of v.positions) {
    const p = await planClaim({ signer: trader, clusterAddress: cluster, cluster: v.cluster, live: v.live, config: v.config, now: now() }, pos.position, step);
    await record(step, "claim", trader, p.instructions);
  }
}

const config = await fetchConfig(conn.rpc);
if (!config) throw new Error("program config not initialised");

if (cmd === "setup") {
  // Trader gets fees and beta USDC; the operator already holds the pool stash.
  const fund = arg("funder");
  if (fund) {
    const cli = (bin: string, a: string[]) => execFileSync(bin, [...a, "-u", url], { encoding: "utf8" });
    try {
      cli("spl-token", ["create-account", config.usdcMint, "--owner", trader.address, "--fee-payer", fund]);
    } catch {
      /* exists */
    }
    cli("spl-token", ["mint", config.usdcMint, "50", await associatedTokenAddress(trader.address, config.usdcMint), "--fee-payer", fund, "--mint-authority", fund]);
  }
  const close = now() + Number(arg("minutes", "4")) * 60;
  for (const name of ["A", "B"] as const) {
    const p = plan(name, close);
    const cluster = await createPool(ctx, p, 200_000_000n);
    state.pools[name] = { cluster, tickers: p.legs.map((l) => l.ticker) };
    state.receipts.push({ step: `pool ${name} created, seeded and opened`, instruction: "create_cluster / deposit_liquidity / open_cluster", sig: await lastSig(cluster) });
    save();
  }
  await buy(address(state.pools.A.cluster), OutcomeSet.fromStates([1]), 5, "buy a combo in pool A");
  await buy(address(state.pools.B.cluster), OutcomeSet.fromStates([3]), 5, "buy a combo in pool B");

  // Pool C: created but never funded, so void_cluster can retire it after close.
  const pc = plan("C", close);
  const { createCluster } = ix;
  const legs = [];
  for (const l of pc.legs) {
    const source = syntheticSource(l.ticker);
    const { openLedgerWrites } = await import("../../services/lister/src/chain");
    const writes = await Promise.all(openLedgerWrites(source).map((w) => mirror.writeMirror(operator, source, w.offset, w.bytes)));
    await record("mirror ledger created for a leg", "create_mirror / write_mirror", operator, [await mirror.createMirror(operator, source), ...writes]);
    const ledger = await mirrorLedgerAddress(source);
    await record("leg registered", "register_leg", operator, [await ix.registerLeg({ admin: operator, ledger, yesMint: source, ticker: l.ticker, kickoff: close })]);
    legs.push(ledger);
  }
  const id = BigInt(state.run) * 10n + 3n;
  const { applyFloor, toBaseVector, clusterAddress } = await import("@predictorial/sdk");
  const base = toBaseVector(applyFloor(pc.probs, pc.valid, 0.001), pc.valid);
  await record("pool C created, never funded", "create_cluster", operator, [await createCluster({ creator: operator, id, legLedgers: legs, valid: pc.valid, keeper: operator.address, mint: config.usdcMint, prior: base })], 400_000);
  state.pools.C = { cluster: await clusterAddress(operator.address, id), tickers: pc.legs.map((l) => l.ticker) };
  save();
  log("lifecycle", "set up", { closesAt: new Date(close * 1000).toISOString(), pools: state.pools });
} else if (cmd === "propose") {
  for (const name of ["A", "B"] as const) {
    const cluster = address(state.pools[name].cluster);
    const c = await fetchCluster(conn.rpc, cluster);
    if (c?.statusName === "open") await record(`pool ${name} closed at kickoff`, "close_cluster", operator, [ix.closeCluster(cluster)]);
  }
  const [a1, a2] = state.pools.A.tickers.map(syntheticSource);
  const [b1, b2] = state.pools.B.tickers.map(syntheticSource);
  await record("result proposed: A leg 1 = YES", "propose_result", operator, [await mirror.proposeResult(operator, a1, "Y")]);
  await record("wrong result proposed: A leg 2 = YES", "propose_result", operator, [await mirror.proposeResult(operator, a2, "Y")]);
  const authority = await loadSigner(arg("authority")!);
  await record("upgrade authority strikes the wrong proposal", "challenge_result", authority, [await mirror.challengeResult(authority, a2)]);
  await record("result proposed again: A leg 2 = NO", "propose_result", operator, [await mirror.proposeResult(operator, a2, "N")]);
  await record("result proposed: B leg 1 = YES", "propose_result", operator, [await mirror.proposeResult(operator, b1, "Y")]);
  await record("result proposed: B leg 2 = scalar (void)", "propose_result", operator, [await mirror.proposeResult(operator, b2, "S")]);
  log("lifecycle", "proposed", { finalizeAfter: new Date((now() + mirror.CHALLENGE_SECONDS + 15) * 1000).toISOString() });
} else if (cmd === "finish") {
  const results: Record<string, "Y" | "N" | "S"> = {};
  [results[state.pools.A.tickers[0]], results[state.pools.A.tickers[1]]] = ["Y", "N"];
  [results[state.pools.B.tickers[0]], results[state.pools.B.tickers[1]]] = ["Y", "S"];
  for (const [ticker, r] of Object.entries(results)) {
    const source = syntheticSource(ticker);
    const before = state.receipts.length;
    const step = await settleMirror(conn, operator, source, r);
    if (step !== "finalized" && step !== "settled") throw new Error(`${ticker}: ${step}; wait for the challenge window`);
    if (step === "finalized" && state.receipts.length === before) {
      state.receipts.push({ step: `result finalized after the window: ${ticker.slice(-2)} = ${r}`, instruction: "finalize_result", sig: await lastSig(await mirrorLedgerAddress(source)) });
      save();
    }
  }
  for (const name of ["A", "B"] as const) {
    const cluster = address(state.pools[name].cluster);
    const ledgers = await Promise.all(state.pools[name].tickers.map((t) => mirrorLedgerAddress(syntheticSource(t))));
    const c = await fetchCluster(conn.rpc, cluster);
    if (c?.statusName === "closed" || c?.statusName === "open")
      await record(name === "A" ? "pool A resolved from the ledgers" : "pool B voided at resolve (scalar leg)", "resolve_cluster", operator, [await ix.resolveCluster({ cluster, legLedgers: ledgers })]);
    await claim(cluster, name === "A" ? "winning combo claimed" : "refund claimed from the voided pool");
    const ownerToken = await associatedTokenAddress(operator.address, config.usdcMint);
    await record(`LP withdrawn from pool ${name}`, "withdraw_lp", operator, [await ix.withdrawLp({ owner: operator, cluster, ownerToken, mint: config.usdcMint })]);
  }
  const cc = address(state.pools.C.cluster);
  if ((await fetchCluster(conn.rpc, cc))?.statusName === "funding") await record("pool C voided: never opened", "void_cluster", operator, [ix.voidCluster(cc)]);
  log("lifecycle", "done", { receipts: state.receipts.length });
} else {
  console.error("usage: lifecycle <setup|propose|finish>");
  process.exit(1);
}
