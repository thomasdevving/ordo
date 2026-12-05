// Builds the back-test dataset from Kalshi's public history: every settled
// NBA, NHL and NFL game in a date range, the pool the lister would have opened
// for it (same code, fed Kalshi's prices at the moment it would have listed),
// each leg's price path (hourly before the game, by the minute in play) and
// each leg's official result.
//
//   pnpm --filter @predictorial/backtest fetch [--from 2026-10-01] [--to 2026-12-04] [--leagues NBA,NHL,NFL] [--limit 0]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLOSE_MARGIN, GAME_LENGTH, planPointsGame, siblings } from "@predictorial/lister";
import { LEAGUES, parseKalshiEvent, seriesOf, type KalshiEvent, type League } from "@predictorial/sdk";
import { liveSeconds } from "@predictorial/keeper/live";
import { DATA_DIR, eventPaths, kalshi, marketPath, requests, valueAt, type Point } from "./kalshi";
import type { GameData } from "./game";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** "KXNBAGAME-26DEC03CLECHI" -> 2026-12-03 (the game's local date as Kalshi writes it). */
export function tickerDate(event: string): string | null {
  const m = /-(\d\d)([A-Z]{3})(\d\d)/.exec(event);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2]) + 1;
  return month ? `20${m[1]}-${String(month).padStart(2, "0")}-${m[3]}` : null;
}

/** How long before kickoff the lister opens a pool (its default --horizon-hours). */
const HORIZON = 72 * 3600;

type RawMarket = Record<string, unknown>;

async function settledGames(league: League, from: string, to: string): Promise<RawMarket[]> {
  const out: RawMarket[] = [];
  let cursor = "";
  for (;;) {
    const j = await kalshi<{ events?: RawMarket[]; cursor?: string }>(
      `/events?series_ticker=${league.game}&status=settled&with_nested_markets=true&limit=200${cursor ? `&cursor=${cursor}` : ""}`,
    );
    const evs = j?.events ?? [];
    for (const e of evs) {
      const d = tickerDate(String(e.event_ticker));
      if (d && d >= from && d <= to) out.push(e);
    }
    // Pages run newest first; stop once a whole page is older than the range.
    const oldest = evs.map((e) => tickerDate(String(e.event_ticker)) ?? "").sort()[0];
    cursor = j?.cursor ?? "";
    if (!cursor || !evs.length || (oldest && oldest < from)) break;
  }
  return out;
}

async function eventJson(ticker: string | null): Promise<RawMarket | null> {
  if (!ticker) return null;
  const j = await kalshi<{ event?: RawMarket; markets?: RawMarket[] }>(`/events/${encodeURIComponent(ticker)}?with_nested_markets=true`);
  if (!j?.event) return null;
  return { ...j.event, markets: (j.event.markets as RawMarket[] | undefined) ?? j.markets ?? [] };
}

async function startTime(event: string): Promise<number | null> {
  const j = await kalshi<{ milestones?: { start_date?: string }[] }>(`/milestones?related_event_ticker=${encodeURIComponent(event)}&limit=5`);
  const t = j?.milestones?.find((m) => m.start_date)?.start_date;
  return t ? Date.parse(t) / 1000 : null;
}

const marketsOf = (e: RawMarket | null) => ((e?.markets as RawMarket[] | undefined) ?? []);

/** The event as the lister saw it at `t`: each market priced at its mid then, live if it had one. */
function asOf(e: RawMarket | null, paths: Record<string, Point[]>, t: number): KalshiEvent | null {
  if (!e) return null;
  const ev = parseKalshiEvent(e);
  return {
    ...ev,
    markets: ev.markets.map((m) => {
      const mid = valueAt(paths[m.ticker], t);
      return { ...m, mid, bid: null, ask: null, status: mid !== null && mid > 0.01 && mid < 0.99 ? "active" : "closed", result: "" };
    }),
  };
}

