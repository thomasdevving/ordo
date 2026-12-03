import { KALSHI_API, parseKalshiEvent, parseKalshiMarket, type KalshiEvent, type KalshiMarket } from "@predictorial/sdk";

const base = () => process.env.KALSHI_API ?? KALSHI_API;

async function get(path: string, fetcher: typeof fetch): Promise<unknown | null> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetcher(`${base()}${path}`);
    if (res.status === 404) return null;
    if (res.status === 429 && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1_000 * 2 ** attempt));
      continue;
    }
    if (!res.ok) throw new Error(`kalshi ${path}: HTTP ${res.status}`);
    return res.json();
  }
}

export async function openEvents(series: string, fetcher: typeof fetch = fetch): Promise<KalshiEvent[]> {
  const json = (await get(`/events?series_ticker=${series}&status=open&with_nested_markets=true&limit=200`, fetcher)) as { events?: unknown[] } | null;
  return (json?.events ?? []).map(parseKalshiEvent);
}

export async function event(ticker: string, fetcher: typeof fetch = fetch): Promise<KalshiEvent | null> {
  const json = await get(`/events/${encodeURIComponent(ticker)}?with_nested_markets=true`, fetcher);
  return json ? parseKalshiEvent(json) : null;
}

export async function market(ticker: string, fetcher: typeof fetch = fetch): Promise<KalshiMarket | null> {
  const json = await get(`/markets/${encodeURIComponent(ticker)}`, fetcher);
  return json ? parseKalshiMarket(json) : null;
}

/** Official start time of a game from Kalshi's milestones (unix seconds), if listed. */
export async function startTime(eventTicker: string, fetcher: typeof fetch = fetch): Promise<number | null> {
  const json = (await get(`/milestones?related_event_ticker=${encodeURIComponent(eventTicker)}&limit=5`, fetcher)) as {
    milestones?: { start_date?: string }[];
  } | null;
  const t = json?.milestones?.find((m) => m.start_date)?.start_date;
  return t ? Date.parse(t) / 1000 : null;
}
