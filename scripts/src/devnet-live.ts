/**
 * Walks a throwaway pool through in-play betting on devnet and checks that the
 * program accepts what it should and refuses what it should, with receipts.
 *
 *   setup   a two-leg pool kicks off in --minutes; one bet before it goes live,
 *           then the keeper turns live on and one more bet before kickoff
 *   play    after kickoff: heartbeat, an in-play bet charged the live fee, a
 *           reprice, a bet at the new price, a cash-out, then the refusals:
 *           paused, stale price, no live account, someone else posing as keeper
 *   end     the keeper ends the window; bets are refused, the pool closes and
 *           results are proposed
 *   finish  after the 30-minute challenge window: results final, the pool
 *           resolves with its live account, the winning bet is claimed
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts live <setup|play|end|finish> \
 *     --operator services.json --trader trader.json --state live-receipts.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { address, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import {
  associatedTokenAddress,
  fetchCluster,
  fetchConfig,
  fetchLiveMarket,
  fetchPositions,
  ix,
  liveAddress,
  mirrorLedgerAddress,
  OutcomeSet,
  quoteTrade,
  tradingEnd,
  type Cluster,
  type LiveMarket,
} from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send, settleMirror } from "@predictorial/service-common";
import { createPool, syntheticSource, type Ctx } from "../../services/lister/src/chain";
import type { PoolPlan } from "../../services/lister/src/plan";
import { fitToMids, legMarginals, stepToward } from "../../services/keeper/src/live";
import { buildMessage, loadWalletView, planBuy, planCashOut, simulate } from "../../app/src/chain/onchain";

interface Receipt {
  step: string;
  instruction: string;
  sig: string;
}
interface State {
  run: string;
  cluster?: string;
  tickers?: string[];
  receipts: Receipt[];
  checks: string[];
}

const conn = connect();
const cmd = process.argv[2];
const statePath = arg("state", "live-receipts.json")!;
const operator = await loadSigner(arg("operator")!);
const trader = await loadSigner(arg("trader")!);
const ctx: Ctx = { conn, operator };
const state: State = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { run: String(Math.floor(Date.now() / 1000)), receipts: [], checks: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const now = () => Math.floor(Date.now() / 1000);
const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const FEE = 100;
const STALE = 20;
const WINDOW = Number(arg("window", "25")) * 60;

const config = await fetchConfig(conn.rpc);
if (!config) throw new Error("program config not initialised");

async function record(step: string, instruction: string, signer: KeyPairSigner, ixs: Instruction[], cu?: number) {
  const sig = await send(conn, signer, ixs, cu);
  state.receipts.push({ step, instruction, sig });
  save();
  log("live-e2e", step, { instruction, sig });
  return sig;
}

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(`CHECK FAILED: ${what}`);
  state.checks.push(what);
  save();
  log("live-e2e", "ok", { what });
}

async function load(): Promise<{ addr: Address; c: Cluster; live: LiveMarket | null }> {
  const addr = address(state.cluster!);
  const c = await fetchCluster(conn.rpc, addr);
  if (!c) throw new Error("cluster missing");
  return { addr, c, live: c.live ? await fetchLiveMarket(conn.rpc, addr) : null };
}

const setLive = async (addr: Address, liveUntil: number, suspended: boolean, keeper: KeyPairSigner = operator) =>
  ix.setLive({ keeper, cluster: addr, liveUntil, suspended, liveFeeBps: FEE, maxStale: STALE });

async function buy(usd: number, set: OutcomeSet, step: string, slippageBps = 100) {
  const addr = address(state.cluster!);
  const v = await loadWalletView(conn.rpc, addr, trader.address);
  const p = await planBuy({ signer: trader, clusterAddress: addr, cluster: v.cluster, live: v.live, config: v.config, now: now() }, set, BigInt(usd * 1e6), step, slippageBps);
  await record(step, "trade (buy)", trader, p.instructions);
  return p.quote!;
}

/** A buy that skips the app's own checks, so the program is the one to refuse. */
async function rawBuyLogs(liveAcct = true): Promise<{ ok: boolean; logs: string }> {
  const { addr, c } = await load();
  const trade = await ix.trade({
    trader,
    cluster: addr,
    set: OutcomeSet.fromStates([0]),
    side: "buy",
    byAmount: true,
    quantity: 1_000_000n,
    limit: 2n ** 64n - 1n,
    traderToken: await associatedTokenAddress(trader.address, c.mint),
    treasury: config!.treasury,
    mint: config!.usdcMint,
    live: liveAcct,
  });
  return simulateAs(trader, [ix.setComputeUnitLimit(250_000), trade]);
}

