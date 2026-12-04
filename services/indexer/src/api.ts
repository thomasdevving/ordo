import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Address } from "@solana/kit";
import {
  fetchAllClusters,
  fetchAllLiveMarkets,
  fetchCluster,
  fetchLiveMarket,
  fetchLpPositions,
  legPrices,
  lpSummary,
  OutcomeSet,
  quoteTrade,
  statePrices,
  type Cluster,
  type LiveMarket,
  type Rpc,
} from "@predictorial/sdk";
import { liveView, marketsSource } from "./markets";
import type { PositionBook, Store } from "./store";

/** How old the served market list may get before a rebuild starts. */
const MARKETS_FRESH_MS = 10_000;

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x instanceof Set ? [...x] : x instanceof Map ? Object.fromEntries(x) : x));

export function clusterView(address: string, c: Cluster, now: number, live: LiveMarket | null = null) {
  const prices = statePrices(c.base, c.lean, c.valid);
  const liab = c.liability.slice(0, c.numStates);
  const maxLiability = c.valid.states(c.numStates).reduce((m, w) => (liab[w] > m ? liab[w] : m), 0n);
  return {
    address,
    status: c.statusName,
    numLegs: c.numLegs,
    legs: c.legs.slice(0, c.numLegs),
    closeTime: c.closeTime,
    live: c.live && live ? liveView(live) : null,
    prices,
    legPrices: legPrices(prices, c.numLegs),
    liability: liab,
    cash: c.cash,
    maxLiability,
    headroom: c.cash - maxLiability,
    exposureCap: (c.cash * BigInt(c.params.exposureLimitBps)) / 10_000n,
    volume: c.volume,
    trades: c.tradeCount,
    lp: lpSummary(c),
    realizedState: c.statusName === "settled" ? c.realizedState : null,
    now,
  };
}

/**
 * Value of a position if sold back now; zero when the book refuses the sale.
 * In play, a pause or a late price stamp doesn't change what it's worth, so
 * the mark ignores both.
 */
export function markPosition(c: Cluster, p: PositionBook, now: number, live: LiveMarket | null = null): bigint {
  if (p.shares <= 0n || c.statusName !== "open") return 0n;
  const steady = live ? { ...live, suspended: false, freshAt: now } : null;
  const q = quoteTrade(c, { set: OutcomeSet.fromHex(p.set), side: "sell", quantity: p.shares, byAmount: false, now, held: p.shares, live: steady });
  return q.ok ? q.total : 0n;
}

export function serve(port: number, rpc: Rpc, store: Store) {
  const cache = new Map<string, { at: number; c: Cluster; live: LiveMarket | null }>();
  async function load(a: string): Promise<{ c: Cluster; live: LiveMarket | null } | null> {
    const hit = cache.get(a);
    if (hit && Date.now() - hit.at < 2_000) return hit;
    const c = await fetchCluster(rpc, a as Address);
    if (!c) return null;
    const live = c.live ? await fetchLiveMarket(rpc, a as Address) : null;
    const row = { at: Date.now(), c, live };
    cache.set(a, row);
    return row;
  }

  // The market list is served from the last one built and rebuilt in the
  // background, so no visitor waits on the RPC or Kalshi.
  const listMarkets = marketsSource(rpc);
  let marketCache: { at: number; body: unknown[] } | null = null;
  let rebuilding: Promise<unknown[]> | null = null;
  const rebuild = () =>
    (rebuilding ??= listMarkets()
      .then((body) => {
        marketCache = { at: Date.now(), body };
        return body;
      })
      .finally(() => (rebuilding = null)));
  const markets = async () => {
    if (!marketCache) return rebuild();
    if (Date.now() - marketCache.at > MARKETS_FRESH_MS) void rebuild().catch(() => {});
    return marketCache.body;
  };
  void rebuild().catch(() => {});
  const warm = setInterval(() => void rebuild().catch(() => {}), MARKETS_FRESH_MS);
  warm.unref?.();

  const routes: [RegExp, (m: RegExpMatchArray, now: number) => Promise<unknown>][] = [
    [/^\/health$/, async () => ({ ok: true, last: store.lastSignature })],
    [/^\/markets$/, markets],
    [
      /^\/clusters$/,
      async (_m, now) => {
        const [clusters, lives] = await Promise.all([fetchAllClusters(rpc), fetchAllLiveMarkets(rpc)]);
        const liveOf = new Map(lives.map(({ live }) => [live.cluster as string, live]));
        return clusters.map(({ address, cluster: c }) => ({ ...clusterView(address, c, now, liveOf.get(address) ?? null), stats: store.clusters.get(address) ?? null }));
      },
    ],
    [
      /^\/clusters\/(\w+)$/,
      async (m, now) => {
        const r = await load(m[1]);
        return r ? { ...clusterView(m[1], r.c, now, r.live), stats: store.clusters.get(m[1]) ?? null } : null;
      },
    ],
    [/^\/clusters\/(\w+)\/trades$/, async (m) => store.trades.filter((t) => t.cluster === m[1]).slice(-500)],
    [
      /^\/positions\/(\w+)$/,
      async (m, now) => {
        const out = [];
        for (const p of store.positions.values()) {
          if (p.owner !== m[1]) continue;
          const r = await load(p.cluster);
          const value = r ? markPosition(r.c, p, now, r.live) : 0n;
          out.push({ ...p, value, pnl: p.claimed + value - p.spent });
        }
        return out;
      },
    ],
    [
      /^\/lp\/(\w+)$/,
      async (m) => {
        const rows = await fetchLpPositions(rpc, m[1] as Address);
        const out = [];
        for (const { address, lp } of rows) {
          const c = (await load(lp.cluster))?.c;
          const share = c && c.totalLpShares > 0n ? (lp.shares * 10_000n) / c.totalLpShares : 0n;
          out.push({ address, ...lp, shareBps: share, cluster: lp.cluster, fees: store.clusters.get(lp.cluster)?.fees ?? 0n });
        }
        return out;
      },
    ],
    [
      /^\/stats$/,
      async (_m, now) => {
        const marks = new Map<string, { c: Cluster; live: LiveMarket | null } | null>();
        for (const p of store.positions.values()) if (!marks.has(p.cluster)) marks.set(p.cluster, await load(p.cluster));
        const board = store.leaderboard((p) => {
          const r = marks.get(p.cluster);
          return r ? markPosition(r.c, p, now, r.live) : 0n;
        });
        return { totals: store.totals(), leaderboard: board.slice(0, 50) };
      },
    ],
  ];

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("content-type", "application/json");
    const path = (req.url ?? "/").split("?")[0];
    const now = Math.floor(Date.now() / 1000);
    for (const [re, handler] of routes) {
      const m = path.match(re);
      if (!m) continue;
      try {
        const body = await handler(m, now);
        res.statusCode = body === null ? 404 : 200;
        res.end(json(body ?? { error: "not found" }));
      } catch (e) {
        res.statusCode = 500;
        res.end(json({ error: String(e instanceof Error ? e.message : e) }));
      }
      return;
    }
    res.statusCode = 404;
    res.end(json({ error: "not found" }));
  });
  server.listen(port);
  return server;
}
