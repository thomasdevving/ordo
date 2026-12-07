// What bettors paid for real Kalshi combos on our games, next to what Ordo
// would have charged for the same picks at the same moment.
//
//   pnpm --filter @predictorial/backtest combos [--data data/games-....json] [--json out.json] [--deposit 2000] [--loaded]
//
// 1. Scans Kalshi's combo markets (the cross-category collection and the older
//    single-game ones) that closed in the dataset's range, keeping those whose
//    picks are all legs of one game in the dataset, exactly (same market, same
//    strike, same side).
// 2. Fetches every trade on them.
// 3. For each trade where the bettor bought the combo, prices it three ways at
//    that moment: what the bettor paid Kalshi (price plus taker fee), what Ordo
//    would charge for the same number of contracts (production quote on a pool
//    the keeper has fitted to Kalshi's leg prices, no other flow), and the fair
//    price (the joint table fitted to Kalshi's leg mids, no fee). Results
//    settle on Kalshi's official outcome.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OutcomeSet, quoteTrade, setPrice, statePrices, type Cluster, type ClusterParams, type LiveMarket } from "@predictorial/sdk";
import { fitToMids, LIVE_DEFAULTS } from "@predictorial/keeper/live";
import { mean, quantile, sum } from "./analysis";
import { realizedState, type GameData } from "./game";
import { DATA_DIR, kalshi } from "./kalshi";
import { latestData } from "./run";
import { BASE, midsAt, openCluster, simulate, type Probe } from "./sim";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};

const API = process.env.KALSHI_API ?? "https://api.elections.kalshi.com/trade-api/v2";
const SERIES = ["KXMVECROSSCATEGORY", "KXMVENBASINGLEGAME", "KXMVENFLSINGLEGAME"];
const SCAN_DIR = join(DATA_DIR, "combo-scan");
let pages = 0;

type Leg = { event_ticker: string; market_ticker: string; side: "yes" | "no" };
type RawMarket = { ticker: string; mve_selected_legs?: Leg[]; volume_fp?: string; result?: string };
export type ComboMarket = { ticker: string; event: string; legs: { leg: number; yes: boolean }[]; result: string };
export type Trade = { created_time: string; yes_price_dollars: string; count_fp: string; taker_side: "yes" | "no" };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Kalshi rate-limits public reads; space requests out across all workers. */
let nextSlot = 0;
async function slot(gapMs = 650) {
  const wait = nextSlot - Date.now();
  nextSlot = Math.max(Date.now(), nextSlot) + gapMs;
  if (wait > 0) await sleep(wait);
}
async function getJson<T>(url: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    await slot();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) return (await res.json()) as T;
      if (attempt > 6) throw new Error(`HTTP ${res.status} ${url}`);
    } catch (e) {
      if (attempt > 6) throw e;
    }
    await sleep(1_000 * 2 ** Math.min(attempt, 5));
  }
}

