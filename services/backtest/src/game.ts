import type { Point } from "./kalshi";

/** One real game: the pool the lister would have opened, and what Kalshi did next. */
export interface GameData {
  league: string;
  event: string;
  title: string;
  /** When the lister would have opened the pool (unix seconds). */
  open: number;
  /** Pool close: the official start minus five minutes. */
  kickoff: number;
  /** End of the in-play window. */
  end: number;
  model: string;
  /** The opening joint table the lister built from Kalshi's prices at `open`. */
  probs: number[];
  /** Valid states, OutcomeSet hex. */
  valid: string;
  legs: {
    ticker: string;
    label: string;
    result: "yes" | "no";
    /** Kalshi YES mid by the hour. */
    hourly: Point[];
    /** Kalshi YES mid by the minute, from 20 minutes before kickoff to the end of play. */
    minute: Point[];
  }[];
}

/** The state that happened: bit i set when leg i settled YES. */
export function realizedState(g: GameData): number {
  return g.legs.reduce((w, l, i) => (l.result === "yes" ? w | (1 << i) : w), 0);
}
