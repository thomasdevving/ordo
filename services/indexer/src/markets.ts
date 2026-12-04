// Readable market list: each pool with a name, category and plain-language
// legs, taken from the Kalshi tickers its legs were registered with.
import type { Address } from "@solana/kit";
import {
  categoryOf,
  eventOf,
  fetchAllClusters,
  fetchAllLiveMarkets,
  fetchAllLegs,
  KALSHI_API,
  leagueOf,
  legLabel,
  legPrices,
  parseKalshiEvent,
  parseKalshiMarket,
  seriesOf,
  statePrices,
  type KalshiEvent,
  type KalshiMarket,
  type LiveMarket,
  type Rpc,
} from "@predictorial/sdk";

const RACE = new Set(["KXNFLAFCCHAMP", "KXNFLNFCCHAMP", "KXSB"]);

/** One name for a pool: the game's title when every leg is about one game, else the events joined. */
export function poolName(tickers: string[], titles: Map<string, string>): string {
  if (tickers.length && tickers.every((t) => RACE.has(seriesOf(t)))) return "Road to the Super Bowl";
  // One game: every leg is a league market (winner, spread, total, BTTS) on the same fixture.
  const games = new Set(tickers.map((t) => eventOf(t).split("-").slice(1).join("-")));
  const gameTitle = tickers.map((t) => titles.get(eventOf(t))).find(Boolean);
  if (games.size === 1 && tickers.every((t) => leagueOf(t)) && gameTitle) return gameTitle.replace(/:.*$/, "");
  const distinct = [...new Set(tickers.map((t) => titles.get(eventOf(t)) ?? eventOf(t)))];
  return distinct.join(" + ");
}

/**
 * A lookup that serves an expired entry while a fresh copy loads in the
 * background, shares one fetch between concurrent callers, and keeps the last
 * good value when a refresh fails. Names and labels barely change, so a list
 * never waits on Kalshi for something it has seen before. Misses retry after `retryMs`.
 */
export function staleWhileRevalidate<T>(fetchOne: (key: string) => Promise<T | null>, ttlMs: number, clock: () => number = Date.now, retryMs = 60_000, maxKeys = 5_000) {
  const store = new Map<string, { at: number; v: T | null }>();
  const loading = new Map<string, Promise<T | null>>();
  const load = (key: string) => {
    let p = loading.get(key);
    if (!p) {
      p = fetchOne(key)
        .catch(() => null)
        .then((v) => {
          const keep = v ?? store.get(key)?.v ?? null;
          // A miss (Kalshi rate-limiting a burst, say) is retried soon, not after the full TTL.
          store.delete(key);
          store.set(key, { at: keep === null ? clock() - ttlMs + retryMs : clock(), v: keep });
          // Keys that come and go (time windows) can't grow the map forever; the oldest write goes first.
          if (store.size > maxKeys) store.delete(store.keys().next().value!);
          return keep;
        })
        .finally(() => loading.delete(key));
      loading.set(key, p);
    }
    return p;
  };
  return async (key: string): Promise<T | null> => {
    const hit = store.get(key);
    if (!hit) return load(key);
    if (clock() - hit.at >= ttlMs) void load(key);
    return hit.v;
  };
}

/**
 * Limits requests to `concurrency` at a time with a gap after each, and
 * retries once after a 429. Kalshi's public API refuses bursts, and a fresh
 * indexer asks for hundreds of names at once.
 */
export function politeFetch(
  fetcher: (url: string) => Promise<Response>,
  { concurrency = 4, gapMs = 100, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) }: { concurrency?: number; gapMs?: number; wait?: (ms: number) => Promise<void> } = {},
) {
  let active = 0;
  const queue: (() => void)[] = [];
  const acquire = () =>
    active < concurrency
      ? (active++, Promise.resolve())
      : new Promise<void>((r) =>
          queue.push(() => {
            active++;
            r();
          }),
        );
  const release = () => {
    active--;
    queue.shift()?.();
  };
  return async (url: string): Promise<Response> => {
    await acquire();
    try {
      let res = await fetcher(url);
      if (res.status === 429) {
        await wait(1_500);
        res = await fetcher(url);
      }
      return res;
    } finally {
      await wait(gapMs);
      release();
    }
  };
}

/** One queue for every Kalshi request this process makes. */
export const kalshiFetch = politeFetch((url) => fetch(url));

export function marketsSource(rpc: Rpc, fetcher: (url: string) => Promise<Response> = kalshiFetch, ttlMs = 30 * 60_000) {
  const base = process.env.KALSHI_API ?? KALSHI_API;
  const get = async (path: string) => {
    const res = await fetcher(`${base}${path}`);
    return res.ok ? res.json() : null;
  };
  const market = staleWhileRevalidate<KalshiMarket>(async (t) => {
    const json = await get(`/markets/${encodeURIComponent(t)}`);
    return json ? parseKalshiMarket(json) : null;
  }, ttlMs);
  const event = staleWhileRevalidate<KalshiEvent>(async (t) => {
    const json = await get(`/events/${encodeURIComponent(t)}`);
    return json ? parseKalshiEvent(json) : null;
  }, ttlMs);

  return async function list(): Promise<unknown[]> {
    const [clusters, legs, lives] = await Promise.all([fetchAllClusters(rpc), fetchAllLegs(rpc), fetchAllLiveMarkets(rpc)]);
    const liveOf = new Map(lives.map(({ live }) => [live.cluster as string, live]));
    // Pools store their leg accounts; index tickers by both leg and ledger address.
    const tickerOf = new Map(legs.flatMap(({ address, leg }) => [[address as string, leg.ticker], [leg.ledger as string, leg.ticker]]));
    const out = [];
    for (const { address, cluster: c } of clusters) {
      const tickers = c.legs.slice(0, c.numLegs).map((l) => tickerOf.get(l as string) ?? "");
      const titles = new Map<string, string>();
      const eventTickers = [...new Set(tickers.filter(Boolean).map(eventOf))];
      const [evs, ms] = await Promise.all([Promise.all(eventTickers.map(event)), Promise.all(tickers.map((t) => (t ? market(t) : null)))]);
      evs.forEach((e, i) => e && titles.set(eventTickers[i], e.title));
      const prices = legPrices(statePrices(c.base, c.lean, c.valid), c.numLegs);
      const labelled = tickers.map((t, i) => ({ ticker: t, label: ms[i] ? legLabel(ms[i]!) : t || `Leg ${i + 1}`, price: prices[i] }));
      out.push({
        address: address as Address,
        name: poolName(tickers.filter(Boolean), titles),
        category: tickers.map(categoryOf).find(Boolean) ?? "Other",
        status: c.statusName,
        closeTime: c.closeTime,
        // In-play window, when the keeper took this game live.
        live: c.live && liveOf.has(address) ? liveView(liveOf.get(address)!) : null,
        legs: labelled,
        cash: c.cash,
        volume: c.volume,
        trades: c.tradeCount,
      });
    }
    return out.sort((a, b) => Number(a.closeTime) - Number(b.closeTime));
  };
}

export function liveView(l: LiveMarket) {
  return { until: l.liveUntil, suspended: l.suspended, freshAt: l.freshAt, maxStale: l.maxStale, feeBps: l.liveFeeBps };
}
