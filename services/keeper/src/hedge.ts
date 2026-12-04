import { exchangeAsk, planHedge, type Cluster, type ExchangeMarket, type HedgeBook, type HedgePlan, type LegOutcome, type Side } from "@predictorial/sdk";

// When the vault's exposure piles up on one outcome, the keeper buys that
// outcome's single-leg tokens to cover it. The exchange is quoted at Kalshi's
// mid plus a spread in the same transaction as the buy, so the price paid is
// the price planned. The program refuses any hedge that doesn't lower the
// vault's worst case, so a bad plan costs a failed transaction, never money.

export const HEDGE_DEFAULTS = {
  /** Added to the side bought, millionths (1.5¢). */
  spread: 15_000,
  /** Start hedging once the largest liability reaches this share of cash. */
  triggerBps: 6_000,
  /** Per hedge: at most this much USDC, and at most this share of cash. */
  maxSpend: 25_000_000n,
  cashShareBps: 200,
  /** Skip hedges smaller than this (fees and rent aren't worth it). */
  minSpend: 500_000n,
  /** Seconds a quote stays good on the exchange. */
  maxStale: 300,
  /** Seconds between hedges on one cluster. */
  every: 300,
} as const;

/** Kalshi mid (0..1) as the exchange's YES price in millionths, kept inside (0, 1). */
export function yesPpm(mid: number): number {
  return Math.min(999_000, Math.max(1_000, Math.round(mid * 1_000_000)));
}

/** Largest valid liability reaches the trigger share of cash. Cheap check before fetching quotes. */
export function exposed(c: Pick<Cluster, "liability" | "valid" | "numStates" | "cash">, triggerBps: number = HEDGE_DEFAULTS.triggerBps): boolean {
  let m = 0n;
  for (let w = 0; w < c.numStates; w++) if (c.valid.contains(w) && c.liability[w] > m) m = c.liability[w];
  return m > 0n && m * 10_000n >= c.cash * BigInt(triggerBps);
}

export interface VaultHedge extends HedgePlan {
  yesPrice: number;
  spread: number;
}

/**
 * The program refuses cover that costs more than the pool's own price for that
 * side plus 5¢. Stay a little inside that so rounding never trips it.
 */
export const POOL_PRICE_MARGIN = 0.045;

/**
 * The hedge to place on a cluster given each leg's Kalshi mid (null: no usable
 * price) and the pool's own YES price for each leg.
 */
export function planVaultHedge(
  c: Pick<Cluster, "liability" | "valid" | "numStates" | "numLegs" | "cash">,
  mids: (number | null)[],
  poolYes: number[],
  o: { spread: number; triggerBps: number; maxSpend: bigint; cashShareBps: number; minSpend: bigint } = HEDGE_DEFAULTS,
): VaultHedge | null {
  const share = (c.cash * BigInt(o.cashShareBps)) / 10_000n;
  const maxSpend = share < o.maxSpend ? share : o.maxSpend;
  const asks = (leg: number, side: Side) => {
    const mid = mids[leg];
    const pool = poolYes[leg];
    if (mid === null || mid === undefined || pool === undefined || !Number.isFinite(pool)) return null;
    const ask = exchangeAsk({ yesPrice: yesPpm(mid), spread: o.spread }, side);
    const poolSide = side === "yes" ? pool : 1 - pool;
    return Number(ask) / 1_000_000 > poolSide + POOL_PRICE_MARGIN ? null : ask;
  };
  const plan = planHedge(c, asks, { triggerBps: o.triggerBps, maxSpend, minSpend: o.minSpend });
  return plan ? { ...plan, yesPrice: yesPpm(mids[plan.leg]!), spread: o.spread } : null;
}

/** USDC the relayer must add so the reserve still covers every token after this buy. */
export function reserveTopUp(market: Pick<ExchangeMarket, "soldYes" | "soldNo"> | null, reserve: bigint, h: Pick<HedgePlan, "side" | "tokens" | "usdcIn">): bigint {
  const yes = (market?.soldYes ?? 0n) + (h.side === "yes" ? h.tokens : 0n);
  const no = (market?.soldNo ?? 0n) + (h.side === "no" ? h.tokens : 0n);
  const need = (yes > no ? yes : no) - reserve - h.usdcIn;
  return need > 0n ? need : 0n;
}

/** Hedges whose leg has settled and can be redeemed now. */
export function redeemable(book: Pick<HedgeBook, "yes" | "no">, outcomes: LegOutcome[]): { leg: number; side: Side }[] {
  const out: { leg: number; side: Side }[] = [];
  outcomes.forEach((o, leg) => {
    if (o === "pending") return;
    if (book.yes[leg] > 0n) out.push({ leg, side: "yes" });
    if (book.no[leg] > 0n) out.push({ leg, side: "no" });
  });
  return out;
}
