import { readFileSync } from "node:fs";
import { address, type Address } from "@solana/kit";
import {
  associatedTokenAddress,
  decodeCluster,
  fetchAllHedgeBooks,
  fetchExchange,
  fetchMirrorRelayer,
  hedge as hedgeIx,
  openExchange,
  quoteExchange,
  fundExchange,
  redeemHedge,
  type HedgeBook,
  decodeLiveMarket,
  fetchAllClusters,
  fetchAllLiveMarkets,
  fetchLedger,
  fetchLegByAddress,
  fetchRawMany,
  ix,
  KALSHI_API,
  liveAddress,
  parseKalshiMarket,
  statePrices,
  legPrices,
  ClusterStatus,
  type Cluster,
  type KalshiMarket,
  type LegOutcome,
  type LiveMarket,
} from "@predictorial/sdk";
import { buildPriorLive, type ClusterSpec } from "@predictorial/prior-builder";
import { arg, connect, every, flag, loadSigner, log, send } from "@predictorial/service-common";
import { decide, nextBase } from "./decide";
import { exposed, HEDGE_DEFAULTS, planVaultHedge, redeemable, reserveTopUp } from "./hedge";
import { LIVE_DEFAULTS, liveSeconds, planLive, planPreGame, type LegQuote, type LiveMemo } from "./live";

// Cranks every cluster on the program: close at kickoff, resolve from the DFlow
// ledgers (or void), and, for clusters this keeper manages, walk the base
// prior toward fresh Kalshi prices within the per-update bound.
//
//   keeper --keypair keeper.json [--specs specs.json] [--interval 30] [--once]
// specs.json maps cluster address -> path of the spec used by the prior builder.
//
// Before kickoff it keeps every pool it runs on Kalshi's current prices, one
// bounded step per crank (pools with a spec file follow their spec instead).
// --no-reprice turns that off.
//
// With --live, game clusters it keeps also trade in play: shortly before
// kickoff the keeper turns live trading on, then every --live-interval seconds
// re-fits the table to Kalshi's live prices, pauses betting on price jumps,
// and ends it when a leg is decided or the game runs out.
//
// With --hedge, when an open cluster's exposure piles up on one outcome the
// keeper covers it with single-leg tokens from the ledger program's outcome
// exchange (devnet stand-in for DFlow), and redeems them once legs settle.

const conn = connect();
const keeper = await loadSigner(arg("keypair", "~/.config/solana/id.json")!);
const interval = Number(arg("interval", "30")) * 1000;
const specs: Record<string, string> = arg("specs") ? JSON.parse(readFileSync(arg("specs")!, "utf8")) : {};
const baseEvery = Number(arg("base-interval", "300")) * 1000;
const lastBase = new Map<string, number>();
const legLedgers = new Map<string, Address>();
const legTickers = new Map<string, string>();
const liveOn = flag("live");
const liveInterval = Number(arg("live-interval", "3")) * 1000;
/** Clusters the live loop watches, refreshed by the crank. */
const liveWatch = new Set<Address>();
const liveMemo = new Map<string, LiveMemo>();
const hedgeOn = flag("hedge");
const repriceOn = !flag("no-reprice");
const lastHedge = new Map<string, number>();
/** Hedging needs this keeper to be the exchange's relayer too; checked once. */
let quoter: boolean | null = null;

async function ledgersOf(c: Cluster): Promise<{ ledgers: Address[]; outcomes: LegOutcome[] }> {
  const ledgers: Address[] = [];
  const outcomes: LegOutcome[] = [];
  for (const leg of c.legs.slice(0, c.numLegs)) {
    let ledger = legLedgers.get(leg);
    if (!ledger) {
      const l = await fetchLegByAddress(conn.rpc, leg);
      if (!l) throw new Error(`leg ${leg} missing`);
      ledger = l.ledger;
      legLedgers.set(leg, ledger);
    }
    ledgers.push(ledger);
    // A ledger that cannot be parsed is passed through; the program voids on it.
    outcomes.push((await fetchLedger(conn.rpc, ledger))?.outcome ?? "unexpected");
  }
  return { ledgers, outcomes };
}

