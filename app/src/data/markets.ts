/**
 * The market list from the indexer's /markets endpoint, plus the wording the
 * sportsbook screens need: team names, short leg labels, odds and game state.
 */
import { fixTeams } from "@predictorial/sdk";
import { useEffect, useState } from "react";
import { INDEXER_URL } from "../config";

export interface MarketLeg {
  ticker: string;
  label: string;
  /** Kalshi-anchored Yes price of this leg in the pool, 0..1. */
  price: number;
}

/** In-play window of a game the keeper took live. */
export interface LiveInfo {
  /** Betting may continue until this unix time. */
  until: number;
  /** Paused while the price catches up with the game. */
  suspended: boolean;
  /** When the keeper last posted a price. */
  freshAt: number;
  maxStale: number;
  /** Extra fee on in-play bets. */
  feeBps: number;
}

export interface Market {
  address: string;
  name: string;
  category: string;
  status: "funding" | "open" | "closed" | "settled" | "voided" | string;
  /** Kickoff, unix seconds; pre-match trading stops here. */
  closeTime: number;
  /** Set once the keeper takes the game live; betting then runs past kickoff. */
  live?: LiveInfo | null;
  legs: MarketLeg[];
  cash: bigint;
  volume: bigint;
  trades: number;
  /** Single-leg tokens the vault bought to cover its exposure, if any. */
  hedge?: MarketHedge;
}

export interface MarketHedge {
  count: number;
  spent: bigint;
  redeemed: bigint;
  held: { leg: number; side: "yes" | "no"; tokens: bigint }[];
}

interface RawMarket extends Omit<Market, "cash" | "volume" | "trades" | "hedge"> {
  cash: string;
  volume: string;
  trades: string;
  hedge?: { count: number; spent: string; redeemed: string; held: { leg: number; side: "yes" | "no"; tokens: string }[] };
}

export const CATEGORIES = ["NBA", "NFL", "NHL", "Premier League", "Champions League", "Crypto"] as const;

const parse = (rows: RawMarket[]): Market[] =>
  rows
    .filter((r) => !isTestPool(r.name))
    .map((r) => ({
      ...r,
      cash: BigInt(r.cash),
      volume: BigInt(r.volume),
      trades: Number(r.trades),
      hedge: r.hedge ? { ...r.hedge, spent: BigInt(r.hedge.spent), redeemed: BigInt(r.hedge.redeemed), held: r.hedge.held.map((h) => ({ ...h, tokens: BigInt(h.tokens) })) } : undefined,
    }));

export async function fetchMarkets(signal?: AbortSignal): Promise<Market[]> {
  const res = await fetch(`${INDEXER_URL}/markets`, { signal });
  if (!res.ok) throw new Error(`Markets are unavailable right now (HTTP ${res.status}).`);
  const rows = (await res.json()) as RawMarket[];
  saveMarkets(rows);
  return parse(rows);
}

// The last list this browser saw, shown at once on the next visit while a
// fresh one loads. Only a convenience: any storage failure just skips it.
const CACHE_KEY = "ordo.markets.v1";
/** Older than this, the saved list is ignored. */
export const MARKETS_CACHE_MAX_AGE_S = 24 * 3600;

function saveMarkets(rows: RawMarket[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Math.floor(Date.now() / 1000), rows }));
  } catch {
    /* storage full or blocked */
  }
}

/** The saved list, when there is one younger than a day. */
export function cachedMarkets(now = Math.floor(Date.now() / 1000)): Market[] | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { at: number; rows: RawMarket[] };
    if (!Array.isArray(saved.rows) || now - saved.at > MARKETS_CACHE_MAX_AGE_S) return null;
    return parse(saved.rows);
  } catch {
    return null;
  }
}

/** Throwaway pools the devnet test scripts open; they stay reachable by address but off the board. */
export const isTestPool = (name: string) => /^(RECEIPT|[A-Z]*TEST|E2E|LIFECYCLE)-\d+$/.test(name);

export interface MarketsState {
  markets: Market[] | null;
  error: string | null;
  reload: () => void;
}

/** Markets, shown from the last visit at once, then refreshed every 30 s while the page is open. */
export function useMarkets(): MarketsState {
  const [markets, setMarkets] = useState<Market[] | null>(() => cachedMarkets());
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    fetchMarkets(ctl.signal)
      .then((m) => {
        setMarkets(m);
        setError(null);
      })
      .catch((e) => !ctl.signal.aborted && setError(e instanceof Error ? e.message : String(e)));
    const t = window.setTimeout(() => setTick((n) => n + 1), 30_000);
    return () => {
      ctl.abort();
      window.clearTimeout(t);
    };
  }, [tick]);
  return { markets, error, reload: () => setTick((n) => n + 1) };
}

