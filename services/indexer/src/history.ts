// Price history per pool: the pool's own Yes price for each pick, sampled
// from every market-list rebuild, next to Kalshi's price for the same market
// from its public candlesticks. The pool's prices are only known from the
// moment this indexer started sampling them; Kalshi's go back to the pool's
// first day, so a chart is never empty.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { KALSHI_API, seriesOf } from "@predictorial/sdk";
import { kalshiFetch, staleWhileRevalidate } from "./markets";

/** A new point is kept when any pick moved this much, or after HEARTBEAT seconds. */
const MIN_MOVE = 0.002;
const HEARTBEAT = 30 * 60;
/** Points kept per pool; older ones are thinned past this. */
const MAX_POINTS = 2_000;

export interface Series {
  t: number[];
  /** Yes price per pick at each time, 0..1. */
  p: number[][];
}

export class PriceHistory {
  private series = new Map<string, Series>();
  private dirty = false;

  constructor(private file?: string) {
    if (file && existsSync(file)) {
      try {
        const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, Series>;
        for (const [k, v] of Object.entries(saved)) if (Array.isArray(v.t) && Array.isArray(v.p) && v.t.length === v.p.length) this.series.set(k, v);
      } catch {
        /* a corrupt file only loses history */
      }
    }
  }

  /** Records a sample; returns whether it was kept. */
  record(cluster: string, time: number, prices: number[]): boolean {
    if (!prices.length || prices.some((p) => !Number.isFinite(p))) return false;
    let s = this.series.get(cluster);
    if (!s) {
      s = { t: [], p: [] };
      this.series.set(cluster, s);
    }
    const n = s.t.length;
    if (n) {
      if (time <= s.t[n - 1]) return false;
      const last = s.p[n - 1];
      const moved = last.length !== prices.length || prices.some((p, i) => Math.abs(p - last[i]) >= MIN_MOVE);
      if (!moved && time - s.t[n - 1] < HEARTBEAT) return false;
    }
    s.t.push(time);
    s.p.push(prices.map((p) => Math.round(p * 10_000) / 10_000));
    if (s.t.length > MAX_POINTS) thin(s);
    this.dirty = true;
    return true;
  }

  get(cluster: string): Series | null {
    return this.series.get(cluster) ?? null;
  }

  save() {
    if (!this.file || !this.dirty) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.series)));
    renameSync(tmp, this.file);
    this.dirty = false;
  }
}

/** Drops every other point in the older half, so recent moves keep full detail. */
function thin(s: Series) {
  const half = Math.floor(s.t.length / 2);
  const keep = (i: number) => i >= half || i % 2 === 0;
  s.t = s.t.filter((_, i) => keep(i));
  s.p = s.p.filter((_, i) => keep(i));
}

type Point = [number, number];

/** Mid of Kalshi's closing bid and ask per candle; the last traded price when a side is missing. */
export function candlePoints(json: unknown): Point[] {
  const rows = (json as { candlesticks?: unknown[] })?.candlesticks ?? [];
  const out: Point[] = [];
  for (const r of rows as Record<string, Record<string, string> & number>[]) {
    const t = Number(r.end_period_ts);
    const bid = Number(r.yes_bid?.close_dollars);
    const ask = Number(r.yes_ask?.close_dollars);
    const last = Number(r.price?.close_dollars ?? r.price?.previous_dollars);
    const v = bid > 0 && ask > 0 && ask < 1.0001 ? (bid + ask) / 2 : last;
    if (Number.isFinite(t) && Number.isFinite(v) && v > 0 && v < 1) out.push([t, Math.round(v * 10_000) / 10_000]);
  }
  return out;
}

export function kalshiHistory(fetcher: (url: string) => Promise<Response> = kalshiFetch, clock: () => number = Date.now) {
  const base = process.env.KALSHI_API ?? KALSHI_API;
  // key: ticker|from|to|interval, rounded so callers share entries.
  const candles = staleWhileRevalidate<Point[]>(async (key) => {
    const [ticker, from, to, interval] = key.split("|");
    const url = `${base}/series/${encodeURIComponent(seriesOf(ticker))}/markets/${encodeURIComponent(ticker)}/candlesticks?start_ts=${from}&end_ts=${to}&period_interval=${interval}`;
    const res = await fetcher(url);
    return res.ok ? candlePoints(await res.json()) : null;
  }, 5 * 60_000, clock);

  /**
   * Hourly candles from `from` to `to`, plus minute candles for the last
   * three hours while a game is close to or past kickoff.
   */
  return async (ticker: string, from: number, to: number, kickoff: number): Promise<Point[]> => {
    if (!ticker || to <= from) return [];
    const hour = (t: number) => Math.floor(t / 3600) * 3600;
    const hourly = (await candles(`${ticker}|${hour(from)}|${hour(to) + 3600}|60`)) ?? [];
    const near = to > kickoff - 3600;
    if (!near) return hourly;
    const tail = Math.max(from, to - 3 * 3600);
    const minute = (await candles(`${ticker}|${Math.floor(tail / 60) * 60}|${Math.floor(to / 60) * 60 + 60}|1`)) ?? [];
    if (!minute.length) return hourly;
    return [...hourly.filter(([t]) => t < minute[0][0]), ...minute];
  };
}
