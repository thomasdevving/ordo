/**
 * Hedges a vault on devnet, end to end, with receipts.
 *
 *   setup   a throwaway two-leg pool kicking off in --minutes. A bettor backs
 *           both legs; the keeper covers that outcome with Leg 2 YES tokens
 *           from the outcome exchange. A hedge that wouldn't help is refused.
 *   end     after kickoff: the pool closes, both legs are proposed YES
 *   settle  after the 30-minute challenge window: the legs settle, the hedge
 *           is redeemed into the vault, the pool resolves and the bettor claims
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts hedge <setup|end|settle> \
 *     --operator services.json --trader trader.json --state hedge-receipts.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { address, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import {
  legPrices,
  statePrices,
  associatedTokenAddress,
  fetchCluster,
  fetchExchange,
  fetchPositions,
  fetchRaw,
  decodeHedgeBook,
  exchangeAsk,
  tokensFor,
  hedge,
  hedgeBookAddress,
  ix,
  mirrorLedgerAddress,
  openExchange,
  OutcomeSet,
  quoteExchange,
  fundExchange,
  redeemHedge,
  worstCase,
  type Cluster,
} from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send, settleMirror } from "@predictorial/service-common";
import { createPool, syntheticSource, type Ctx } from "../../services/lister/src/chain";
import type { PoolPlan } from "../../services/lister/src/plan";
import { HEDGE_DEFAULTS, planVaultHedge, reserveTopUp, type VaultHedge } from "../../services/keeper/src/hedge";
import { loadWalletView, planBuy } from "../../app/src/chain/onchain";

interface State {
  run: string;
  pool?: string;
  tickers?: string[];
  hedge?: { leg: number; side: "yes" | "no"; tokens: string; usdcIn: string };
  bet?: string;
  receipts: { step: string; sig: string }[];
  checks: string[];
}

const conn = connect();
const cmd = process.argv[2];
const statePath = arg("state", "hedge-receipts.json")!;
const operator = (await loadSigner(arg("operator")!)) as KeyPairSigner;
const trader = (await loadSigner(arg("trader")!)) as KeyPairSigner;
const ctx: Ctx = { conn, operator };
const state: State = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { run: String(Math.floor(Date.now() / 1000)), receipts: [], checks: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const now = () => Math.floor(Date.now() / 1000);
const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const usd = (v: bigint) => Number(v) / 1e6;

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(`CHECK FAILED: ${what}`);
  state.checks.push(what);
  save();
  log("hedge-e2e", "ok", { what });
}

async function record(step: string, signer: KeyPairSigner, ixs: Instruction[], cu?: number) {
  const sig = await send(conn, signer, ixs, cu);
  state.receipts.push({ step, sig });
  save();
  log("hedge-e2e", step, { sig });
  return sig;
}

/** Re-read until `ok` holds; devnet RPC nodes can trail the confirmed write by a slot or two. */
async function settled<T>(read: () => Promise<T>, ok: (v: T) => boolean, tries = 10): Promise<T> {
  let v = await read();
  for (let i = 0; i < tries && !ok(v); i++) {
    await sleep(1);
    v = await read();
  }
  return v;
}

/** A failed send's message plus its simulation logs, where the program's error name is. */
function errorText(e: unknown): string {
  const ctx = (e as { context?: { logs?: string[] }; cause?: { context?: { logs?: string[] } } }) ?? {};
  const logs = ctx.context?.logs ?? ctx.cause?.context?.logs ?? [];
  return [String(e instanceof Error ? e.message : e), ...logs].join("\n");
}

const BOTH = OutcomeSet.fromStates([3]);
const pool = () => address(state.pool!);
const ledgers = () => Promise.all(state.tickers!.map((t) => mirrorLedgerAddress(syntheticSource(t))));

function plan(key: string, close: number, tickers: string[]): PoolPlan {
  return {
    key,
    name: "Hedge test pool",
    category: "Test",
    kickoff: close,
    legs: tickers.map((t, i) => ({ ticker: t, label: `Leg ${i + 1}` })),
    probs: [0.3, 0.2, 0.2, 0.3],
    valid: OutcomeSet.fromStates([0, 1, 2, 3]),
    model: "points",
  };
}