async function simulateAs(signer: KeyPairSigner, ixs: Instruction[]) {
  const { value: lifetime } = await conn.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const sim = await simulate(conn.rpc, buildMessage(signer, lifetime, ixs));
  return { ok: sim.ok, logs: sim.logs.join("\n") + (sim.error ?? "") };
}

function plan(close: number): PoolPlan {
  const tickers = [`LIVETEST-${state.run}-1`, `LIVETEST-${state.run}-2`];
  return {
    key: `livetest-${state.run}`,
    name: "In-play test pool",
    category: "Test",
    kickoff: close,
    legs: tickers.map((t, i) => ({ ticker: t, label: `Leg ${i + 1}` })),
    probs: [0.3, 0.2, 0.2, 0.3],
    valid: OutcomeSet.fromStates([0, 1, 2, 3]),
    model: "points",
  };
}

if (cmd === "setup") {
  const close = now() + Number(arg("minutes", "3")) * 60;
  const p = plan(close);
  const cluster = await createPool(ctx, p, 200_000_000n);
  state.cluster = cluster;
  state.tickers = p.legs.map((l) => l.ticker);
  save();
  log("live-e2e", "pool open", { cluster, kickoff: new Date(close * 1000).toISOString() });

  let { c } = await load();
  check(!c.live && c.statusName === "open", "a new pool starts without live trading");
  await buy(2, OutcomeSet.fromStates([0]), "pre-match bet before the pool went live");

  await record("keeper turns live trading on before kickoff", "set_live", operator, [await setLive(address(cluster), close + WINDOW, false)]);
  const s = await load();
  c = s.c;
  check(c.live && !!s.live, "the cluster is flagged live and has its live account");
  check(s.live!.liveUntil === close + WINDOW && s.live!.liveFeeBps === FEE && s.live!.maxStale === STALE && !s.live!.suspended, "the live account holds the window, fee and staleness limit");
  check(tradingEnd(c, s.live) === close + WINDOW, "trading now ends at the end of the live window, not at kickoff");

  const t = now();
  const quote = (fee: number) => quoteTrade(c, { set: OutcomeSet.fromStates([3]), side: "buy", quantity: 2_000_000n, byAmount: true, now: t, live: { ...s.live!, liveFeeBps: fee } });
  check(quote(FEE).fee.total === quote(0).fee.total, "before kickoff the live fee is not charged");
  await buy(2, OutcomeSet.fromStates([3]), "pre-match bet on a live pool (no live fee yet)", 1);
  log("live-e2e", "set up", { cluster, kickoff: new Date(close * 1000).toISOString(), liveUntil: new Date((close + WINDOW) * 1000).toISOString() });
} else if (cmd === "play") {
  let { addr, c, live } = await load();
  if (now() < c.closeTime + 2) {
    log("live-e2e", "waiting for kickoff", { seconds: c.closeTime + 2 - now() });
    await sleep(c.closeTime + 2 - now());
  }

  // Heartbeat, then an in-play bet with the slippage limit at 0.01%: it lands
  // only if the program charges what the SDK quoted, live fee included.
  await record("keeper heartbeat: price marked fresh", "set_live", operator, [await setLive(addr, live!.liveUntil, false)]);
  ({ c, live } = await load());
  check(now() - live!.freshAt < STALE, "the heartbeat stamped a fresh price");
  const set = OutcomeSet.fromStates([0, 1]);
  const t = now();
  const quote = (fee: number) => quoteTrade(c, { set, side: "buy", quantity: 3_000_000n, byAmount: true, now: t, live: { ...live!, liveFeeBps: fee } });
  check(quote(FEE).fee.total > quote(0).fee.total, "in play the quote carries the live fee");
  await buy(3, set, "in-play bet, live fee included", 1);
  check(true, "the program charged the in-play bet within 0.01% of the SDK's quote, live fee included");

  // Reprice the way the keeper does: fit the table to new leg prices, one clamped step.
  ({ c, live } = await load());
  const before = legMarginals(c.base.slice(0, c.numStates), c.numLegs);
  const mids = before.map((m, i) => (i === 0 ? Math.min(0.9, m + 0.05) : m));
  const { step } = stepToward(c, fitToMids(c.base, c.valid, c.numLegs, mids, c.params.pMinPpm), 1);
  check(!!step, "the keeper's planner produced a reprice step");
  const stampBefore = live!.freshAt;
  await record("keeper reprices from new leg prices", "update_base", operator, ix.updateBaseChunks({ authority: operator, cluster: addr, values: step!, live: await liveAddress(addr) }), 300_000);
  ({ c, live } = await load());
  const after = legMarginals(c.base.slice(0, c.numStates), c.numLegs);
  check(after[0] > before[0] + 0.01, `leg 1 moved from ${before[0].toFixed(3)} to ${after[0].toFixed(3)}`);
  check(live!.freshAt >= stampBefore, "the reprice also stamped the price fresh");
  await buy(2, OutcomeSet.fromStates([0]), "in-play bet at the new price", 1);
  // Held to the end: Leg 1 YES (states 1 and 3) wins once Leg 1 settles YES.
  await buy(3, OutcomeSet.fromStates([1, 3]), "in-play bet on Leg 1 YES, held to settlement", 1);

  // Cash out the first in-play bet.
  const v = await loadWalletView(conn.rpc, addr, trader.address);
  const pos = v.positions.find((p) => p.position.outcomeSet.toHex() === set.toHex());
  check(!!pos, "the in-play position exists");
  const out = await planCashOut({ signer: trader, clusterAddress: addr, cluster: v.cluster, live: v.live, config: v.config, now: now() }, pos!.position, "cash out in play");
  await record("cash out in play", "trade (sell)", trader, out.instructions);

  // Refusals, each checked against the program itself.
  await record("keeper pauses betting (price jump)", "set_live", operator, [await setLive(addr, live!.liveUntil, true)]);
  let r = await rawBuyLogs();
  check(!r.ok && /LiveSuspended/.test(r.logs), "the program refuses bets while paused (LiveSuspended)");
  await record("keeper resumes betting", "set_live", operator, [await setLive(addr, live!.liveUntil, false)]);
  r = await rawBuyLogs();
  check(r.ok, "bets go through again once resumed");
  log("live-e2e", "letting the price go stale", { seconds: STALE + 4 });
  await sleep(STALE + 4);
  r = await rawBuyLogs();
  check(!r.ok && /PriceStale/.test(r.logs), "the program refuses bets on a stale price (PriceStale)");
  r = await rawBuyLogs(false);
  check(!r.ok && /LiveAccountMissing/.test(r.logs), "a bet without the live account is refused (LiveAccountMissing)");
  r = await simulateAs(trader, [await setLive(addr, live!.liveUntil, false, trader)]);
  check(!r.ok && /Unauthorized/.test(r.logs), "only the keeper can post live state (Unauthorized)");
  r = await simulateAs(operator, [ix.closeCluster(addr, await liveAddress(addr))]);
  check(!r.ok && /TooEarly/.test(r.logs), "the pool cannot be closed while the live window runs (TooEarly)");
  await record("keeper heartbeat: price fresh again", "set_live", operator, [await setLive(addr, live!.liveUntil, false)]);
  log("live-e2e", "in play checked", { checks: state.checks.length });
} else if (cmd === "end") {
  const { addr } = await load();
  await record("keeper ends live betting (leg decided)", "set_live", operator, [await setLive(addr, now(), true)]);
  await sleep(2);
  const { c, live } = await load();
  check(now() >= tradingEnd(c, live), "the trading window is over");
  let r = await rawBuyLogs();
  check(!r.ok && /TradingClosed/.test(r.logs), "bets after the window are refused (TradingClosed)");
  r = await simulateAs(operator, [await setLive(addr, live!.liveUntil + 600, false)]);
  check(!r.ok && /TradingClosed/.test(r.logs), "the keeper cannot reopen an ended window");
  // The deployed keeper closes ended pools on its own; give it a minute.
  for (let i = 0; i < 12 && (await fetchCluster(conn.rpc, addr))?.statusName === "open"; i++) await sleep(10);
  const status = (await fetchCluster(conn.rpc, addr))?.statusName;
  if (status === "open") await record("pool closed after the live window", "close_cluster", operator, [ix.closeCluster(addr, await liveAddress(addr))]);
  else state.checks.push("the deployed keeper closed the pool after the live window");
  check((await fetchCluster(conn.rpc, addr))?.statusName === "closed", "the pool is closed");
  for (const [t, res] of state.tickers!.map((t, i) => [t, i === 0 ? "Y" : "N"] as const)) log("live-e2e", "propose", { t, step: await settleMirror(conn, operator, syntheticSource(t), res) });
  save();
} else if (cmd === "finish") {
  const { addr } = await load();
  for (const [t, res] of state.tickers!.map((t, i) => [t, i === 0 ? "Y" : "N"] as const)) {
    const s = await settleMirror(conn, operator, syntheticSource(t), res);
    if (s !== "finalized" && s !== "settled") throw new Error(`${t}: ${s}; wait for the challenge window`);
  }
  // Give the deployed keeper a minute to resolve with the live account.
  for (let i = 0; i < 12 && (await fetchCluster(conn.rpc, addr))?.statusName === "closed"; i++) await sleep(10);
  if ((await fetchCluster(conn.rpc, addr))?.statusName === "closed") {
    const ledgers = await Promise.all(state.tickers!.map((t) => mirrorLedgerAddress(syntheticSource(t))));
    const r = await simulateAs(operator, [await ix.resolveCluster({ cluster: addr, legLedgers: ledgers })]);
    check(!r.ok && /LiveAccountMissing/.test(r.logs), "resolve without the live account is refused");
    await record("pool resolved with its live account", "resolve_cluster", operator, [await ix.resolveCluster({ cluster: addr, legLedgers: ledgers, live: true })], 300_000);
  } else state.checks.push("the deployed keeper resolved the live pool");
  const c = (await fetchCluster(conn.rpc, addr))!;
  check(c.statusName === "settled" && c.realizedState === 1, "settled on Leg 1 YES, Leg 2 NO");
  const v = await loadWalletView(conn.rpc, addr, trader.address);
  const { planClaim } = await import("../../app/src/chain/onchain");
  const winners = v.positions.filter((p) => p.position.outcomeSet.contains(1) && p.position.shares > 0n);
  check(winners.length > 0, `the trader holds ${winners.length} winning in-play position(s)`);
  const token = await associatedTokenAddress(trader.address, c.mint);
  const balance = async () => BigInt((await conn.rpc.getTokenAccountBalance(token, { commitment: "confirmed" }).send()).value.amount);
  for (const p of winners) {
    const before = await balance();
    const pc = await planClaim({ signer: trader, clusterAddress: addr, cluster: v.cluster, live: v.live, config: v.config, now: now() }, p.position, "claim");
    await record("winning in-play bet claimed", "claim", trader, pc.instructions);
    const paid = (await balance()) - before;
    check(paid === p.position.shares, `the claim paid ${Number(paid) / 1e6} USDC, one per winning share`);
  }
  check((await fetchPositions(conn.rpc, trader.address)).every((p) => p.position.cluster !== addr || !p.position.outcomeSet.contains(1) || p.position.shares === 0n), "winning positions paid out");
  const losers = (await fetchPositions(conn.rpc, trader.address)).filter((p) => p.position.cluster === addr && p.position.shares > 0n);
  if (losers.length) {
    const before = await balance();
    const pc = await planClaim({ signer: trader, clusterAddress: addr, cluster: v.cluster, live: v.live, config: v.config, now: now() }, losers[0].position, "losing position");
    await record("losing bet closed, nothing paid", "claim", trader, pc.instructions);
    check((await balance()) === before, "a losing position pays nothing");
  }
  log("live-e2e", "done", { receipts: state.receipts.length, checks: state.checks.length });
} else {
  console.error("usage: live <setup|play|end|finish>");
  process.exit(1);
}
