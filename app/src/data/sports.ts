/**
 * Live scores, plays and team/player stats from the indexer, which reads
 * ESPN's public feed and matches each game to its pool. Crypto pools get spot
 * prices; the NFL title race gets the standings of the teams in it.
 */
import { useFeed } from "./feed";

export type GameState = "pre" | "in" | "post";

export interface TeamLine {
  name: string;
  abbr: string;
  score: string | null;
  home: boolean;
  winner: boolean;
  record: string | null;
  venueRecord: string | null;
  form: { result: "W" | "L" | "D"; score: string; opponent: string }[];
}

export interface ScoreLine {
  espnId: string;
  state: GameState;
  detail: string;
  /** In the order the pool's name lists the teams. */
  teams: [TeamLine, TeamLine];
}

export interface Play {
  text: string;
  clock: string | null;
  period: number | null;
  scoring: boolean;
  team: 0 | 1 | null;
}

type Pair<T> = [T, T];

export interface GameDetail extends ScoreLine {
  kind: "game";
  league: string;
  link: string | null;
  plays: Play[];
  teamStats: { label: string; values: Pair<string> }[];
  leaders: { category: string; players: Pair<{ name: string; value: string } | null> }[];
  players: { team: 0 | 1; labels: string[]; rows: { name: string; stats: string[] }[] }[];
  injuries: { team: 0 | 1; name: string; status: string }[];
  series: string | null;
}

export interface CryptoDetail {
  kind: "crypto";
  spot: { asset: string; price: number }[];
}

export interface StandingsDetail {
  kind: "standings";
  league: string;
  rows: { team: string; conference: string; record: string; pct: string; streak: string; seed: number | null; diff: string }[];
}

export type GameInfo = GameDetail | CryptoDetail | StandingsDetail;

/** Scores for games around today, keyed by pool address. Refreshes every 20 s, faster when something is in play. */
export function useScores(anyLive: boolean) {
  return useFeed<Record<string, ScoreLine>>("/scores", anyLive ? 15_000 : 60_000);
}

/** One pool's game: every 15 s while it's being played, every few minutes otherwise. */
export function useGameInfo(address: string | null, playing: boolean) {
  return useFeed<GameInfo>(address ? `/games/${address}` : null, playing ? 15_000 : 180_000);
}

/** "Q3 4:12", "45'", "Final"; ESPN's pre-game text is replaced by our own kickoff time. */
export function scoreText(s: ScoreLine): string | null {
  return s.state === "pre" ? null : s.detail;
}
