// Kalshi public market data. Prices come back in cents (yes_bid) and, on newer
// responses, as dollar strings (yes_bid_dollars); both are handled.

export const KALSHI_API = process.env.KALSHI_API ?? "https://api.elections.kalshi.com/trade-api/v2";

export interface MarketQuote {
  ticker: string;
  bid: number | null;
  ask: number | null;
  last: number | null;
  /** Probability used for the prior: mid if the book is two-sided, else last trade. */
  mid: number | null;
  closeTime: number | null;
  status: string;
}

function price(m: Record<string, unknown>, key: string): number | null {
  const dollars = m[`${key}_dollars`];
  if (typeof dollars === "string" && dollars !== "") return Number(dollars);
  const cents = m[key];
  if (typeof cents === "number") return cents / 100;
  return null;
}

export function parseMarket(json: unknown): MarketQuote {
  const m = ((json as { market?: unknown }).market ?? json) as Record<string, unknown>;
  const bid = price(m, "yes_bid");
  const ask = price(m, "yes_ask");
  const last = price(m, "last_price");
  // An empty side shows up as 0 bid or 1.00 ask.
  const twoSided = bid !== null && ask !== null && bid > 0 && ask < 1 && ask >= bid;
  const mid = twoSided ? (bid + ask) / 2 : last !== null && last > 0 && last < 1 ? last : null;
  const close = typeof m.close_time === "string" ? Date.parse(m.close_time) / 1000 : null;
  return { ticker: String(m.ticker ?? ""), bid, ask, last, mid, closeTime: close, status: String(m.status ?? "") };
}

export async function fetchMarket(ticker: string, fetcher: typeof fetch = fetch): Promise<MarketQuote> {
  const res = await fetcher(`${KALSHI_API}/markets/${encodeURIComponent(ticker)}`);
  if (!res.ok) throw new Error(`kalshi ${ticker}: HTTP ${res.status}`);
  return parseMarket(await res.json());
}

export async function fetchMids(tickers: string[], fetcher: typeof fetch = fetch): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of tickers) {
    const q = await fetchMarket(t, fetcher);
    if (q.mid === null) throw new Error(`kalshi ${t}: no usable price`);
    out[t] = q.mid;
  }
  return out;
}