async function crank(addr: Address, c: Cluster, now: number, live: LiveMarket | null) {
  const needLedgers = c.status === 2 || (c.status === 1 && now >= c.closeTime);
  const legs = needLedgers ? await ledgersOf(c) : null;
  const action = decide(c, now, legs?.outcomes ?? null, live);
  // Live clusters are priced by the live loop.
  if (action.kind === "wait") return action.why === "trading" && !c.live ? maybeUpdateBase(addr, c) : undefined;
  if (action.kind === "close") {
    const liveAcc = c.live ? await liveAddress(addr) : undefined;
    log("keeper", "close", { cluster: addr, sig: await send(conn, keeper, [ix.closeCluster(addr, liveAcc)]) });
  } else if (action.kind === "void") {
    log("keeper", "void", { cluster: addr, reason: action.reason, sig: await send(conn, keeper, [ix.voidCluster(addr)]) });
  } else {
    const resolve = await ix.resolveCluster({ cluster: addr, legLedgers: legs!.ledgers, live: c.live });
    log("keeper", "resolve", { cluster: addr, reason: action.reason, sig: await send(conn, keeper, [resolve], 300_000) });
  }
}

async function maybeUpdateBase(addr: Address, c: Cluster) {
  const specPath = specs[addr];
  if (!specPath || c.keeper !== keeper.address) return;
  if (Date.now() - (lastBase.get(addr) ?? 0) < baseEvery) return;
  lastBase.set(addr, Date.now());
  const spec: ClusterSpec = JSON.parse(readFileSync(specPath, "utf8"));
  const prior = await buildPriorLive(spec);
  const step = nextBase(c, prior.base);
  if (!step) return;
  const before = statePrices(c.base, c.lean, c.valid);
  for (const chunk of ix.updateBaseChunks({ authority: keeper, cluster: addr, values: step }))
    await send(conn, keeper, [chunk], 300_000);
  log("keeper", "base updated", { cluster: addr, top: before.indexOf(Math.max(...before)) });
}

/**
 * Before kickoff, one bounded step of each pool toward Kalshi's prices, with
 * one Kalshi request for all of them. Pools whose legs Kalshi doesn't quote
 * (crypto, season futures) are left alone.
 */
async function repricePreGame(rows: { addr: Address; c: Cluster }[], now: number) {
  const due = rows.filter(({ addr, c }) => c.status === ClusterStatus.Open && !c.live && now < c.closeTime && c.keeper === keeper.address && !specs[addr]);
  if (!due.length) return;
  const tickers = new Map<Address, string[]>();
  for (const { addr, c } of due) tickers.set(addr, await tickersOf(c));
  const quotes = await kalshiQuotes([...new Set([...tickers.values()].flat())]);
  for (const { addr, c } of due) {
    const mids = tickers.get(addr)!.map((t) => {
      const q = quotes.get(t);
      return q && q.status === "active" ? q.mid : null;
    });
    const step = planPreGame(c, mids, now);
    if (!step) continue;
    try {
      for (const chunk of ix.updateBaseChunks({ authority: keeper, cluster: addr, values: step })) await send(conn, keeper, [chunk], 300_000);
      log("keeper", "repriced to Kalshi", { cluster: addr, mids });
    } catch (e) {
      log("keeper", "reprice failed", { cluster: addr, error: String(e instanceof Error ? e.message : e).slice(0, 300) });
    }
  }
}

// ---------------------------------------------------------------------------
// In-play loop
// ---------------------------------------------------------------------------

async function tickersOf(c: Cluster): Promise<string[]> {
  const out: string[] = [];
  for (const leg of c.legs.slice(0, c.numLegs)) {
    let t = legTickers.get(leg);
    if (!t) {
      const l = await fetchLegByAddress(conn.rpc, leg);
      if (!l) throw new Error(`leg ${leg} missing`);
      t = l.ticker;
      legTickers.set(leg, t);
    }
    out.push(t);
  }
  return out;
}

