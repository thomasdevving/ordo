// Searches pool pricing for the lowest bettor price that still pays LPs.
// Each candidate is scored twice:
//   - against Kalshi's own combos: the real purchases from `combos`, priced on
//     Ordo with the candidate's parameters (cost over fair, by ticket size);
//   - in the back-test: LP return with production flow, with news traders and
//     with every informed trader at once.
//
//   pnpm --filter @predictorial/backtest sweep --cands cands.json --out out.jsonl [--shard 0 --of 1] [--stride 1] [--seeds 1]
import { appendFileSync, readFileSync } from "node:fs";
import type { ClusterParams } from "@predictorial/sdk";
import { learnLift, summarize } from "./analysis";
import { loadPurchases, priceLoaded, priceRow, versusKalshi, type Row } from "./combos";
import type { GameData } from "./game";
import { latestData, SCENARIOS } from "./run";
import { BASE, simulate, type GameResult, type Lift } from "./sim";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};

export interface Candidate {
  name: string;
  params?: Partial<ClusterParams>;
  liveFeeBps?: number;
  vaultFeeBps?: number;
  deposit?: number;
}

export function backtest(games: GameData[], cand: Candidate, keys: string[], seeds: number, lift: Lift | null = null) {
  const out: Record<string, ReturnType<typeof brief> & { rec: ReturnType<typeof recCosts> }> = {};
  for (const key of keys) {
    const sc = SCENARIOS.find((s) => s.key === key)!;
    const results: GameResult[] = [];
    for (let seed = 1; seed <= seeds; seed++)
      for (const g of games)
        results.push(simulate(g, { ...BASE, ...sc.s, deposit: cand.deposit ?? sc.s.deposit ?? BASE.deposit, params: cand.params, liveFeeBps: cand.liveFeeBps, vaultFeeBps: cand.vaultFeeBps, name: key, seed }, lift));
    out[key] = { ...brief(summarize(results)), rec: recCosts(results) };
  }
  return out;
}

/** In-situ recreational cost over fair, by legs (2, 3+) and ticket bucket, before and in play. */
export function recCosts(results: GameResult[]) {
  const acc: Record<string, { paid: number; fair: number; n: number }> = {};
  const add = (key: string, d: { paid: number; fair: number; n: number }) => {
    const a = (acc[key] ??= { paid: 0, fair: 0, n: 0 });
    a.paid += d.paid;
    a.fair += d.fair;
    a.n += d.n;
  };
  for (const r of results)
    for (const [key, d] of Object.entries(r.recDetail)) {
      const [legs, bucket, when] = key.split("|");
      const l = Number(legs) >= 3 ? "3+" : legs;
      add(`${l}|${bucket}`, d);
      add(`${l}|${bucket}|${when}`, d);
      add(`${l}|all`, d);
      add(`${l}|all|${when}`, d);
      add(`all`, d);
    }
  return Object.fromEntries(Object.entries(acc).map(([k, a]) => [k, { cost: a.paid / a.fair - 1, n: a.n }]));
}

function brief(s: ReturnType<typeof summarize>) {
  const t = s.traders;
  return {
    lp: s.lpMean,
    se: s.lpStderr,
    losing: s.losingShare,
    p05: s.lpP05,
    vol: s.volumePerPool,
    recCost: t.recreational.cost,
    recFill: t.recreational.fill,
    recPnl: t.recreational.pnl / s.pools,
    arbPnl: t["kalshi-arb"].pnl / s.pools,
    newsPnl: t.news.pnl / s.pools,
  };
}

async function main() {
  const cands = JSON.parse(readFileSync(arg("cands", ""), "utf8")) as Candidate[];
  const shard = Number(arg("shard", "0"));
  const of = Number(arg("of", "1"));
  const stride = Number(arg("stride", "1"));
  const seeds = Number(arg("seeds", "1"));
  const keys = arg("scenarios", "production,news,everyone").split(",");
  const out = arg("out", "");
  const dataFile = arg("data", latestData());
  const all = (JSON.parse(readFileSync(dataFile, "utf8")) as { games: GameData[] }).games;
  const games = all.filter((_, i) => i % stride === 0);
  // Learned on every game, as the main run does.
  const lift = learnLift(all);
  const { purchases } = await loadPurchases(dataFile, 8);
  for (const [i, cand] of cands.entries()) {
    if (i % of !== shard) continue;
    const t0 = Date.now();
    const rows: Row[] = [];
    for (const { g, m, t } of purchases) {
      const r = priceRow(g, m, t, { deposit: cand.deposit ?? 2_000, params: cand.params, liveFeeBps: cand.liveFeeBps });
      if (r) rows.push(r);
    }
    const loaded = priceLoaded(purchases, { deposit: cand.deposit ?? 2_000, params: cand.params, liveFeeBps: cand.liveFeeBps, vaultFeeBps: cand.vaultFeeBps }, seeds);
    const res = { ...cand, kalshi: versusKalshi(rows), loaded: versusKalshi(loaded), backtest: backtest(games, cand, keys, seeds, lift), secs: (Date.now() - t0) / 1000 };
    appendFileSync(out, JSON.stringify(res) + "\n");
    console.log(`${cand.name}: done in ${res.secs.toFixed(0)}s`);
  }
}

if (process.argv[1]?.endsWith("sweep.ts")) await main();
