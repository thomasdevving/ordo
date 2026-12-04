// Kalshi market data as the AMM uses it: parsing, leagues, and plain-language
// labels. Pure functions only; fetching lives in the services.

export const KALSHI_API = "https://api.elections.kalshi.com/trade-api/v2";

export interface KalshiMarket {
  ticker: string;
  eventTicker: string;
  title: string;
  yesSubTitle: string;
  floorStrike: number | null;
  capStrike: number | null;
  /** "greater", "between", "less", ... as Kalshi names it. */
  strikeType: string;
  bid: number | null;
  ask: number | null;
  /** Mid of a two-sided book, else the last trade; null when neither is usable. */
  mid: number | null;
  status: string;
  /** "yes", "no", "" while open; anything else means the market was voided. */
  result: string;
  /** Kalshi's expected end of the event (unix seconds). */
  occurrence: number | null;
}

export interface KalshiEvent {
  eventTicker: string;
  seriesTicker: string;
  title: string;
  markets: KalshiMarket[];
}

const num = (v: unknown): number | null => {
  if (typeof v === "string" && v !== "") return Number(v);
  if (typeof v === "number") return v;
  return null;
};
const time = (v: unknown): number | null => (typeof v === "string" && v ? Date.parse(v) / 1000 : null);

export function parseKalshiMarket(json: unknown): KalshiMarket {
  const m = ((json as { market?: unknown }).market ?? json) as Record<string, unknown>;
  const dollars = (k: string) => num(m[`${k}_dollars`]) ?? (typeof m[k] === "number" ? (m[k] as number) / 100 : null);
  const bid = dollars("yes_bid");
  const ask = dollars("yes_ask");
  const last = dollars("last_price");
  const twoSided = bid !== null && ask !== null && bid > 0 && ask < 1 && ask >= bid;
  const mid = twoSided ? (bid + ask) / 2 : last !== null && last > 0 && last < 1 ? last : null;
  return {
    ticker: String(m.ticker ?? ""),
    eventTicker: String(m.event_ticker ?? ""),
    title: String(m.title ?? ""),
    yesSubTitle: String(m.yes_sub_title ?? ""),
    floorStrike: num(m.floor_strike),
    capStrike: num(m.cap_strike),
    strikeType: String(m.strike_type ?? ""),
    bid,
    ask,
    mid,
    status: String(m.status ?? ""),
    result: String(m.result ?? ""),
    occurrence: time(m.occurrence_datetime) ?? time(m.expected_expiration_time),
  };
}

/** Accepts `/events/{t}` responses (markets nested or alongside) and list entries. */
export function parseKalshiEvent(json: unknown): KalshiEvent {
  const j = json as { event?: Record<string, unknown>; markets?: unknown[] };
  const e = (j.event ?? json) as Record<string, unknown>;
  const markets = ((e.markets as unknown[] | undefined) ?? j.markets ?? []).map(parseKalshiMarket);
  return { eventTicker: String(e.event_ticker ?? ""), seriesTicker: String(e.series_ticker ?? ""), title: String(e.title ?? ""), markets };
}

/**
 * Player props a league's pools take: one Kalshi series of "player: N+ stat"
 * ladders. `kind` picks the leg: "line" takes the star's line nearest 50%,
 * "scorer" the likeliest player to score at all. `total` and `margin` are the
 * assumed correlations of the player's output with the game total and with
 * his own team's margin; they shape combos, while each leg's own price stays
 * Kalshi's.
 */
export interface PropSeries {
  series: string;
  kind: "line" | "scorer";
  /** "points", "touchdowns", "goals". */
  noun: string;
  total: number;
  margin: number;
}

export interface League {
  key: string;
  name: string;
  sport: "points" | "soccer";
  game: string;
  total: string;
  spread?: string;
  btts?: string;
  props?: PropSeries;
  /** Typical spread of the final margin and total, used when a ladder is too thin to fit. */
  marginSd?: number;
  totalSd?: number;
}