/** Current Kalshi quotes for many markets in one request. */
async function kalshiQuotes(tickers: string[]): Promise<Map<string, KalshiMarket>> {
  const out = new Map<string, KalshiMarket>();
  for (let i = 0; i < tickers.length; i += 100) {
    const batch = tickers.slice(i, i + 100);
    const res = await fetch(`${process.env.KALSHI_API ?? KALSHI_API}/markets?tickers=${batch.map(encodeURIComponent).join(",")}&limit=${batch.length}`, {
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) throw new Error(`kalshi markets: HTTP ${res.status}`);
    const json = (await res.json()) as { markets?: unknown[] };
    for (const m of json.markets ?? []) {
      const q = parseKalshiMarket(m);
      out.set(q.ticker, q);
    }
  }
  return out;
}

/** Game clusters this keeper may take live: open, ours, a known league, near or past kickoff. */
async function watchForLive(addr: Address, c: Cluster, now: number) {
  if (c.status !== 1 || c.keeper !== keeper.address) return liveWatch.delete(addr);
  if (!c.live && now < c.closeTime - LIVE_DEFAULTS.enableFrom - 120) return liveWatch.delete(addr);
  if (liveSeconds(await tickersOf(c)) === null) return liveWatch.delete(addr);
  liveWatch.add(addr);
}

async function liveTick() {
  if (!liveWatch.size) return;
  const addrs = [...liveWatch];
  const lives = await Promise.all(addrs.map((a) => liveAddress(a)));
  const raw = await fetchRawMany(conn.rpc, [...addrs, ...lives]);
  const now = Math.floor(Date.now() / 1000);
  const rows = addrs.map((a, i) => ({
    addr: a,
    cluster: raw[i] ? decodeCluster(raw[i]!) : null,
    live: raw[addrs.length + i] ? decodeLiveMarket(raw[addrs.length + i]!) : null,
  }));
  const tickers = new Map<Address, string[]>();
  for (const r of rows) if (r.cluster) tickers.set(r.addr, await tickersOf(r.cluster));
  const quotes = await kalshiQuotes([...new Set([...tickers.values()].flat())]);

  await Promise.all(
    rows.map(async ({ addr, cluster: c, live }) => {
      if (!c) return liveWatch.delete(addr);
      const t = tickers.get(addr)!;
      const legs: LegQuote[] = t.map((tk) => {
        const m = quotes.get(tk);
        return { mid: m?.mid ?? null, status: m?.status ?? "missing" };
      });
      const { plan, memo } = planLive(c, live, legs, now, liveMemo.get(addr) ?? {}, liveSeconds(t) ?? 3 * 3600);
      liveMemo.set(addr, memo);
      if (plan.kind === "idle") {
        if (plan.why === "window over" || plan.why === "not open") liveWatch.delete(addr);
        return;
      }
      const base = { feeBps: LIVE_DEFAULTS.feeBps, maxStale: LIVE_DEFAULTS.maxStale };
      try {
        if (plan.kind === "enable") {
          const sig = await send(conn, keeper, [
            await ix.setLive({ keeper, cluster: addr, liveUntil: plan.liveUntil, suspended: false, liveFeeBps: base.feeBps, maxStale: base.maxStale }),
          ]);
          log("live", "live on", { cluster: addr, until: new Date(plan.liveUntil * 1000).toISOString(), sig });
          return;
        }
        const ixs = [];
        if (plan.base) ixs.push(...ix.updateBaseChunks({ authority: keeper, cluster: addr, values: plan.base, live: await liveAddress(addr) }));
        if (plan.setLive)
          ixs.push(
            await ix.setLive({ keeper, cluster: addr, liveUntil: plan.setLive.liveUntil, suspended: plan.setLive.suspended, liveFeeBps: base.feeBps, maxStale: base.maxStale }),
          );
        // One transaction holds a 16-state update and a set_live; bigger tables go in parts.
        const sig = ixs.length <= 2 && c.numStates <= 64 ? await send(conn, keeper, ixs, 200_000) : (await Promise.all(ixs.map((i) => send(conn, keeper, [i], 200_000)))).at(-1);
        if (plan.why !== "repricing" && plan.why !== "heartbeat")
          log("live", plan.why, { cluster: addr, mids: legs.map((l) => l.mid), suspended: plan.setLive?.suspended, sig });
      } catch (e) {
        log("live", "send failed", { cluster: addr, why: plan.kind === "tick" ? plan.why : "enable", error: String(e instanceof Error ? e.message : e).slice(0, 300) });
      }
    }),
  );
}

// ---------------------------------------------------------------------------
// Hedging
// ---------------------------------------------------------------------------

/** Redeem every hedge whose leg has settled. Runs before the crank so a cluster resolves with its hedges paid back. */
async function redeemSettled(addr: Address, c: Cluster, book: HedgeBook) {
  // The program only pays hedges back once trading has stopped.
  if (c.status === ClusterStatus.Funding || c.status === ClusterStatus.Open) return;
  if (!book.yes.some((v) => v > 0n) && !book.no.some((v) => v > 0n)) return;
  const { ledgers, outcomes } = await ledgersOf(c);
  for (const { leg, side } of redeemable(book, outcomes)) {
    try {
      const sig = await send(conn, keeper, [await redeemHedge({ payer: keeper, cluster: addr, ledger: ledgers[leg], leg, side, mint: c.mint })], 200_000);
      log("hedge", "redeemed", { cluster: addr, leg, side, sig });
    } catch (e) {
      log("hedge", "redeem failed", { cluster: addr, leg, side, error: String(e instanceof Error ? e.message : e).slice(0, 300) });
    }
  }
}

async function maybeHedge(rows: { addr: Address; c: Cluster }[]) {
  const now = Date.now();
  const due = rows.filter(({ addr, c }) => c.status === 1 && c.keeper === keeper.address && now - (lastHedge.get(addr) ?? 0) >= HEDGE_DEFAULTS.every * 1000 && exposed(c));
  if (!due.length) return;
  if (quoter === null) quoter = (await fetchMirrorRelayer(conn.rpc)) === keeper.address;
  if (!quoter) return log("hedge", "skipped: this keeper is not the exchange relayer", { clusters: due.length });
  const tickers = new Map<Address, string[]>();
  for (const { addr, c } of due) tickers.set(addr, await tickersOf(c));
  const quotes = await kalshiQuotes([...new Set([...tickers.values()].flat())]);
  for (const { addr, c } of due) {
    lastHedge.set(addr, now);
    const mids = tickers.get(addr)!.map((t) => {
      const q = quotes.get(t);
      return q && q.status === "active" ? q.mid : null;
    });
    const h = planVaultHedge(c, mids, legPrices(statePrices(c.base, c.lean, c.valid), c.numLegs));
    if (!h) continue;
    try {
      const { ledgers } = await ledgersOf(c);
      const ledger = ledgers[h.leg];
      let ex = await fetchExchange(conn.rpc, ledger);
      if (!ex) {
        const sig = await send(conn, keeper, [await openExchange({ relayer: keeper, ledger, usdcMint: c.mint, spread: h.spread, maxStale: HEDGE_DEFAULTS.maxStale })]);
        log("hedge", "exchange opened", { cluster: addr, leg: h.leg, sig });
        ex = await fetchExchange(conn.rpc, ledger);
        if (!ex) throw new Error("exchange not visible after opening");
      }
      const topUp = reserveTopUp(ex.market, ex.reserve, h);
      const ixs = [await quoteExchange({ relayer: keeper, ledger, yesPrice: h.yesPrice, spread: h.spread })];
      if (topUp > 0n) ixs.push(await fundExchange({ funder: keeper, ledger, from: await associatedTokenAddress(keeper.address, c.mint), usdcMint: c.mint, amount: topUp }));
      ixs.push(await hedgeIx({ keeper, cluster: addr, ledger, leg: h.leg, side: h.side, usdcIn: h.usdcIn, minTokens: h.tokens, mint: c.mint }));
      const sig = await send(conn, keeper, ixs, 300_000);
      log("hedge", "placed", {
        cluster: addr,
        leg: h.leg,
        side: h.side,
        usdc: Number(h.usdcIn) / 1e6,
        tokens: Number(h.tokens) / 1e6,
        ask: Number(h.ask) / 1e6,
        worst: [Number(h.worstBefore) / 1e6, Number(h.worstAfter) / 1e6],
        topUp: Number(topUp) / 1e6,
        sig,
      });
    } catch (e) {
      log("hedge", "hedge failed", { cluster: addr, leg: h.leg, side: h.side, error: String(e instanceof Error ? e.message : e).slice(0, 300) });
    }
  }
}

async function crankAll() {
  const now = Math.floor(Date.now() / 1000);
  const clusters = await fetchAllClusters(conn.rpc);
  const lives = new Map((await fetchAllLiveMarkets(conn.rpc)).map((l) => [l.live.cluster as string, l.live]));
  const books = hedgeOn ? new Map((await fetchAllHedgeBooks(conn.rpc)).map((b) => [b.book.cluster as string, b.book])) : new Map<string, HedgeBook>();
  for (const { address: a, cluster } of clusters) {
    try {
      const book = books.get(a);
      if (book) await redeemSettled(address(a), cluster, book);
      await crank(address(a), cluster, now, lives.get(a) ?? null);
      if (liveOn) await watchForLive(address(a), cluster, now);
    } catch (e) {
      log("keeper", "crank failed", { cluster: a, error: String(e instanceof Error ? e.message : e) });
    }
  }
  if (repriceOn) {
    try {
      // Status as fetched at the top of the tick; a pool that closed since is skipped by the program.
      await repricePreGame(clusters.map(({ address: a, cluster }) => ({ addr: address(a), c: cluster })), now);
    } catch (e) {
      log("keeper", "reprice tick failed", { error: String(e instanceof Error ? e.message : e) });
    }
  }
  if (hedgeOn) {
    try {
      // Status as fetched at the top of the tick; the program rechecks everything.
      await maybeHedge(clusters.map(({ address: a, cluster }) => ({ addr: address(a), c: cluster })));
    } catch (e) {
      log("hedge", "tick failed", { error: String(e instanceof Error ? e.message : e) });
    }
  }
}

await Promise.all([
  every(interval, "keeper", crankAll, flag("once")),
  ...(liveOn && !flag("once") ? [every(liveInterval, "live", liveTick)] : []),
]);
