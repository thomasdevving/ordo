import { ClusterStatus, clampBaseMove, RESOLVE_GRACE_SECONDS, tradingEnd, type Cluster, type LegOutcome, type LiveMarket } from "@predictorial/sdk";

export type Action =
  | { kind: "close" }
  | { kind: "resolve"; reason: "settled" | "unexpected" | "timeout" }
  | { kind: "void"; reason: "never-opened" | "timeout" }
  | { kind: "wait"; why: string };

/**
 * What the crank should do with a cluster right now. Mirrors the program's
 * checks so the keeper never sends a transaction that is bound to fail.
 * `ledgers` holds the legs' current outcomes, or null if not fetched; `live`
 * is the cluster's live account when it went live (trading runs to its end).
 */
export function decide(c: Cluster, now: number, ledgers: LegOutcome[] | null, live: LiveMarket | null = null): Action {
  const pastClose = now >= c.closeTime;
  const pastGrace = now >= c.closeTime + RESOLVE_GRACE_SECONDS;
  switch (c.status) {
    case ClusterStatus.Funding:
      return pastClose ? { kind: "void", reason: "never-opened" } : { kind: "wait", why: "funding" };
    case ClusterStatus.Open:
      if (c.live && !live) return { kind: "wait", why: "live account not loaded" };
      if (now < tradingEnd(c, live)) return { kind: "wait", why: pastClose ? "in play" : "trading" };
      return { kind: "close" };
    case ClusterStatus.Closed: {
      if (!ledgers) return { kind: "wait", why: "ledgers not read" };
      if (ledgers.some((o) => o === "unexpected")) return { kind: "resolve", reason: "unexpected" };
      if (ledgers.every((o) => o === "yes" || o === "no")) return { kind: "resolve", reason: "settled" };
      if (pastGrace) return { kind: "resolve", reason: "timeout" };
      return { kind: "wait", why: "legs pending" };
    }
    default:
      return { kind: "wait", why: "final" };
  }
}

/**
 * Next base vector toward `target`, or null when the move is too small to be
 * worth a transaction. `minMoveBps` is the largest per-state relative change
 * below which the keeper leaves the book alone.
 */
export function nextBase(c: Cluster, target: bigint[], minMoveBps = 50): bigint[] | null {
  const n = c.numStates;
  const current = c.base.slice(0, n);
  // Prices only depend on ratios, so match the current total first; that keeps
  // the clipped move as small as possible.
  const have = current.reduce((a, b) => a + b, 0n);
  const want = target.slice(0, n).reduce((a, b) => a + b, 0n);
  const scaled = target.slice(0, n).map((t) => (want === 0n ? t : (t * have) / want));
  const step = clampBaseMove(current, scaled, c.params.maxBaseMoveBps);
  let biggest = 0;
  for (let w = 0; w < n; w++) {
    if (current[w] === 0n) continue;
    const rel = Number(((step[w] - current[w]) * 10_000n) / current[w]);
    biggest = Math.max(biggest, Math.abs(rel));
  }
  return biggest >= minMoveBps ? step : null;
}
