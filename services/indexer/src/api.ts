import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isAddress, type Address } from "@solana/kit";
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
import { clientIp, log, RateLimiter } from "@predictorial/service-common";
import { PriceHistory, kalshiHistory } from "./history";
import { liveView, marketsSource } from "./markets";
import { parsePicks, QuoteError, quoteCombo } from "./quote";
import { settlementOf } from "./settlement";
import { sportsSource, type MarketRef } from "./sports";
import { bettorRecord, Social, SocialError } from "./social";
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

/** Requests a client may POST per minute. */
const POSTS_PER_MINUTE = 20;
const GETS_PER_MINUTE = Number(process.env.GETS_PER_MINUTE ?? 600);

async function readJson(req: IncomingMessage, limit = 4096): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new SocialError("Request too large.", 413);
    chunks.push(chunk as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new SocialError("Send a JSON object.");
}

const str = (v: unknown, what: string) => {
  if (typeof v !== "string" || !v) throw new SocialError(`Missing ${what}.`);
  return v;
};
const int = (v: unknown, what: string) => {
  if (typeof v !== "number" || !Number.isInteger(v)) throw new SocialError(`Missing ${what}.`);
  return v;
};

export function serve(port: number, rpc: Rpc, store: Store, social: Social = new Social(), history: PriceHistory = new PriceHistory()) {
  const cache = new Map<string, { at: number; c: Cluster; live: LiveMarket | null }>();
  // Addresses that aren't pools, so asking again doesn't cost an RPC call.
  const missing = new Map<string, number>();
  async function load(a: string): Promise<{ c: Cluster; live: LiveMarket | null } | null> {
    if (!isAddress(a)) return null;
    const hit = cache.get(a);
    if (hit && Date.now() - hit.at < 2_000) return hit;
    if (Date.now() - (missing.get(a) ?? 0) < 60_000) return null;
    const c = await fetchCluster(rpc, a as Address);
    if (!c) {
      missing.set(a, Date.now());
      if (missing.size > 5_000) missing.delete(missing.keys().next().value!);
      return null;
    }
    const live = c.live ? await fetchLiveMarket(rpc, a as Address) : null;
    const row = { at: Date.now(), c, live };
    cache.set(a, row);
    return row;
  }

  // Answers that are costly to build are shared for a few seconds, and
  // concurrent requests for the same path wait on one build.
  const shared = new Map<string, { at: number; body: Promise<unknown> }>();
  const memo = (key: string, ttlMs: number, build: () => Promise<unknown>) => {
    const hit = shared.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.body;
    const body = build();
    shared.set(key, { at: Date.now(), body });
    body.catch(() => shared.delete(key));
    if (shared.size > 1_000) shared.delete(shared.keys().next().value!);
    return body;
  };

  // The market list is served from the last one built and rebuilt in the
  // background, so no visitor waits on the RPC or Kalshi.
  const listMarkets = marketsSource(rpc);
  let marketCache: { at: number; body: unknown[] } | null = null;
  let rebuilding: Promise<unknown[]> | null = null;
  const rebuild = () =>
    (rebuilding ??= listMarkets()
      .then((body) => {
        marketCache = { at: Date.now(), body };
        social.rememberGames(body as Parameters<Social["rememberGames"]>[0]);
        // Each rebuild is a price sample for the charts.
        const t = Math.floor(Date.now() / 1000);
        for (const m of body as { address: string; status: string; legs: { price: number }[] }[])
          if (m.status === "open") history.record(m.address, t, m.legs.map((l) => l.price));
        return body;
      })
      .finally(() => (rebuilding = null)));
  /** The vault's hedges, from the event stream, on each market that has any. */
  const withHedges = (body: unknown) =>
    (body as { address: string }[]).map((m) => {
      const h = store.clusters.get(m.address)?.hedges;
      if (!h?.count) return m;
      const held = [...h.held].map(([k, tokens]) => {
        const [leg, side] = k.split(":").map(Number);
        return { leg, side: side === 1 ? "yes" : "no", tokens };
      });
      return { ...m, hedge: { count: h.count, spent: h.spent, redeemed: h.redeemed, held } };
    });
  const markets = async () => {
    if (!marketCache) return withHedges(await rebuild());
    if (Date.now() - marketCache.at > MARKETS_FRESH_MS) void rebuild().catch(() => {});
    return withHedges(marketCache.body);
  };
  void rebuild().catch(() => {});
  const warm = setInterval(() => void rebuild().catch(() => {}), MARKETS_FRESH_MS);
  warm.unref?.();

  const markOf = async (now: number) => {
    const marks = new Map<string, { c: Cluster; live: LiveMarket | null } | null>();
    return async (owners: Set<string>) => {
      for (const p of store.positions.values()) if (owners.has(p.owner) && p.shares > 0n && !marks.has(p.cluster)) marks.set(p.cluster, await load(p.cluster));
      return (p: PositionBook) => {
        const r = marks.get(p.cluster);
        return r ? markPosition(r.c, p, now, r.live) : 0n;
      };
    };
  };
  const summaryOf = async (owners: string[], now: number) => {
    const mark = await (await markOf(now))(new Set(owners));
    return owners.map((owner) => ({ owner, name: social.nameOf(owner), totals: bettorRecord(store, owner, mark).totals }));
  };

  const sports = sportsSource();
  const kalshi = kalshiHistory();
  const board = async () => (await markets()) as unknown as (MarketRef & { status: string; legs: { ticker: string; label: string; price: number }[] })[];
  const onBoard = async (a: string) => (await board()).find((m) => m.address === a) ?? null;
  // Results never change once a pool is settled or voided, so those answers are kept.
  const settled = new Map<string, unknown>();

  const routes: [RegExp, (m: RegExpMatchArray, now: number, q: URLSearchParams) => Promise<unknown>][] = [
    [/^\/health$/, async () => ({ ok: true, last: store.lastSignature })],
    [/^\/markets$/, markets],
    [
      /^\/clusters$/,
      async (_m, now) =>
        memo("/clusters", 5_000, async () => {
          const [clusters, lives] = await Promise.all([fetchAllClusters(rpc), fetchAllLiveMarkets(rpc)]);
          const liveOf = new Map(lives.map(({ live }) => [live.cluster as string, live]));
          return clusters.map(({ address, cluster: c }) => ({ ...clusterView(address, c, now, liveOf.get(address) ?? null), stats: store.clusters.get(address) ?? null }));
        }),
    ],
    [
      /^\/clusters\/(\w+)$/,
      async (m, now) => {
        const r = await load(m[1]);
        return r ? { ...clusterView(m[1], r.c, now, r.live), stats: store.clusters.get(m[1]) ?? null } : null;
      },
    ],
    [
      /^\/bettors\/(\w+)$/,
      async (m, now) => {
        const mark = await (await markOf(now))(new Set([m[1]]));
        const rec = bettorRecord(store, m[1], mark);
        return {
          ...rec,
          name: social.nameOf(m[1]),
          groups: social.groupsOf(m[1]).map((g) => ({ id: g.id, name: g.name })),
          games: social.gamesFor(new Set(rec.bets.map((b) => b.cluster))),
        };
      },
    ],
    [/^\/names\/(\w+)$/, async (m) => ({ address: m[1], name: social.nameOf(m[1]) })],
    [
      /^\/leaderboard$/,
      async (_m, now) =>
        memo("/leaderboard", 10_000, async () => {
        const owners = [...new Set([...store.positions.values()].map((p) => p.owner))];
        const rows = await summaryOf(owners, now);
        // Ranked on settled results; a few lucky bets don't top the board.
        return rows
          .filter((r) => r.totals.won + r.totals.lost >= 3)
          .sort((a, b) => (b.totals.roiBps ?? -1e9) - (a.totals.roiBps ?? -1e9) || Number(b.totals.settledPnl - a.totals.settledPnl))
          .slice(0, 100);
        }),
    ],
    [
      /^\/groups\/([\w-]+)$/,
      async (m, now) => {
        const g = social.group(m[1]);
        if (!g) return null;
        return memo(`/groups/${g.id}:${g.members.length}`, 10_000, async () => {
          const rows = await summaryOf(g.members, now);
          rows.sort((a, b) => Number(b.totals.pnl - a.totals.pnl));
          return { ...g, members: rows };
        });
      },
    ],
    [
      /^\/quote$/,
      async (_m, now, q) => {
        const pool = q.get("pool") ?? "";
        const r = await load(pool);
        if (!r) throw new QuoteError("No pool at that address.");
        const stake = q.get("stake");
        const shares = q.get("shares");
        const amount = Number(stake ?? shares ?? "10");
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) throw new QuoteError("Give a stake (USDC) or shares between 0 and 1,000,000.");
        return quoteCombo(pool, r.c, r.live, now, parsePicks(q.get("picks") ?? "", r.c.numLegs), shares && !stake ? { shares: amount } : { stake: amount }, q.get("integrator") === "1");
      },
    ],
    [
      /^\/integrators$/,
      async () => memo("/integrators", 10_000, async () => store.integratorStats()),
    ],
    [/^\/vaults$/, async () => memo("/vaults", 10_000, async () => store.lpResults())],
    [/^\/scores$/, async () => memo("/scores", 10_000, async () => sports.scores(await board()))],
    [
      /^\/games\/(\w+)$/,
      async (m) => {
        const market = await onBoard(m[1]);
        return market ? memo(`/games/${m[1]}`, 10_000, () => sports.detail(market)) : null;
      },
    ],
    [
      /^\/clusters\/(\w+)\/history$/,
      async (m, now) => {
        const market = await onBoard(m[1]);
        if (!market) return null;
        return memo(`/history/${m[1]}`, 30_000, async () => {
          const own = history.get(m[1]);
          const close = Number(market.closeTime);
          // From when the pool opened (at least two days back), to now or a few hours after play ends.
          const opened = (await load(m[1]))?.c.openTime || Infinity;
          const from = Math.min(own?.t[0] ?? Infinity, opened, Math.min(close, now) - 2 * 86_400);
          const to = Math.min(now, Math.max(close, Number((market as { live?: { until?: number } }).live?.until ?? 0)) + 4 * 3600);
          const ref = await Promise.all(market.legs.map((l) => kalshi(l.ticker, from, to, close).catch(() => [])));
          return {
            from,
            to,
            closeTime: close,
            legs: market.legs.map((l, i) => ({
              ticker: l.ticker,
              label: l.label,
              pool: own ? own.t.map((t, j) => [t, own.p[j][i]]).filter(([, p]) => p !== undefined) : [],
              kalshi: ref[i],
            })),
          };
        });
      },
    ],
    [
      /^\/clusters\/(\w+)\/settlement$/,
      async (m) => {
        if (settled.has(m[1])) return settled.get(m[1]);
        const r = await load(m[1]);
        if (!r) return null;
        return memo(`/settlement/${m[1]}`, 60_000, async () => {
          const s = await settlementOf(rpc, r.c, store.clusters.get(m[1]) ?? null);
          const final = (s.status === "settled" || s.status === "voided") && s.legs.every((l) => l.outcome !== "pending") && s.tx;
          if (final) {
            settled.set(m[1], s);
            if (settled.size > 2_000) settled.delete(settled.keys().next().value!);
          }
          return s;
        });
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
        if (!isAddress(m[1])) return null;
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
      async (_m, now) =>
        memo("/stats", 10_000, async () => {
        const marks = new Map<string, { c: Cluster; live: LiveMarket | null } | null>();
        for (const p of store.positions.values()) if (!marks.has(p.cluster)) marks.set(p.cluster, await load(p.cluster));
        const board = store.leaderboard((p) => {
          const r = marks.get(p.cluster);
          return r ? markPosition(r.c, p, now, r.live) : 0n;
        });
        return { totals: store.totals(), leaderboard: board.slice(0, 50) };
        }),
    ],
  ];

  const posts: [RegExp, (m: RegExpMatchArray, body: Record<string, unknown>) => Promise<unknown>][] = [
    [/^\/names$/, async (_m, b) => social.setName(str(b.address, "address"), str(b.name, "name"), int(b.at, "time"), str(b.signature, "signature"))],
    [/^\/groups$/, async (_m, b) => social.createGroup(str(b.address, "address"), str(b.name, "name"), int(b.at, "time"), str(b.signature, "signature"))],
    [/^\/groups\/([\w-]+)\/join$/, async (m, b) => social.joinGroup(str(b.address, "address"), m[1], int(b.at, "time"), str(b.signature, "signature"))],
    [/^\/groups\/([\w-]+)\/leave$/, async (m, b) => social.leaveGroup(str(b.address, "address"), m[1], int(b.at, "time"), str(b.signature, "signature"))],
  ];
  const postLimit = new RateLimiter(POSTS_PER_MINUTE);
  const getLimit = new RateLimiter(GETS_PER_MINUTE);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("content-type", "application/json");
    const path = (req.url ?? "/").split("?")[0];
    const now = Math.floor(Date.now() / 1000);
    if (req.method === "OPTIONS") {
      res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
      res.setHeader("access-control-allow-headers", "content-type");
      res.setHeader("access-control-max-age", "86400");
      res.statusCode = 204;
      res.end();
      return;
    }
    const ip = clientIp(req);
    if (req.method !== "POST" && getLimit.hit(ip)) {
      res.statusCode = 429;
      res.end(json({ error: "Too many requests. Try again in a minute." }));
      return;
    }
    if (req.method === "POST") {
      if (postLimit.hit(ip)) {
        res.statusCode = 429;
        res.end(json({ error: "Too many requests. Try again in a minute." }));
        return;
      }
      for (const [re, handler] of posts) {
        const m = path.match(re);
        if (!m) continue;
        try {
          res.end(json(await handler(m, await readJson(req))));
        } catch (e) {
          res.statusCode = e instanceof SocialError ? e.status : 500;
          res.end(json({ error: e instanceof Error ? e.message : String(e) }));
        }
        return;
      }
      res.statusCode = 404;
      res.end(json({ error: "not found" }));
      return;
    }
    for (const [re, handler] of routes) {
      const m = path.match(re);
      if (!m) continue;
      try {
        const body = await handler(m, now, new URLSearchParams((req.url ?? "").split("?")[1] ?? ""));
        res.statusCode = body === null ? 404 : 200;
        res.end(json(body ?? { error: "not found" }));
      } catch (e) {
        if (e instanceof QuoteError) {
          res.statusCode = 400;
          res.end(json({ error: e.message }));
          return;
        }
        log("indexer", "route failed", { path, error: String(e instanceof Error ? e.message : e).slice(0, 300) });
        res.statusCode = 500;
        res.end(json({ error: "Something went wrong. Try again." }));
      }
      return;
    }
    res.statusCode = 404;
    res.end(json({ error: "not found" }));
  });
  server.listen(port);
  return server;
}