/** Combo markets of one series closing within one day whose picks are all legs of one dataset game. Cached per day. */
async function scanWindow(series: string, from: number, to: number, legIndex: Map<string, { event: string; leg: number }>): Promise<ComboMarket[]> {
  const file = join(SCAN_DIR, `${series}-${from}-${to}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const out: ComboMarket[] = [];
  let cursor = "";
  do {
    const j = await getJson<{ markets?: RawMarket[]; cursor?: string }>(
      `${API}/markets?series_ticker=${series}&min_close_ts=${from}&max_close_ts=${to}&limit=1000&cursor=${cursor}`,
    );
    for (const m of j.markets ?? []) {
      const legs = m.mve_selected_legs ?? [];
      if (legs.length < 2 || !(Number(m.volume_fp) > 0)) continue;
      const hits = legs.map((l) => legIndex.get(l.market_ticker));
      if (hits.some((h) => !h)) continue;
      const event = hits[0]!.event;
      if (hits.some((h) => h!.event !== event)) continue;
      if (new Set(hits.map((h) => h!.leg)).size !== hits.length) continue;
      out.push({ ticker: m.ticker, event, legs: legs.map((l, i) => ({ leg: hits[i]!.leg, yes: l.side === "yes" })), result: m.result ?? "" });
    }
    cursor = j.cursor ?? "";
    pages++;
  } while (cursor);
  mkdirSync(SCAN_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(out));
  return out;
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export async function trades(ticker: string): Promise<Trade[]> {
  const out: Trade[] = [];
  let cursor = "";
  do {
    const j = await kalshi<{ trades?: Trade[]; cursor?: string }>(`/markets/trades?ticker=${encodeURIComponent(ticker)}&limit=1000&cursor=${cursor}`);
    out.push(...(j?.trades ?? []));
    cursor = j?.cursor ?? "";
  } while (cursor);
  return out;
}

/** Kalshi's taker fee per contract (before rounding the order up to the cent). */
const kalshiFee = (p: number) => 0.07 * p * (1 - p);

export interface Row {
  ticker: string;
  time: number;
  league: string;
  legs: number;
  inPlay: boolean;
  contracts: number;
  /** Per contract, fee included. */
  kalshi: number;
  ordo: number | null;
  /** Share of the contracts Ordo's limits would have taken. */
  ordoFill: number;
  fair: number;
  multiplied: number;
  won: boolean;
}

export interface Pricing {
  deposit: number;
  params?: Partial<ClusterParams>;
  liveFeeBps?: number;
}

export function priceRow(g: GameData, m: ComboMarket, t: Trade, pricing: Pricing = { deposit: 2_000 }): Row | null {
  if (t.taker_side !== "yes") return null;
  const now = Math.floor(Date.parse(t.created_time) / 1000);
  if (now < g.open || now >= g.end) return null;
  const mids = midsAt(g, now);
  if (mids.some((x) => x === null || x <= 0.01 || x >= 0.99)) return null;
  const k = g.legs.length;
  const base = openCluster(g, pricing.deposit, pricing.params);
  const fitted = fitToMids(base.base, base.valid, k, mids as number[], base.params.pMinPpm);
  const inPlay = now >= g.kickoff;
  const c: Cluster = { ...base, base: fitted.slice(0, base.numStates), live: inPlay };
  const live: LiveMarket | null = inPlay
    ? { cluster: c.creator, liveUntil: g.end, freshAt: now, maxStale: LIVE_DEFAULTS.maxStale, liveFeeBps: pricing.liveFeeBps ?? LIVE_DEFAULTS.feeBps, suspended: false }
    : null;
  const cond: Record<number, boolean> = {};
  for (const l of m.legs) cond[l.leg] = l.yes;
  const set = OutcomeSet.combo(k, cond, c.valid);
  if (set.isEmpty()) return null;
  const fair = setPrice(statePrices(c.base, c.lean, c.valid), set);
  const p = Number(t.yes_price_dollars);
  const contracts = Number(t.count_fp);
  if (!(p > 0 && p < 1 && contracts > 0)) return null;
  const q = quoteTrade(c, { set, side: "buy", quantity: BigInt(Math.floor(contracts * 1_000_000)), byAmount: false, now, live });
  const ordo = q.ok && q.shares > 0n ? Number(q.total) / Number(q.shares) : null;
  return {
    ticker: m.ticker,
    time: now,
    league: g.league,
    legs: m.legs.length,
    inPlay,
    contracts,
    kalshi: p + kalshiFee(p),
    ordo,
    ordoFill: q.ok ? Number(q.shares) / (contracts * 1_000_000) : 0,
    fair,
    multiplied: m.legs.reduce((a, l) => a * (l.yes ? mids[l.leg]! : 1 - mids[l.leg]!), 1),
    won: set.contains(realizedState(g)),
  };
}

/**
 * The same purchases priced on a loaded pool: the back-test's production flow
 * runs over each game and every purchase is quoted, not filled, on the pool as
 * it stands at that moment, with what earlier bets left behind (exposure,
 * surcharge, lean). One row per purchase and seed; every seed weighs the same,
 * so shares and markups are unaffected and counts are seeds times purchases.
 */
export function priceLoaded(purchases: Purchase[], pricing: Pricing & { vaultFeeBps?: number }, seeds = 3): Row[] {
  const byGame = new Map<string, { row: Row; p: Purchase }[]>();
  for (const p of purchases) {
    const row = priceRow(p.g, p.m, p.t, pricing);
    if (!row) continue;
    const list = byGame.get(p.g.event) ?? [];
    list.push({ row, p });
    byGame.set(p.g.event, list);
  }
  const rows: Row[] = [];
  for (const list of byGame.values()) {
    const g = list[0].p.g;
    const valid = OutcomeSet.fromHex(g.valid);
    for (let seed = 1; seed <= seeds; seed++) {
      const probes: Probe[] = list.map(({ row, p }) => {
        const cond: Record<number, boolean> = {};
        for (const l of p.m.legs) cond[l.leg] = l.yes;
        return { t: row.time, set: OutcomeSet.combo(g.legs.length, cond, valid), shares: row.contracts * 1_000_000 };
      });
      simulate(g, { ...BASE, name: "production", seed, deposit: pricing.deposit, params: pricing.params, liveFeeBps: pricing.liveFeeBps, vaultFeeBps: pricing.vaultFeeBps, probes });
      list.forEach(({ row }, i) => {
        const o = probes[i].out;
        rows.push({ ...row, ordo: o ? o.avgPrice : null, ordoFill: o ? o.fill : 0 });
      });
    }
  }
  return rows;
}

export const BUCKETS: [string, number][] = [
  ["<10", 10],
  ["10-25", 25],
  ["25-50", 50],
  ["50-100", 100],
  ["100-250", 250],
  ["250+", Infinity],
];

/** Ordo against Kalshi on the same purchases. Markups are over fair, stake-weighted, on what Ordo would fill. */
export function versusKalshi(rows: Row[]) {
  const stake = (r: Row) => r.kalshi * r.contracts;
  const group = (rs: Row[]) => {
    const q = rs.filter((r) => r.ordo !== null);
    const filled = (r: Row) => r.contracts * r.ordoFill;
    const fair = q.reduce((a, r) => a + r.fair * filled(r), 0);
    const kFair = rs.reduce((a, r) => a + r.fair * r.contracts, 0);
    return {
      n: rs.length,
      kalshi: rs.reduce((a, r) => a + stake(r), 0) / kFair - 1,
      ordo: fair ? q.reduce((a, r) => a + r.ordo! * filled(r), 0) / fair - 1 : NaN,
      cheaper: q.length ? q.filter((r) => r.ordo! < r.kalshi).length / rs.length : 0,
      full: rs.filter((r) => r.ordoFill > 0.999).length / Math.max(1, rs.length),
    };
  };
  const inBucket = (rs: Row[]) =>
    Object.fromEntries(BUCKETS.map(([name, hi], i) => [name, group(rs.filter((r) => stake(r) < hi && stake(r) >= (i ? BUCKETS[i - 1][1] : 0)))]));
  const buckets = inBucket(rows);
  // Largest ticket size up to which Ordo is cheaper in every bucket.
  let beatsUpTo = 0;
  for (const [name, hi] of BUCKETS) {
    const b = buckets[name];
    if (b.ordo < b.kalshi) beatsUpTo = hi;
    else break;
  }
  const small = rows.filter((r) => stake(r) < 50);
  return {
    buckets,
    pre: inBucket(rows.filter((r) => !r.inPlay)),
    live: inBucket(rows.filter((r) => r.inPlay)),
    beatsUpTo,
    all: group(rows),
    preUnder50: group(small.filter((r) => !r.inPlay)),
    liveUnder50: group(small.filter((r) => r.inPlay)),
  };
}

/** Stake-weighted summary of a group of rows. Markups are paid over fair, minus one. */
export function summarizeRows(rows: Row[]) {
  const both = rows.filter((r) => r.ordo !== null);
  const kStake = sum(rows.map((r) => r.kalshi * r.contracts));
  const kFair = sum(rows.map((r) => r.fair * r.contracts));
  const bStakeK = sum(both.map((r) => r.kalshi * r.contracts));
  const bStakeO = sum(both.map((r) => r.ordo! * r.contracts));
  const bFair = sum(both.map((r) => r.fair * r.contracts));
  const payout = sum(rows.map((r) => (r.won ? r.contracts : 0)));
  const bPayout = sum(both.map((r) => (r.won ? r.contracts : 0)));
  const cheaper = both.filter((r) => r.ordo! < r.kalshi);
  return {
    trades: rows.length,
    contracts: sum(rows.map((r) => r.contracts)),
    stake: kStake,
    medianStake: quantile(rows.map((r) => r.kalshi * r.contracts), 0.5),
    medianPrice: quantile(rows.map((r) => r.kalshi), 0.5),
    /** What Kalshi bettors paid over the fair price. */
    kalshiMarkup: kStake / kFair - 1,
    /** On the trades Ordo could quote: Kalshi's and Ordo's markup over fair. */
    quoted: both.length,
    kalshiMarkupQuoted: bStakeK / bFair - 1,
    ordoMarkup: bStakeO / bFair - 1,
    /** Share of quoted trades where Ordo was cheaper. */
    ordoCheaper: both.length ? cheaper.length / both.length : 0,
    ordoFill: mean(rows.map((r) => r.ordoFill)),
    /** Payout per dollar staked, on what really happened. */
    kalshiReturn: payout / kStake - 1,
    ordoReturn: bStakeO ? bPayout / bStakeO - 1 : 0,
    kalshiReturnQuoted: bStakeK ? bPayout / bStakeK - 1 : 0,
    /** Did the fair price predict the results? Payout over fair value. */
    fairCheck: payout / kFair,
    /** The two prices multiplied, over fair. */
    multipliedOverFair: sum(rows.map((r) => r.multiplied * r.contracts)) / kFair - 1,
  };
}

export interface Purchase {
  g: GameData;
  m: ComboMarket;
  t: Trade;
}

/** Every trade on Kalshi combos whose picks are all legs of one dataset game. */
export async function loadPurchases(dataFile: string, every: number) {
  const data = JSON.parse(readFileSync(dataFile, "utf8")) as { from: string; to: string; games: GameData[] };
  const games = new Map(data.games.map((g) => [g.event, g]));
  const legIndex = new Map<string, { event: string; leg: number }>();
  for (const g of data.games) g.legs.forEach((l, i) => legIndex.set(l.ticker, { event: g.event, leg: i }));

  // A day holds 150,000+ combo markets, most of them crypto, so the big
  // cross-category collection is scanned on every `--every`-th game night
  // only, over the hours when that night's games settle. The older
  // single-game collections are small and scanned in full.
  const nights = new Map<number, GameData[]>();
  for (const g of data.games) {
    const night = Math.floor((g.kickoff - 10 * 3600) / 86_400);
    nights.set(night, [...(nights.get(night) ?? []), g]);
  }
  const jobs: { series: string; from: number; to: number }[] = [];
  [...nights.keys()].sort().forEach((night, i) => {
    const gs = nights.get(night)!;
    const from = Math.min(...gs.map((g) => g.kickoff));
    const to = Math.max(...gs.map((g) => g.end)) + 3 * 3600;
    if (i % every === 0) jobs.push({ series: "KXMVECROSSCATEGORY", from, to });
    for (const series of SERIES.slice(1)) jobs.push({ series, from, to });
  });
  let done = 0;
  const found = (
    await pool(jobs, 2, async (j) => {
      const r = await scanWindow(j.series, j.from, j.to, legIndex);
      if (++done % 10 === 0) console.log(`scanned ${done}/${jobs.length} windows, ${pages} pages`);
      return r;
    })
  ).flat();
  const markets = [...new Map(found.map((m) => [m.ticker, m])).values()];
  console.log(`${markets.length} combo markets on dataset games`);

  const purchases: Purchase[] = [];
  done = 0;
  await pool(markets, 4, async (m) => {
    const g = games.get(m.event)!;
    for (const t of await trades(m.ticker)) purchases.push({ g, m, t });
    if (++done % 500 === 0) console.log(`trades for ${done}/${markets.length} markets`);
  });
  return { data, markets, purchases };
}

async function main() {
  const deposit = Number(arg("deposit", "2000"));
  const { data, markets, purchases } = await loadPurchases(arg("data", latestData()), Number(arg("every", "8")));
  const tradesSeen = purchases.length;
  const rows: Row[] = [];
  for (const { g, m, t } of purchases) {
    const r = priceRow(g, m, t, { deposit });
    if (r) rows.push(r);
  }
  // --loaded: the same purchases quoted on pools carrying the back-test's production flow.
  const loaded = process.argv.includes("--loaded") ? versusKalshi(priceLoaded(purchases, { deposit }, 3)) : undefined;
  console.log(`${tradesSeen} trades, ${rows.length} bettor buys priced`);

  const by = (key: (r: Row) => string) => {
    const groups = new Map<string, Row[]>();
    for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
    return Object.fromEntries([...groups.entries()].sort().map(([k, v]) => [k, summarizeRows(v)]));
  };
  const stakeBucket = (r: Row) => {
    const s = r.kalshi * r.contracts;
    return s < 10 ? "a <$10" : s < 50 ? "b $10-50" : s < 250 ? "c $50-250" : "d $250+";
  };
  const out = {
    data: { from: data.from, to: data.to, games: data.games.length },
    deposit,
    markets: markets.length,
    games: new Set(markets.map((m) => m.event)).size,
    trades: tradesSeen,
    all: summarizeRows(rows),
    byLegs: by((r) => (r.legs >= 4 ? "4+" : String(r.legs))),
    byTime: by((r) => (r.inPlay ? "in play" : "before kickoff")),
    byLeague: by((r) => r.league),
    byStake: by(stakeBucket),
    fresh: versusKalshi(rows),
    loaded,
  };
  const json = arg("json", join(DATA_DIR, "combos.json"));
  writeFileSync(json, JSON.stringify(out, null, 2));
  writeFileSync(join(DATA_DIR, `combo-rows-${deposit}.json`), JSON.stringify(rows));
  console.log(JSON.stringify(out, (k, v) => (typeof v === "number" ? Math.round(v * 10_000) / 10_000 : v), 2));
}

if (process.argv[1]?.endsWith("combos.ts")) await main();