export const LEAGUES: League[] = [
  {
    key: "NBA",
    name: "NBA",
    sport: "points",
    game: "KXNBAGAME",
    spread: "KXNBASPREAD",
    total: "KXNBATOTAL",
    props: { series: "KXNBAPTS", kind: "line", noun: "points", total: 0.35, margin: 0.15 },
    marginSd: 12,
    totalSd: 18,
  },
  {
    key: "NFL",
    name: "NFL",
    sport: "points",
    game: "KXNFLGAME",
    spread: "KXNFLSPREAD",
    total: "KXNFLTOTAL",
    props: { series: "KXNFLTD", kind: "scorer", noun: "touchdowns", total: 0.35, margin: 0.2 },
    marginSd: 13.5,
    totalSd: 13,
  },
  {
    key: "NHL",
    name: "NHL",
    sport: "points",
    game: "KXNHLGAME",
    spread: "KXNHLSPREAD",
    total: "KXNHLTOTAL",
    props: { series: "KXNHLGOAL", kind: "scorer", noun: "goals", total: 0.4, margin: 0.15 },
    marginSd: 2.3,
    totalSd: 2.2,
  },
  { key: "EPL", name: "Premier League", sport: "soccer", game: "KXEPLGAME", total: "KXEPLTOTAL", btts: "KXEPLBTTS" },
  { key: "UCL", name: "Champions League", sport: "soccer", game: "KXUCLGAME", total: "KXUCLTOTAL", btts: "KXUCLBTTS" },
];

const FUTURES: Record<string, { name: string; label: (team: string) => string }> = {
  KXSB: { name: "NFL", label: (t) => `${t} win the Super Bowl` },
  KXNFLAFCCHAMP: { name: "NFL", label: (t) => `${t} win the AFC` },
  KXNFLNFCCHAMP: { name: "NFL", label: (t) => `${t} win the NFC` },
};

export const seriesOf = (ticker: string) => ticker.split("-")[0];
/** The event a market belongs to: its ticker minus the last segment. */
export const eventOf = (ticker: string) => ticker.slice(0, ticker.lastIndexOf("-"));
/** Shared part of a game's event tickers across series, e.g. "26DEC03WASMIA". */
export const gameKey = (eventTicker: string) => eventTicker.split("-").slice(1).join("-");

export function leagueOf(ticker: string): League | null {
  const s = seriesOf(ticker);
  return LEAGUES.find((l) => [l.game, l.total, l.spread, l.btts, l.props?.series].includes(s)) ?? null;
}

/** The prop series a ticker belongs to, if it is a player prop. */
export function propOf(ticker: string): PropSeries | null {
  const s = seriesOf(ticker);
  return LEAGUES.find((l) => l.props?.series === s)?.props ?? null;
}

/** Crypto price series name their asset: KXSOLD26 -> SOL, KXBTCY -> BTC. */
export function cryptoAsset(ticker: string): string | null {
  return /^KX(BTC|ETH|SOL|XRP|DOGE)/.exec(seriesOf(ticker))?.[1] ?? null;
}

/** Category shown in the app: a league name, the futures' sport, Crypto, or null. */
export function categoryOf(ticker: string): string | null {
  return leagueOf(ticker)?.name ?? FUTURES[seriesOf(ticker)]?.name ?? (cryptoAsset(ticker) ? "Crypto" : null);
}

/** Plain-language YES side of a market, e.g. "Miami win", "Over 219.5 points". */
export function legLabel(m: Pick<KalshiMarket, "ticker" | "title" | "yesSubTitle">): string {
  const s = seriesOf(m.ticker);
  const sub = m.yesSubTitle.trim();
  if (FUTURES[s] && sub) return FUTURES[s].label(sub);
  if (s.endsWith("GAME")) return sub === "Tie" ? "Draw" : `${sub} win`;
  const prop = propOf(m.ticker);
  if (prop) {
    // "Onyeka Okongwu: 15+" -> "Onyeka Okongwu 15+ points"; a 1+ scorer prop reads as "scores".
    const [player, n] = sub.split(/:\s*/);
    if (n === "1+" && prop.noun === "touchdowns") return `${player} scores a touchdown`;
    if (n === "1+" && prop.noun === "goals") return `${player} scores`;
    return `${player} ${n ?? ""} ${prop.noun}`.replace(/\s+/g, " ").trim();
  }
  if (s.endsWith("BTTS")) return "Both teams score";
  if (s.endsWith("TOTAL") && sub.startsWith("Over")) return sub.replace(/ scored$/, "");
  const asset = cryptoAsset(m.ticker);
  if (asset && sub) return asset + " " + (/^\d/.test(sub) ? "$" + sub : sub);
  return sub || m.title;
}
