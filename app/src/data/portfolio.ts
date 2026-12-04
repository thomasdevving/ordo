/** Portfolio analytics from a bettor's public record: P&L over time, results by sport, and highlights. */
import type { BetRecord, Bettor } from "./social";

export interface SportRow {
  sport: string;
  bets: number;
  settled: number;
  won: number;
  staked: bigint;
  /** P&L on settled bets. */
  pnl: bigint;
  /** Settled P&L over settled stake, in basis points. */
  roiBps: number | null;
}

export interface Portfolio {
  /** Cumulative P&L after each bet that has a result, in USDC (not base units), oldest first. */
  curve: [number, number][];
  bySport: SportRow[];
  staked: bigint;
  openValue: bigint;
  openStake: bigint;
  /** Average payout multiple on settled bets (shares paid per USDC staked). */
  avgMultiple: number | null;
  best: BetRecord | null;
  worst: BetRecord | null;
  streak: { kind: "won" | "lost"; n: number } | null;
}

const DONE = new Set(["won", "lost", "cashed", "void"]);
const pos = (v: bigint) => (v > 0n ? v : 0n);

export function portfolioOf(b: Pick<Bettor, "bets" | "games">): Portfolio {
  const done = b.bets.filter((x) => DONE.has(x.result)).sort((x, y) => x.lastAt - y.lastAt);
  let run = 0n;
  const curve: [number, number][] = [];
  if (done.length) curve.push([done[0].firstAt || done[0].lastAt, 0]);
  for (const x of done) {
    run += x.pnl;
    curve.push([x.lastAt, Number(run) / 1e6]);
  }

  const by = new Map<string, SportRow>();
  for (const x of b.bets) {
    const sport = b.games[x.cluster]?.category ?? "Other";
    const row = by.get(sport) ?? { sport, bets: 0, settled: 0, won: 0, staked: 0n, pnl: 0n, roiBps: null };
    row.bets++;
    row.staked += pos(x.staked);
    if (DONE.has(x.result) && x.result !== "void") {
      row.settled++;
      row.pnl += x.pnl;
      if (x.result === "won") row.won++;
    }
    by.set(sport, row);
  }
  const bySport = [...by.values()]
    .map((r) => {
      const settledStake = b.bets
        .filter((x) => (b.games[x.cluster]?.category ?? "Other") === r.sport && DONE.has(x.result) && x.result !== "void")
        .reduce((s, x) => s + pos(x.staked), 0n);
      return { ...r, roiBps: settledStake > 0n ? Number((r.pnl * 10_000n) / settledStake) : null };
    })
    .sort((x, y) => (y.staked > x.staked ? 1 : y.staked < x.staked ? -1 : 0));

  const open = b.bets.filter((x) => x.result === "open" || x.result === "pending");
  const settled = done.filter((x) => x.result === "won" || x.result === "lost");
  const multiples = settled.filter((x) => x.staked > 0n).map((x) => Number(x.shares) / Number(x.staked));
  const scored = done.filter((x) => x.result !== "void");
  const best = scored.reduce<BetRecord | null>((m, x) => (x.pnl > 0n && (!m || x.pnl > m.pnl) ? x : m), null);
  const worst = scored.reduce<BetRecord | null>((m, x) => (x.pnl < 0n && (!m || x.pnl < m.pnl) ? x : m), null);

  let streak: Portfolio["streak"] = null;
  for (let i = settled.length - 1; i >= 0; i--) {
    const kind = settled[i].result as "won" | "lost";
    if (!streak) streak = { kind, n: 1 };
    else if (streak.kind === kind) streak.n++;
    else break;
  }

  return {
    curve,
    bySport,
    staked: b.bets.reduce((s, x) => s + pos(x.staked), 0n),
    openValue: open.reduce((s, x) => s + x.value, 0n),
    openStake: open.reduce((s, x) => s + pos(x.staked), 0n),
    avgMultiple: multiples.length ? multiples.reduce((s, m) => s + m, 0) / multiples.length : null,
    best,
    worst,
    streak,
  };
}