/** Re-render every `ms` so countdowns and in-play states stay current. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

// ---- game state ------------------------------------------------------------------

export type Phase = "upcoming" | "inplay" | "final" | "void" | "funding";

export function phaseOf(m: Market, now: number): Phase {
  if (m.status === "settled") return "final";
  if (m.status === "voided") return "void";
  if (m.status === "funding") return "funding";
  return now >= m.closeTime ? "inplay" : "upcoming";
}

/** In play with the live window still running (bets may be paused for a moment). */
export const liveOpen = (m: Market, now: number) => m.status === "open" && !!m.live && now >= m.closeTime && now < m.live.until;

/** Taking bets now: before kickoff, or in play on a live game. */
export const canBet = (m: Market, now: number) => phaseOf(m, now) === "upcoming" || liveOpen(m, now);

/** Before kickoff. */
export const isUpcoming = (m: Market, now: number) => phaseOf(m, now) === "upcoming";

/** "18m", "2h 05m", or a weekday and time for later kickoffs. */
export function kickoffText(closeTime: number, now: number): string {
  const s = closeTime - now;
  if (s <= 0) return "Started";
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 12 * 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  const d = new Date(closeTime * 1000);
  const days = Math.floor(s / 86400);
  if (days > 6) return d.toLocaleDateString("en-GB", { month: "short", day: "numeric" });
  return d.toLocaleString("en-GB", { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** "21:30" in the viewer's time zone. */
export function clockTime(t: number): string {
  return new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function kickoffClock(closeTime: number): string {
  return new Date(closeTime * 1000).toLocaleString("en-GB", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// ---- wording -----------------------------------------------------------------------

export function displayName(m: Market): string {
  return fixTeams(m.name, m.category);
}

/** The two sides of a game, or null for futures and price markets. */
export function teamsOf(m: Market): [string, string] | null {
  const parts = displayName(m).split(/ vs\.? | at /);
  return parts.length === 2 && !m.name.includes(" + ") ? [parts[0].trim(), parts[1].trim()] : null;
}

export function legLabel(m: Market, i: number): string {
  return fixTeams(m.legs[i].label, m.category);
}

export { fixTeams, noLabel } from "@predictorial/sdk";

/** Team code from a Kalshi ticker's last segment: "KXNHLSPREAD-26DEC03CHINSH-NSH2" → "NSH". */
function codeOf(ticker: string): string | null {
  const last = ticker.split("-").pop() ?? "";
  const code = /^([A-Z]{2,4})\d*$/.exec(last)?.[1];
  return code ?? null;
}

/** Compact label for odds buttons on a card: "Nashville", "NSH −1.5", "Over 5.5", "BUF · SB". */
export function shortLabel(label: string, ticker = ""): string {
  const code = codeOf(ticker);
  const wins = /^(.*) wins by over ([\d.]+)/.exec(label);
  if (wins) return `${code ?? wins[1]} −${wins[2]}`;
  const over = /^Over ([\d.,]+)/.exec(label);
  if (over) return `Over ${over[1]}`;
  if (label === "Both teams score") return "Both score";
  const sb = /^(.*) win the Super Bowl$/.exec(label);
  if (sb) return `${code ?? sb[1]} SB`;
  const conf = /^(.*) win the (AFC|NFC)$/.exec(label);
  if (conf) return `${code ?? conf[1]} ${conf[2]}`;
  return label.replace(/ win$/, "");
}

/** Decimal odds from a probability, the way a sportsbook shows them. */
export function odds(p: number): string {
  if (!(p > 0)) return "–";
  const o = 1 / p;
  return o >= 100 ? o.toFixed(0) : o.toFixed(2);
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Every word of the query appears in the game's name, league, picks, or `extra` (full team names from the scores feed). */
export function matchesQuery(m: Market, q: string, extra: string[] = []): boolean {
  const t = fold(q.trim());
  if (!t) return true;
  const hay = fold([displayName(m), m.name, m.category, ...m.legs.map((_, i) => legLabel(m, i)), ...extra].join(" "));
  return t.split(/\s+/).every((w) => hay.includes(w));
}
