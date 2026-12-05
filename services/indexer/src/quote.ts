// Public quotes for any combo in a pool, for apps that route bets to Ordo.
// The numbers come from the SDK's mirror of the program's fill, so a trade
// sent right after gets the same price unless someone else trades first.
import { livePhase, OutcomeSet, quoteTrade, setPrice, statePrices, type Cluster, type LiveMarket, type Quote } from "@predictorial/sdk";

export class QuoteError extends Error {}

const USDC = 1_000_000;

/** "0y,2n" or "0:yes,2:no": leg index and side. */
export function parsePicks(s: string, numLegs: number): Record<number, boolean> {
  const out: Record<number, boolean> = {};
  for (const part of s.split(",").map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d)\s*[:=]?\s*(y|yes|n|no)$/i.exec(part);
    if (!m) throw new QuoteError(`Can't read the pick "${part}". Write picks as leg and side, like 0y,2n.`);
    const leg = Number(m[1]);
    if (leg >= numLegs) throw new QuoteError(`This pool has legs 0 to ${numLegs - 1}.`);
    if (leg in out) throw new QuoteError(`Leg ${leg} is picked twice.`);
    out[leg] = m[2][0].toLowerCase() === "y";
  }
  if (!Object.keys(out).length) throw new QuoteError("Pick at least one leg, like picks=0y,2n.");
  return out;
}

const usd = (v: bigint | number) => Math.round(Number(v)) / USDC;

export interface ComboQuote {
  pool: string;
  phase: string;
  picks: { leg: number; side: "yes" | "no" }[];
  /** Outcome set to pass to the SDK's trade instruction, as hex words. */
  set: string;
  /** Chance the pool gives this combo, 0..1, before the trade. */
  price: number;
  /** Decimal odds before fees. */
  fairOdds: number;
  ok: boolean;
  reason?: string;
  /** USDC in and shares out for the requested stake (fees included). */
  stake: number;
  shares: number;
  /** What the bet returns if the combo lands. */
  payout: number;
  /** Payout over stake, fees included. */
  odds: number;
  fee: number;
  /** What a routing app earns on this bet when it passes its token account. */
  integratorFee: number;
  /** Set when a pool limit cut the bet down: "size", "exposure". */
  clippedBy?: string;
  /**
   * The most this combo takes right now, in USDC. The same for every wallet:
   * it comes from the pool's size and how much it already owes on these
   * outcomes, never from who is betting.
   */
  maxStake: number;
}

function fill(c: Cluster, live: LiveMarket | null, set: OutcomeSet, now: number, req: { stake?: number; shares?: number }, integrator: boolean): Quote {
  return quoteTrade(c, {
    set,
    side: "buy",
    quantity: BigInt(Math.floor(((req.shares ?? req.stake) as number) * USDC)),
    byAmount: req.shares === undefined,
    now,
    live,
    hasIntegrator: integrator,
  });
}

/** Largest stake the pool fills in full now, found by bisection on the pre-fee amount. */
export function maxStake(c: Cluster, live: LiveMarket | null, set: OutcomeSet, now: number): number {
  const big = fill(c, live, set, now, { shares: 1e9 }, false);
  if (!big.ok) return 0;
  // A huge order is clipped to the most the pool sells; that clip is the cap.
  return usd(big.total);
}

export function quoteCombo(address: string, c: Cluster, live: LiveMarket | null, now: number, picks: Record<number, boolean>, req: { stake?: number; shares?: number }, integrator = false): ComboQuote {
  const set = OutcomeSet.combo(c.numLegs, picks, c.valid);
  if (set.isEmpty()) throw new QuoteError("Those picks can't all happen together.");
  if (c.valid.andNot(set).isEmpty()) throw new QuoteError("Those picks cover every outcome, so there's nothing to bet on.");
  const price = setPrice(statePrices(c.base, c.lean, c.valid), set);
  // `stake` is what the bettor pays, fees included; the program takes the amount before fees.
  let q = fill(c, live, set, now, req, integrator);
  if (req.stake !== undefined && q.ok && q.total > 0n && !q.clippedBy) {
    const scaled = fill(c, live, set, now, { stake: (req.stake * req.stake * USDC) / Number(q.total) }, integrator);
    if (scaled.ok) q = scaled;
  }
  const shares = usd(q.shares);
  return {
    pool: address,
    phase: livePhase(c, live, now),
    picks: Object.entries(picks).map(([leg, yes]) => ({ leg: Number(leg), side: yes ? "yes" : "no" })),
    set: set.toHex(),
    price,
    fairOdds: price > 0 ? 1 / price : 0,
    ok: q.ok,
    ...(q.ok ? {} : { reason: q.reason }),
    stake: usd(q.total),
    shares,
    payout: shares,
    odds: q.ok && q.total > 0n ? shares / usd(q.total) : 0,
    fee: usd(q.fee.total),
    integratorFee: usd(q.fee.integrator),
    ...(q.clippedBy ? { clippedBy: q.clippedBy } : {}),
    maxStake: maxStake(c, live, set, now),
  };
}
