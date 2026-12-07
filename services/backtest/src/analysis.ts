// Pure statistics over the dataset and simulation results.
import { OutcomeSet } from "@predictorial/sdk";
import { realizedState, type GameData } from "./game";
import type { GameResult, Lift, TraderKind } from "./sim";

/** Leg kinds in order, e.g. "WCOO": win, cover, over, higher over. */
export function signature(g: GameData): string {
  return g.legs.map((l) => (/wins by over/.test(l.label) ? "C" : /win$/.test(l.label) ? "W" : /^Over/.test(l.label) ? "O" : "P")).join("");
}

/**
 * Realized over predicted frequency per state, learned on one half of the
 * games and applied to the other, by league and leg layout. A trader using it
 * knows how these legs really move together, as far as past games can tell.
 */
export function learnLift(games: GameData[]): Lift {
  const groups = new Map<string, { odd: { seen: number[]; expected: number[] }; even: { seen: number[]; expected: number[] } }>();
  games.forEach((g, i) => {
    const key = `${g.league}:${signature(g)}`;
    const n = g.probs.length;
    const grp = groups.get(key) ?? { odd: { seen: Array(n).fill(0), expected: Array(n).fill(0) }, even: { seen: Array(n).fill(0), expected: Array(n).fill(0) } };
    groups.set(key, grp);
    const half = i % 2 ? grp.odd : grp.even;
    half.seen[realizedState(g)]++;
    g.probs.forEach((p, w) => (half.expected[w] += p));
  });
  const index = new Map(games.map((g, i) => [g.event, i]));
  return (g) => {
    const grp = groups.get(`${g.league}:${signature(g)}`);
    const i = index.get(g.event);
    if (!grp || i === undefined) return null;
    // Learn from the other half only.
    const train = i % 2 ? grp.even : grp.odd;
    // Shrink toward 1 (the model) where few games say otherwise.
    const m = 3;
    return train.seen.map((s, w) => (s + m) / (train.expected[w] + m));
  };
}

export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const mean = (a: number[]) => (a.length ? sum(a) / a.length : 0);
export function stderr(a: number[]) {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1) / a.length);
}
export function quantile(a: number[], q: number) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
}

/**
 * How well the opening tables priced combos: every pair of legs, both sides
 * each, scored against what happened, next to multiplying the single-leg
 * prices (what a book that ignores correlation would charge).
 */
export function calibration(games: GameData[]) {
  let brierJoint = 0;
  let brierIndep = 0;
  let llJoint = 0;
  let llIndep = 0;
  let n = 0;
  const buckets = Array.from({ length: 10 }, () => ({ predicted: 0, happened: 0, count: 0 }));
  for (const g of games) {
    const k = g.legs.length;
    const valid = OutcomeSet.fromHex(g.valid);
    const w = realizedState(g);
    const marg = Array.from({ length: k }, (_, i) => sum(g.probs.filter((_, s) => (s >> i) & 1)));
    for (let a = 0; a < k; a++)
      for (let b = a + 1; b < k; b++)
        for (let sa = 0; sa < 2; sa++)
          for (let sb = 0; sb < 2; sb++) {
            const set = OutcomeSet.combo(k, { [a]: sa === 1, [b]: sb === 1 }, valid);
            const pj = Math.min(0.999, Math.max(0.001, sum(g.probs.filter((_, s) => set.contains(s)))));
            const pi = Math.min(0.999, Math.max(0.001, (sa ? marg[a] : 1 - marg[a]) * (sb ? marg[b] : 1 - marg[b])));
            const y = set.contains(w) ? 1 : 0;
            brierJoint += (pj - y) ** 2;
            brierIndep += (pi - y) ** 2;
            llJoint -= y ? Math.log(pj) : Math.log(1 - pj);
            llIndep -= y ? Math.log(pi) : Math.log(1 - pi);
            const bk = buckets[Math.min(9, Math.floor(pj * 10))];
            bk.predicted += pj;
            bk.happened += y;
            bk.count++;
            n++;
          }
  }
  return {
    pairs: n,
    brierJoint: brierJoint / n,
    brierIndependent: brierIndep / n,
    logLossJoint: llJoint / n,
    logLossIndependent: llIndep / n,
    buckets: buckets.map((b) => ({ predicted: b.count ? b.predicted / b.count : 0, happened: b.count ? b.happened / b.count : 0, count: b.count })),
  };
}

export const KINDS: TraderKind[] = ["recreational", "kalshi-arb", "news", "correlation", "insider"];

export function summarize(results: GameResult[]) {
  const r = results.map((x) => x.lpReturn);
  const traders = Object.fromEntries(
    KINDS.map((k) => {
      const b = results.map((x) => x.traders[k]);
      const paid = sum(b.map((x) => x.paid));
      const payout = sum(b.map((x) => x.payout));
      const bets = sum(b.map((x) => x.bets));
      const clipped: Record<string, number> = {};
      for (const x of b) for (const [why, n] of Object.entries(x.clipped)) clipped[why] = (clipped[why] ?? 0) + n;
      const fair = sum(b.map((x) => x.fair ?? 0));
      return [k, { bets, paid, payout, pnl: payout - paid, roi: paid ? (payout - paid) / paid : 0, cost: fair ? paid / fair - 1 : 0, fill: sum(b.map((x) => x.asked)) ? sum(b.map((x) => x.filled)) / sum(b.map((x) => x.asked)) : 0, clipped }];
    }),
  );
  return {
    pools: results.length,
    lpMean: mean(r),
    lpStderr: stderr(r),
    lpMedian: quantile(r, 0.5),
    lpP05: quantile(r, 0.05),
    lpWorst: Math.min(...r),
    lpBest: Math.max(...r),
    losingShare: r.filter((x) => x < 0).length / r.length,
    lpPnlPerPool: mean(results.map((x) => x.lpPnl)),
    volumePerPool: mean(results.map((x) => x.volume)),
    protocolPerPool: mean(results.map((x) => x.protocolFees)),
    hedgesPerPool: mean(results.map((x) => x.hedges)),
    hedgeSpendPerPool: mean(results.map((x) => x.hedgeSpend)),
    peakExposure: mean(results.map((x) => x.peakExposure)),
    pausedShare: sum(results.map((x) => x.pausedMinutes)) / Math.max(1, sum(results.map((x) => x.inPlayMinutes))),
    byLeague: Object.fromEntries(
      [...new Set(results.map((x) => x.league))].map((l) => {
        const rr = results.filter((x) => x.league === l).map((x) => x.lpReturn);
        return [l, { pools: rr.length, lpMean: mean(rr), lpStderr: stderr(rr), losingShare: rr.filter((x) => x < 0).length / rr.length }];
      }),
    ),
    traders,
  };
}
