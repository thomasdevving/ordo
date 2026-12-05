// Runs every scenario over the dataset and writes the report.
//
//   pnpm --filter @predictorial/backtest run [--data data/games-....json] [--seeds 3] [--only name] [--out ../../docs/backtest.md] [--json ../../app/public/backtest.json]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calibration, learnLift, summarize } from "./analysis";
import type { GameData } from "./game";
import { DATA_DIR } from "./kalshi";
import { BASE, simulate, type GameResult, type Scenario } from "./sim";
import { report } from "./report";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};

export const SCENARIOS: { key: string; title: string; note: string; s: Partial<Scenario> }[] = [
  { key: "production", title: "Production settings", note: "What runs today: pools open when the lister would open them, the keeper keeps what the pool quotes on Kalshi's price before and during the game, hedges exposed vaults, and anyone may trade against Kalshi's public price.", s: {} },
  { key: "before", title: "Keeper before 5 December", note: "The keeper as it ran until 5 December: no repricing until 15 minutes before kickoff, and in play it fitted the base alone, so the lean from earlier trades pushed the price past Kalshi.", s: { preGameReprice: false, fitQuoted: false } },
  { key: "retail-only", title: "Recreational bettors only", note: "No informed traders at all: the ceiling.", s: { arb: false } },
  { key: "news", title: "News traders", note: "Some bettors know where Kalshi's price will be three hours later (injury and lineup news before the market has it).", s: { news: true } },
  { key: "correlation", title: "Correlation sharps", note: "Bettors who learned from the other half of the season how these legs really move together, and bet every combo the model misprices.", s: { correlation: true } },
  { key: "latency", title: "Keeper 60 s behind Kalshi", note: "The keeper's price trails Kalshi by a full minute and fast bettors trade on the gap, before and during the game. Production polls every few seconds; this is a stress test.", s: { keeperLag: 60 } },
  { key: "insider", title: "Insiders on 3% of games", note: "On 3% of games someone knows the result two hours before kickoff and buys it until the pool stops selling.", s: { insider: 0.03 } },
  { key: "everyone", title: "All informed traders at once", note: "Kalshi arbitrage, news, correlation sharps, a keeper 60 s behind and insiders on 3% of games, together.", s: { news: true, correlation: true, keeperLag: 60, insider: 0.03 } },
  { key: "everyone-before", title: "All informed traders, keeper before 5 December", note: "The stress case with the old keeper.", s: { news: true, correlation: true, keeperLag: 60, insider: 0.03, preGameReprice: false, fitQuoted: false } },
  { key: "no-hedge", title: "Production without hedging", note: "As production, with the keeper's hedging turned off.", s: { hedge: false } },
  { key: "hedge-early", title: "Hedge from 25% exposure", note: "Production, with the keeper hedging once any outcome owes 25% of the vault's cash instead of 60%. The exposure limit stops bets at 35%, so at 60% hedging almost never starts.", s: { hedgeTriggerBps: 2500 } },
  { key: "deposit-5000", title: "Deeper pools: $5,000 deposit", note: "Production settings with $5,000 of LP money per pool and the same $2,000 of recreational volume.", s: { deposit: 5000 } },
  { key: "vol-500", title: "Low volume: $500 per pool", note: "Production settings with a quarter of the recreational volume.", s: { recVolume: 500 } },
  { key: "vol-1000", title: "Volume: $1,000 per pool", note: "Production settings with half the recreational volume.", s: { recVolume: 1000 } },
  { key: "vol-5000", title: "High volume: $5,000 per pool", note: "Production settings with 2.5 times the recreational volume.", s: { recVolume: 5000 } },
];

export function latestData(): string {
  const files = readdirSync(DATA_DIR).filter((f) => /^games-.*\.json$/.test(f));
  if (!files.length) throw new Error("no dataset: run the fetch first");
  // The widest range wins.
  return join(DATA_DIR, files.sort((a, b) => readFileSync(join(DATA_DIR, b)).length - readFileSync(join(DATA_DIR, a)).length)[0]);
}

async function main() {
  const file = arg("data", "") || latestData();
  const ds = JSON.parse(readFileSync(file, "utf8")) as { from: string; to: string; games: GameData[]; skipped: Record<string, number> };
  const games = ds.games;
  const seeds = Number(arg("seeds", "3"));
  const only = arg("only", "");
  const lift = learnLift(games);
  console.log(`${games.length} games from ${file}`);
  const out = [];
  for (const sc of SCENARIOS.filter((x) => !only || only.split(",").includes(x.key))) {
    const t0 = Date.now();
    const results: GameResult[] = [];
    for (let seed = 1; seed <= seeds; seed++) for (const g of games) results.push(simulate(g, { ...BASE, ...sc.s, name: sc.key, seed }, lift));
    const sum = summarize(results);
    out.push({ ...sc, summary: sum });
    console.log(
      `${sc.key.padEnd(18)} LP ${(sum.lpMean * 100).toFixed(2)}% ±${(sum.lpStderr * 100).toFixed(2)} median ${(sum.lpMedian * 100).toFixed(2)}% losing ${(sum.losingShare * 100).toFixed(0)}% worst ${(sum.lpWorst * 100).toFixed(1)}% vol $${sum.volumePerPool.toFixed(0)} ` +
        Object.entries(sum.traders)
          .filter(([, t]) => t.bets)
          .map(([k, t]) => `${k} ${t.pnl >= 0 ? "+" : ""}${(t.pnl / sum.pools).toFixed(1)}/pool fill ${(t.fill * 100).toFixed(0)}%`)
          .join(", ") +
        ` (${((Date.now() - t0) / 1000).toFixed(0)}s)`,
    );
  }
  const cal = calibration(games);
  const leagues = Object.fromEntries([...new Set(games.map((g) => g.league))].map((l) => [l, games.filter((g) => g.league === l).length]));
  const meta = { from: ds.from, to: ds.to, games: games.length, leagues, skipped: ds.skipped, seeds, ranAt: new Date().toISOString(), base: BASE };
  const md = arg("out", "");
  if (md) writeFileSync(md, report(meta, out, cal));
  const json = arg("json", "");
  if (json) writeFileSync(json, JSON.stringify({ meta, calibration: cal, scenarios: out.map((o) => ({ key: o.key, title: o.title, note: o.note, summary: o.summary })) }));
  console.log(`calibration: Brier joint ${cal.brierJoint.toFixed(4)} vs independent ${cal.brierIndependent.toFixed(4)}; log loss ${cal.logLossJoint.toFixed(4)} vs ${cal.logLossIndependent.toFixed(4)} over ${cal.pairs} pair bets`);
}

if (process.argv[1]?.endsWith("run.ts")) await main();
