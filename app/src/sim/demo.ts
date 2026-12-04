import {
  applyFloor,
  DEFAULT_PARAMS,
  FOOTBALL_PREDICATES,
  fitRates,
  openingLiquidity,
  OutcomeSet,
  scoreGrid,
  toBaseVector,
  USDC,
  type Cluster,
} from "@predictorial/sdk";
import type { Address, LegInfo, Sim } from "./engine";
import { YOU } from "./engine";

export const DEMO_CLUSTER = "DemoC1usterWo1vesArsena1111111111111111111" as Address;
const PLACEHOLDER = "11111111111111111111111111111111" as Address;

export const KICKOFF = Date.UTC(2026, 11, 6, 15, 0, 0) / 1000;
export const OPEN_HOURS = 72;

/** Bookmaker-style marginals the prior is fitted to. */
export const MATCH = {
  home: "Wolves",
  away: "Arsenal",
  pHome: 0.18,
  pDraw: 0.22,
  pAway: 0.6,
  pOver25: 0.55,
  /** Share of Arsenal's goals scored by Saka. */
  sakaShare: 0.24,
};

export const DEMO_LEGS: LegInfo[] = [
  { name: "Arsenal win", short: "ARS", ticker: "EPL-WOLARS-ARS", yesLabel: "Arsenal win", noLabel: "Arsenal don't win" },
  { name: "Over 2.5 goals", short: "O2.5", ticker: "EPL-WOLARS-O25", yesLabel: "Over 2.5", noLabel: "Under 2.5" },
  { name: "Both teams score", short: "BTTS", ticker: "EPL-WOLARS-BTTS", yesLabel: "Both score", noLabel: "Not both score" },
  { name: "Saka scores", short: "Saka", ticker: "EPL-WOLARS-SAKA", yesLabel: "Saka scores", noLabel: "No Saka goal" },
];

/** Football legs the SDK knows; the last leg is a player prop handled below. */
export const MATCH_LEGS = ["AWAY", "OVER25", "BTTS"];

/**
 * Joint distribution over the four legs. The match legs come from the
 * Poisson score grid; Saka's goal is a thinning of Arsenal's goals, so it
 * is correlated with the other legs and impossible without an Arsenal goal.
 */
export function demoPrior(): { probs: number[]; valid: OutcomeSet; lh: number; la: number } {
  const { lh, la } = fitRates(MATCH.pHome, MATCH.pDraw, MATCH.pAway, MATCH.pOver25);
  const grid = scoreGrid(lh, la);
  const k = MATCH_LEGS.length + 1;
  const probs = new Array<number>(1 << k).fill(0);
  const reachable = new Set<number>();
  grid.forEach((row, h) =>
    row.forEach((p, a) => {
      let w = 0;
      MATCH_LEGS.forEach((leg, i) => {
        if (FOOTBALL_PREDICATES[leg](h, a)) w |= 1 << i;
      });
      const pSaka = 1 - (1 - MATCH.sakaShare) ** a;
      const sakaBit = 1 << MATCH_LEGS.length;
      probs[w] += p * (1 - pSaka);
      reachable.add(w);
      if (a > 0) {
        probs[w | sakaBit] += p * pSaka;
        reachable.add(w | sakaBit);
      }
    }),
  );
  return { probs, valid: OutcomeSet.fromStates(reachable), lh, la };
}

export function clusterFromPrior(probs: number[], valid: OutcomeSet, numLegs: number, deposit: bigint, openTime: number, closeTime: number): Cluster {
  const params = { ...DEFAULT_PARAMS };
  const floored = applyFloor(probs, valid, params.pMinPpm / 1_000_000);
  const base = toBaseVector(floored, valid);
  const n = 1 << numLegs;
  const b0 = BigInt(Math.floor(openingLiquidity(Number(deposit), params.depthMult, params.pMinPpm)));
  return {
    creator: PLACEHOLDER,
    keeper: PLACEHOLDER,
    mint: PLACEHOLDER,
    vault: PLACEHOLDER,
    legs: Array.from({ length: numLegs }, () => PLACEHOLDER),
    id: 1n,
    valid,
    base,
    liability: new Array<bigint>(n).fill(0n),
    lean: new Array<bigint>(n).fill(0n),
    b0,
    openTime,
    closeTime,
    resolvedAt: 0,
    cash: deposit,
    protocolFees: 0n,
    integratorFees: 0n,
    totalLpShares: deposit,
    lpSharesOutstanding: deposit,
    lpPayoutPool: 0n,
    refundLiability: 0n,
    refundPool: 0n,
    reserved: 0n,
    volume: 0n,
    tradeCount: 0n,
    params,
    realizedState: 0,
    numLegs,
    numStates: n,
    status: 1,
    statusName: "open",
    voidReason: 0,
    live: false,
  };
}

export const DEMO_DEPOSIT = 5_000n * USDC;
export const DEMO_WALLET = 1_000n * USDC;

export function createDemoSim(deposit: bigint = DEMO_DEPOSIT): Sim {
  const { probs, valid } = demoPrior();
  const closeTime = KICKOFF;
  const openTime = KICKOFF - OPEN_HOURS * 3600;
  const cluster = clusterFromPrior(probs, valid, DEMO_LEGS.length, deposit, openTime, closeTime);
  return {
    address: DEMO_CLUSTER,
    title: `${MATCH.home} vs ${MATCH.away}`,
    subtitle: "Premier League · simulated cluster",
    source: "sim",
    legs: DEMO_LEGS,
    cluster,
    now: KICKOFF - 48 * 3600,
    positions: [],
    wallets: { [YOU]: DEMO_WALLET },
    vaultFees: 0n,
    lpDeposit: deposit,
    settlement: null,
    trades: [],
  };
}