async function hedgeIxs(c: Cluster, h: VaultHedge, ledger: Address) {
  const ex = await fetchExchange(conn.rpc, ledger);
  const topUp = reserveTopUp(ex?.market ?? null, ex?.reserve ?? 0n, h);
  const out = [await quoteExchange({ relayer: operator, ledger, yesPrice: h.yesPrice, spread: h.spread })];
  if (topUp > 0n) out.push(await fundExchange({ funder: operator, ledger, from: await associatedTokenAddress(operator.address, c.mint), usdcMint: c.mint, amount: topUp }));
  out.push(await hedge({ keeper: operator, cluster: pool(), ledger, leg: h.leg, side: h.side, usdcIn: h.usdcIn, minTokens: h.tokens, mint: c.mint }));
  return out;
}

if (cmd === "setup") {
  const close = now() + Number(arg("minutes", "4")) * 60;
  state.tickers = [`HEDGETEST-${state.run}-1`, `HEDGETEST-${state.run}-2`];
  state.pool = await createPool(ctx, plan(`hedge-${state.run}`, close, state.tickers), 200_000_000n);
  save();
  log("hedge-e2e", "pool open", { pool: state.pool });

  const v = await loadWalletView(conn.rpc, pool(), trader.address);
  const buy = await planBuy({ signer: trader, clusterAddress: pool(), cluster: v.cluster, live: v.live, config: v.config, now: now() }, BOTH, 8_000_000n, "Leg 1 YES, Leg 2 YES");
  await record("bettor backs both legs", trader, buy.instructions);
  const c0 = await settled(() => fetchCluster(conn.rpc, pool()), (c) => !!c && c.liability[3] > 0n);
  check(!!c0 && c0.liability[3] > c0.liability[0] && c0.liability[3] > c0.liability[1] && c0.liability[3] > c0.liability[2], `the vault's exposure sits on "both legs": ${usd(c0!.liability[3])} USDC owed there`);

  const [l1, l2] = await ledgers();
  for (const ledger of [l1, l2]) if (!(await fetchExchange(conn.rpc, ledger))) await record("open the leg's outcome exchange", operator, [await openExchange({ relayer: operator, ledger, usdcMint: c0!.mint, spread: HEDGE_DEFAULTS.spread, maxStale: HEDGE_DEFAULTS.maxStale })]);

  // A hedge on Leg 1 NO covers none of the "both legs" outcome, so the program refuses it.
  const uselessAsk = exchangeAsk({ yesPrice: 500_000, spread: HEDGE_DEFAULTS.spread }, "no");
  const useless: VaultHedge = { leg: 0, side: "no", usdcIn: 1_000_000n, tokens: tokensFor(1_000_000n, uselessAsk), ask: uselessAsk, worstBefore: 0n, worstAfter: 0n, yesPrice: 500_000, spread: HEDGE_DEFAULTS.spread };
  const refused = await send(conn, operator, await hedgeIxs(c0!, useless, l1), 300_000).then(
    () => null,
    (e: unknown) => errorText(e),
  );
  check(!!refused && /HedgeDoesNotHelp/.test(refused), "a hedge that doesn't lower the worst case is refused (HedgeDoesNotHelp)");

  // The keeper's own plan, with Kalshi-like mids, the trigger off and a 3 USDC budget.
  const h = planVaultHedge(c0!, [0.55, 0.45], legPrices(statePrices(c0!.base, c0!.lean, c0!.valid), c0!.numLegs), { ...HEDGE_DEFAULTS, triggerBps: 0, cashShareBps: 10_000, maxSpend: 3_000_000n, minSpend: 100_000n });
  check(!!h && h.leg === 1 && h.side === "yes", `the keeper picks Leg 2 YES (ask ${usd(h!.ask)})`);
  const before = worstCase(c0!);
  await record("keeper hedges Leg 2 YES", operator, await hedgeIxs(c0!, h!, [l1, l2][h!.leg]), 300_000);
  state.hedge = { leg: h!.leg, side: h!.side, tokens: h!.tokens.toString(), usdcIn: h!.usdcIn.toString() };
  save();

  const c1 = (await settled(() => fetchCluster(conn.rpc, pool()), (c) => !!c && c.cash < c0!.cash))!;
  check(c0!.cash - c1.cash === h!.usdcIn, `vault cash paid ${usd(h!.usdcIn)} USDC for ${usd(h!.tokens)} tokens`);
  check(c0!.liability[3] - c1.liability[3] === h!.tokens && c0!.liability[2] - c1.liability[2] === h!.tokens && c1.liability[0] === c0!.liability[0], "the tokens net the liability on every Leg 2 YES outcome, and only there");
  check(worstCase(c1) < before, `the worst case improved from ${usd(before)} to ${usd(worstCase(c1))} USDC`);
  const book = decodeHedgeBook((await fetchRaw(conn.rpc, await hedgeBookAddress(pool())))!);
  check(book.yes[1] === h!.tokens && book.spent === h!.usdcIn, "the hedge book holds the tokens and their cost");
} else if (cmd === "end") {
  const c0 = (await fetchCluster(conn.rpc, pool()))!;
  if (now() < c0.closeTime + 2) await sleep(c0.closeTime + 2 - now());
  for (let i = 0; i < 12 && (await fetchCluster(conn.rpc, pool()))?.statusName === "open"; i++) await sleep(10);
  if ((await fetchCluster(conn.rpc, pool()))?.statusName === "open") await record("close the pool", operator, [ix.closeCluster(pool())]);
  check((await fetchCluster(conn.rpc, pool()))?.statusName === "closed", "the pool is closed");
  for (const t of state.tickers!) log("hedge-e2e", "propose YES", { t, step: await settleMirror(conn, operator, syntheticSource(t), "Y") });
} else if (cmd === "settle") {
  for (const t of state.tickers!) {
    const s = await settleMirror(conn, operator, syntheticSource(t), "Y");
    if (s !== "finalized" && s !== "settled") throw new Error(`${t}: ${s}; wait for the challenge window`);
  }
  const [l1, l2] = await ledgers();
  const h = state.hedge!;
  let c = (await fetchCluster(conn.rpc, pool()))!;
  const book0 = decodeHedgeBook((await fetchRaw(conn.rpc, await hedgeBookAddress(pool())))!);
  if (book0.yes[h.leg] > 0n) {
    // Ours to redeem (before or after the pool resolves, whichever the keeper left us).
    await record(`redeem the hedge into the vault (pool ${c.statusName})`, operator, [await redeemHedge({ payer: operator, cluster: pool(), ledger: [l1, l2][h.leg], leg: h.leg, side: h.side, mint: c.mint })], 200_000);
    const after = (await settled(() => fetchCluster(conn.rpc, pool()), (x) => !!x && x.cash > c.cash))!;
    check(after.cash - c.cash === BigInt(h.tokens), `the hedge paid ${usd(BigInt(h.tokens))} USDC back into the vault`);
    if (c.statusName === "closed") check(after.liability[3] - c.liability[3] === BigInt(h.tokens), "the redeemed tokens no longer net the liability");
    c = after;
  } else {
    check(book0.redeemed === BigInt(h.tokens), `the keeper already redeemed the hedge for ${usd(book0.redeemed)} USDC`);
  }
  const book1 = decodeHedgeBook((await fetchRaw(conn.rpc, await hedgeBookAddress(pool())))!);
  check(book1.yes[h.leg] === 0n && book1.redeemed === BigInt(h.tokens), "the hedge book is cleared and shows what it paid back");
  if (c.statusName === "closed") await record("resolve the pool", operator, [await ix.resolveCluster({ cluster: pool(), legLedgers: [l1, l2] })], 300_000);
  c = (await settled(() => fetchCluster(conn.rpc, pool()), (x) => x?.statusName === "settled"))!;
  check(c.statusName === "settled" && c.realizedState === 3, "the pool settled on both legs YES");
  check(c.reserved >= c.liability[3], `winners are fully reserved: ${usd(c.reserved)} USDC for ${usd(c.liability[3])} owed`);
  const position = (await fetchPositions(conn.rpc, trader.address)).find((p) => p.position.cluster === pool() && p.position.outcomeSet.equals(BOTH))?.position;
  if (position && position.shares > 0n) {
    const ata = await associatedTokenAddress(trader.address, c.mint);
    const bal = async () => BigInt((await conn.rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send()).value.amount);
    const b0 = await bal();
    await record("the bettor claims", trader, [await ix.claim({ owner: trader, cluster: pool(), set: BOTH, ownerToken: ata, mint: c.mint })]);
    const b1 = await settled(bal, (v) => v > b0);
    check(b1 - b0 === position.shares, `the bettor was paid in full: ${usd(position.shares)} USDC`);
  }
  log("hedge-e2e", "done", { receipts: state.receipts.length, checks: state.checks.length });
} else {
  console.error("usage: hedge <setup|end|settle>");
  process.exit(1);
}
