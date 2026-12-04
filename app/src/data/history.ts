/** Price history for one pool: the pool's own Yes prices per pick, and Kalshi's for the same markets. */
import { useFeed } from "./feed";

export type Point = [time: number, price: number];

export interface LegHistory {
  ticker: string;
  label: string;
  pool: Point[];
  kalshi: Point[];
}

export interface PoolHistory {
  from: number;
  to: number;
  closeTime: number;
  legs: LegHistory[];
}

export function usePriceHistory(address: string | null, live: boolean) {
  return useFeed<PoolHistory>(address ? `/clusters/${address}/history` : null, live ? 30_000 : 300_000);
}

/** The points of a series within [from, to], plus the last point before `from` so the line starts at the edge. */
export function clip(points: Point[], from: number, to: number): Point[] {
  const out: Point[] = [];
  let before: Point | null = null;
  for (const p of points) {
    if (p[0] < from) before = p;
    else if (p[0] <= to) out.push(p);
  }
  return before ? [[from, before[1]], ...out] : out;
}
