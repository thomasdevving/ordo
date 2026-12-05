// Kalshi's public API with a polite request queue and an on-disk cache, so a
// back-test run can be repeated without fetching anything twice.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KALSHI_API } from "@predictorial/sdk";

export const DATA_DIR = join(import.meta.dirname, "..", "data");
const CACHE = join(DATA_DIR, "http");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** At most `concurrency` requests in flight, `gapMs` apart; 429s back off and retry. */
function queue(concurrency = 4, gapMs = 100) {
  let active = 0;
  let last = 0;
  const waiting: (() => void)[] = [];
  const acquire = async () => {
    if (active >= concurrency) await new Promise<void>((r) => waiting.push(r));
    active++;
    const wait = last + gapMs - Date.now();
    last = Math.max(Date.now(), last + gapMs);
    if (wait > 0) await sleep(wait);
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };
  return async (url: string): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      await acquire();
      let res: Response;
      try {
        res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      } catch (e) {
        release();
        if (attempt < 4) {
          await sleep(1_000 * 2 ** attempt);
          continue;
        }
        throw e;
      }
      release();
      if ((res.status === 429 || res.status >= 500) && attempt < 6) {
        await sleep(1_000 * 2 ** attempt);
        continue;
      }
      return res;
    }
  };
}

const polite = queue();
export let requests = 0;

/** GET a Kalshi path as JSON, from the cache when it was fetched before. 404 gives null. */
export async function kalshi<T = unknown>(path: string): Promise<T | null> {
  const url = `${process.env.KALSHI_API ?? KALSHI_API}${path}`;
  const file = join(CACHE, `${createHash("sha1").update(url).digest("hex")}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as T | null;
  requests++;
  const res = await polite(url);
  if (res.status === 404) {
    save(file, null);
    return null;
  }
  if (!res.ok) throw new Error(`kalshi ${path}: HTTP ${res.status}`);
  const json = (await res.json()) as T;
  save(file, json);
  return json;
}

function save(file: string, json: unknown) {
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(file, JSON.stringify(json));
}

/** A point of a price path: unix seconds and the YES mid, 0..1. */
export type Point = [number, number];

type Candle = {
  end_period_ts: number;
  yes_bid?: { close_dollars?: string };
  yes_ask?: { close_dollars?: string };
  price?: { close_dollars?: string; previous_dollars?: string };
};

/** Mid of the closing bid and ask; the last trade when the book is one-sided. */
export function candleMid(c: Candle): number | null {
  const bid = Number(c.yes_bid?.close_dollars);
  const ask = Number(c.yes_ask?.close_dollars);
  if (bid > 0 && ask > 0 && ask < 1 && ask >= bid) return (bid + ask) / 2;
  const last = Number(c.price?.close_dollars ?? c.price?.previous_dollars);
  return Number.isFinite(last) && last > 0 && last < 1 ? last : null;
}

function points(rows: Candle[] | undefined): Point[] {
  const out: Point[] = [];
  for (const c of rows ?? []) {
    const m = candleMid(c);
    if (m !== null && Number.isFinite(c.end_period_ts)) out.push([c.end_period_ts, Math.round(m * 10_000) / 10_000]);
  }
  return out;
}

/** Candles for every market of an event, split into requests under Kalshi's 5,000-candle cap. */
export async function eventPaths(series: string, event: string, from: number, to: number, periodMin: number, markets: number): Promise<Record<string, Point[]>> {
  const step = periodMin * 60;
  const per = Math.max(1, Math.floor(4_800 / Math.max(1, markets))) * step;
  const out: Record<string, Point[]> = {};
  for (let a = Math.floor(from / step) * step; a < to; a += per) {
    const b = Math.min(to, a + per);
    const j = await kalshi<{ market_tickers?: string[]; market_candlesticks?: Candle[][] }>(
      `/series/${series}/events/${event}/candlesticks?start_ts=${a}&end_ts=${b}&period_interval=${periodMin}`,
    );
    (j?.market_tickers ?? []).forEach((t, i) => {
      (out[t] ??= []).push(...points(j?.market_candlesticks?.[i]));
    });
  }
  for (const t of Object.keys(out)) out[t] = dedupe(out[t]);
  return out;
}

/** Minute candles for one market. */
export async function marketPath(series: string, ticker: string, from: number, to: number, periodMin = 1): Promise<Point[]> {
  const step = periodMin * 60;
  const per = 4_800 * step;
  const out: Point[] = [];
  for (let a = Math.floor(from / step) * step; a < to; a += per) {
    const b = Math.min(to, a + per);
    const j = await kalshi<{ candlesticks?: Candle[] }>(`/series/${series}/markets/${ticker}/candlesticks?start_ts=${a}&end_ts=${b}&period_interval=${periodMin}`);
    out.push(...points(j?.candlesticks));
  }
  return dedupe(out);
}

function dedupe(p: Point[]): Point[] {
  const seen = new Map<number, number>();
  for (const [t, v] of p) seen.set(t, v);
  return [...seen.entries()].sort((a, b) => a[0] - b[0]);
}

/** The last value at or before t, or null before the first point. */
export function valueAt(path: Point[] | undefined, t: number): number | null {
  if (!path?.length || path[0][0] > t) return null;
  let lo = 0;
  let hi = path.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (path[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  return path[lo][1];
}
