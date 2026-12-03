import {
  applyFloor,
  FOOTBALL_PREDICATES,
  fitRates,
  footballJoint,
  gaussianCopulaJoint,
  OutcomeSet,
  toBaseVector,
} from "@predictorial/sdk";
import { fetchMids } from "./kalshi";

export { fetchMarket, fetchMids, parseMarket } from "./kalshi";

/**
 * A cluster spec as the operator writes it. `football` names the match's 1X2
 * and over/under markets, used to fit goal rates; each leg then either maps to
 * a football event (`event`) or brings its own Kalshi ticker as a marginal.
 */
export interface ClusterSpec {
  name: string;
  kickoff: string;
  legs: {
    ticker: string;
    /** DFlow ledger for the leg's Kalshi market (mainnet, or its devnet mirror). */
    ledger: string;
    yesMint: string;
    event?: keyof typeof FOOTBALL_PREDICATES;
  }[];
  football?: { home: string; draw: string; away: string; over25?: string; rho?: number };
  /** Correlation matrix for legs without a football event (copula model). */
  correlation?: number[][];
  pMin?: number;
}

export interface Prior {
  probs: number[];
  valid: OutcomeSet;
  base: bigint[];
  model: "football" | "copula";
  inputs: Record<string, number>;
  rates?: { lh: number; la: number };
}

export function specTickers(spec: ClusterSpec): string[] {
  const t = new Set<string>();
  if (spec.football) {
    const f = spec.football;
    [f.home, f.draw, f.away, f.over25].forEach((x) => x && t.add(x));
  }
  for (const leg of spec.legs) if (!leg.event || !spec.football) t.add(leg.ticker);
  return [...t];
}

/** Builds the prior from prices already fetched (pure, so tests and the keeper can share it). */
export function buildPrior(spec: ClusterSpec, mids: Record<string, number>): Prior {
  const k = spec.legs.length;
  if (k < 1 || k > 8) throw new Error("a cluster has 1 to 8 legs");
  const pMin = spec.pMin ?? 0.001;
  const allFootball = !!spec.football && spec.legs.every((l) => l.event && FOOTBALL_PREDICATES[l.event]);
  if (allFootball) {
    const f = spec.football!;
    const [h, d, a] = [mids[f.home], mids[f.draw], mids[f.away]];
    const s = h + d + a;
    const rates = fitRates(h / s, d / s, a / s, f.over25 ? mids[f.over25] : undefined, f.rho ?? 0);
    const { probs, valid } = footballJoint(
      spec.legs.map((l) => l.event!),
      rates.lh,
      rates.la,
      f.rho ?? 0,
    );
    const floored = applyFloor(probs, valid, pMin);
    return { probs: floored, valid, base: toBaseVector(floored, valid), model: "football", inputs: mids, rates };
  }
  const marginals = spec.legs.map((l) => {
    const p = mids[l.ticker];
    if (p === undefined) throw new Error(`no price for ${l.ticker}`);
    return Math.min(0.99, Math.max(0.01, p));
  });
  const corr = spec.correlation ?? marginals.map((_, i) => marginals.map((_, j) => (i === j ? 1 : 0)));
  const probs = gaussianCopulaJoint(marginals, corr);
  const valid = OutcomeSet.full(1 << k);
  const floored = applyFloor(probs, valid, pMin);
  return { probs: floored, valid, base: toBaseVector(floored, valid), model: "copula", inputs: mids };
}

export async function buildPriorLive(spec: ClusterSpec, fetcher: typeof fetch = fetch): Promise<Prior> {
  return buildPrior(spec, await fetchMids(specTickers(spec), fetcher));
}

export function priorToJson(p: Prior) {
  return {
    model: p.model,
    rates: p.rates,
    inputs: p.inputs,
    valid: p.valid.toHex(),
    probs: p.probs,
    base: p.base.map(String),
  };
}