export async function buildGame(league: League, raw: RawMarket): Promise<GameData | { skip: string }> {
  const game = parseKalshiEvent(raw);
  const sib = siblings(league, game.eventTicker);
  const [spread, total, props] = [await eventJson(sib.spread), await eventJson(sib.total), await eventJson(sib.props)];
  const occurrence = game.markets.map((m) => m.occurrence).find((x): x is number => x !== null);
  if (!occurrence) return { skip: "no start time" };
  const start = (await startTime(game.eventTicker)) ?? occurrence - GAME_LENGTH;
  const kickoff = start - CLOSE_MARGIN;
  const listed = Math.min(...marketsOf(raw).map((m) => Date.parse(String(m.open_time)) / 1000).filter(Number.isFinite));
  const first = Math.ceil(Math.max(kickoff - HORIZON, listed + 3600) / 3600) * 3600;
  // The lister lists no later than two hours before kickoff.
  const last = kickoff - 2 * 3600;
  if (!(first < last)) return { skip: "listed too late" };
  const end = kickoff + (liveSeconds([game.eventTicker]) ?? 3 * 3600);

  // Hourly paths for every market of every event, from before the earliest listing.
  const paths: Record<string, Point[]> = {};
  for (const e of [raw, spread, total, props]) {
    if (!e) continue;
    const t = String(e.event_ticker);
    Object.assign(paths, await eventPaths(seriesOf(t), t, first - 24 * 3600, end + 3600, 60, marketsOf(e).length));
  }

  // The lister retries every 15 minutes until Kalshi prices enough markets
  // (the spread and total ladders arrive about a day before the game); the
  // pool opens at the first hour its planner succeeds.
  let open = first;
  let plan = null;
  for (; open <= last && !plan; open += plan ? 0 : 3600) {
    plan = planPointsGame(league, asOf(raw, paths, open)!, asOf(spread, paths, open), asOf(total, paths, open), asOf(props, paths, open));
    if (plan) break;
  }
  if (!plan) return { skip: "not enough priced markets before kickoff" };

  const all = new Map([raw, spread, total, props].flatMap((e) => marketsOf(e)).map((m) => [String(m.ticker), m]));
  const legs = [];
  for (const l of plan.legs) {
    const m = all.get(l.ticker)!;
    const result = String(m.result ?? "");
    if (result !== "yes" && result !== "no") return { skip: `leg ${l.ticker} settled "${result}"` };
    const minute = await marketPath(seriesOf(l.ticker), l.ticker, kickoff - 20 * 60, end, 1);
    legs.push({ ticker: l.ticker, label: l.label, result: result as "yes" | "no", hourly: paths[l.ticker] ?? [], minute });
  }
  return {
    league: league.key,
    event: game.eventTicker,
    title: game.title,
    open,
    kickoff,
    end,
    model: plan.model,
    probs: plan.probs,
    valid: plan.valid.toHex(),
    legs,
  };
}

async function main() {
  const from = arg("from", "2026-10-01");
  const to = arg("to", new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  const limit = Number(arg("limit", "0"));
  const leagues = arg("leagues", "NBA,NHL,NFL")
    .split(",")
    .map((k) => LEAGUES.find((l) => l.key === k.trim()))
    .filter((l): l is League => !!l && l.sport === "points");
  const out: GameData[] = [];
  const skipped: Record<string, number> = {};
  for (const league of leagues) {
    let games = await settledGames(league, from, to);
    games.sort((a, b) => String(a.event_ticker).localeCompare(String(b.event_ticker)));
    if (limit) games = games.slice(-limit);
    console.log(`${league.key}: ${games.length} settled games ${from}..${to}`);
    let i = 0;
    const one = async (g: RawMarket) => {
      try {
        const r = await buildGame(league, g);
        const why = "skip" in r ? r.skip.replace(/leg .* settled/, "leg settled") : null;
        if (why) skipped[why] = (skipped[why] ?? 0) + 1;
        else out.push(r as GameData);
      } catch (e) {
        const why = `error: ${(e as Error).message.slice(0, 60)}`;
        skipped[why] = (skipped[why] ?? 0) + 1;
      }
      if (++i % 25 === 0) console.log(`  ${league.key} ${i}/${games.length}, kept ${out.length}, requests ${requests}`);
    };
    // A few games at a time; the request queue keeps the rate polite.
    for (let j = 0; j < games.length; j += 4) await Promise.all(games.slice(j, j + 4).map(one));
  }
  out.sort((a, b) => a.kickoff - b.kickoff);
  mkdirSync(DATA_DIR, { recursive: true });
  const file = join(DATA_DIR, `games-${from}-${to}.json`);
  writeFileSync(file, JSON.stringify({ from, to, fetchedAt: new Date().toISOString(), games: out, skipped }));
  console.log(`kept ${out.length} games, skipped ${JSON.stringify(skipped)}; ${requests} requests; wrote ${file}`);
}

if (process.argv[1]?.endsWith("fetch.ts")) await main();
