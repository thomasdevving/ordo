// The back-test report as markdown. Numbers only; conclusions live in docs/proof.md.
import type { calibration, summarize } from "./analysis";

type Summary = ReturnType<typeof summarize>;
type Cal = ReturnType<typeof calibration>;
interface Meta {
  from: string;
  to: string;
  games: number;
  leagues: Record<string, number>;
  skipped: Record<string, number>;
  seeds: number;
  ranAt: string;
}
interface Row {
  key: string;
  title: string;
  note: string;
  summary: Summary;
}

const pct = (v: number, d = 2) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(d)}%`;
const usd = (v: number) => `${v < 0 ? "−" : v > 0 ? "+" : ""}$${Math.abs(v).toFixed(v !== 0 && Math.abs(v) < 10 ? 2 : 0)}`;
const plain = (v: number) => `$${v.toFixed(0)}`;
const NAMES: Record<string, string> = {
  recreational: "Recreational",
  "kalshi-arb": "Kalshi arbitrage",
  news: "News traders",
  correlation: "Correlation sharps",
  insider: "Insiders",
};

export function report(meta: Meta, rows: Row[], cal: Cal): string {
  const L: string[] = [];
  const p = (s = "") => L.push(s);
  p("# LP back-test on real Kalshi games");
  p();
  p(
    `Every NBA, NHL and NFL game Kalshi settled between ${meta.from} and ${meta.to} that the lister could have opened a pool for: ${meta.games} games (${Object.entries(meta.leagues)
      .map(([l, n]) => `${l} ${n}`)
      .join(", ")}). Each scenario runs every game ${meta.seeds} times with different bettor draws. Generated ${meta.ranAt.slice(0, 16).replace("T", " ")} UTC by \`pnpm --filter @predictorial/backtest run\`.`,
  );
  p();
  p("**Real:** each game's pool is the one the lister builds (its own code, fed Kalshi's prices at the hour it would have listed); prices move with Kalshi's recorded price history, hourly before the game and by the minute in play; legs settle on Kalshi's official results. Every fill, fee and limit is the SDK's mirror of the on-chain program, and the keeper's repricing (before and during the game), pause rules and hedging are the production keeper's own functions.");
  p();
  p("**Simulated:** who bets, when and how much. Recreational bettors place small combos (median stake $8, mostly 2 to 4 picks, leaning slightly to favourites and overs), 40% of their money in play. Informed traders bet only when they have an edge after fees, as large as the pool allows; each scenario says who is active.");
  p();
  if (Object.keys(meta.skipped).length)
    p(`Games left out: ${Object.entries(meta.skipped)
      .map(([why, n]) => `${n} ${why}`)
      .join(", ")}.`);
  p();
  p("## LP results per pool");
  p();
  p("LP return is the vault's profit at settlement over the $2,000 deposit (unless the scenario changes it), after paying every winning bet. Kalshi arbitrage (anyone betting whenever the pool's price is below Kalshi's public price after fees) is on in every scenario except *Recreational bettors only*.");
  p();
  p("| Scenario | LP return / pool | Median | Pools losing | Worst pool | 5th percentile | Bets filled (stake) | Protocol fees / pool |");
  p("|---|---|---|---|---|---|---|---|");
  for (const r of rows) {
    const s = r.summary;
    p(`| ${r.title} | ${pct(s.lpMean)} ± ${(s.lpStderr * 100).toFixed(2)} | ${pct(s.lpMedian)} | ${(s.losingShare * 100).toFixed(0)}% | ${pct(s.lpWorst, 1)} | ${pct(s.lpP05, 1)} | ${plain(s.volumePerPool)} | $${s.protocolPerPool.toFixed(2)} |`);
  }
  p();
  for (const r of rows) p(`- **${r.title}:** ${r.note}`);
  p();
  const prod = rows.find((r) => r.key === "production");
  if (prod) {
    p("## By league (production settings)");
    p();
    p("| League | Pools | LP return / pool | Pools losing |");
    p("|---|---|---|---|");
    for (const [l, s] of Object.entries(prod.summary.byLeague)) p(`| ${l} | ${s.pools} | ${pct(s.lpMean)} ± ${(s.lpStderr * 100).toFixed(2)} | ${(s.losingShare * 100).toFixed(0)}% |`);
    p();
  }
  p("## Who won and who lost");
  p();
  p("Profit per pool by trader type. Positive means the traders took money from the pool.");
  p();
  const kinds = Object.keys(NAMES);
  p(`| Scenario | ${kinds.map((k) => NAMES[k]).join(" | ")} |`);
  p(`|---|${kinds.map(() => "---").join("|")}|`);
  for (const r of rows) {
    const t = r.summary.traders as Record<string, { bets: number; pnl: number }>;
    p(`| ${r.title} | ${kinds.map((k) => (t[k]?.bets ? usd(t[k].pnl / r.summary.pools) : "–")).join(" | ")} |`);
  }
  p();
  p("## The same limits for everyone");
  p();
  p("No trader is ever refused for winning: the program has no per-wallet state that could do it. A bet is cut down or refused only by the pool's own rules, which apply to every wallet alike: one bet may move at most 25% of the pool's depth, and the vault may owe at most 35% of its cash on any one outcome. Below: share of shares asked for that filled, and how often each limit applied, by trader type.");
  p();
  for (const r of rows.filter((x) => ["production", "everyone"].includes(x.key))) {
    p(`**${r.title}**`);
    p();
    p("| Trader | Bets | Filled | Cut by bet size | Cut or refused by exposure | Paused or closed | Profit |");
    p("|---|---|---|---|---|---|---|");
    for (const k of kinds) {
      const t = (r.summary.traders as Record<string, { bets: number; fill: number; clipped: Record<string, number>; pnl: number }>)[k];
      if (!t?.bets) continue;
      const c = t.clipped;
      const share = (n = 0) => `${((n / t.bets) * 100).toFixed(0)}%`;
      p(`| ${NAMES[k]} | ${t.bets} | ${(t.fill * 100).toFixed(0)}% | ${share((c.size ?? 0) + (c.minimum ?? 0))} | ${share(c.exposure)} | ${share((c.paused ?? 0) + (c.closed ?? 0))} | ${usd(t.pnl)} |`);
    }
    p();
  }
  p("## Are the combo prices right?");
  p();
  p(`Every pair of legs in every opening pool, each side, scored against what happened (${cal.pairs} two-pick combos). Lower is better. "Independent" multiplies the single-leg prices, which is how a book that ignores correlation prices a combo.`);
  p();
  p("| | Ordo's joint price | Multiplied singles |");
  p("|---|---|---|");
  p(`| Brier score | ${cal.brierJoint.toFixed(4)} | ${cal.brierIndependent.toFixed(4)} |`);
  p(`| Log loss | ${cal.logLossJoint.toFixed(4)} | ${cal.logLossIndependent.toFixed(4)} |`);
  p();
  p("Calibration of the joint price: combos grouped by the price Ordo gave them, against how often they landed.");
  p();
  p("| Priced at | Combos | Average price | Landed |");
  p("|---|---|---|---|");
  cal.buckets.forEach((b, i) => {
    if (b.count) p(`| ${i * 10}–${i * 10 + 10}% | ${b.count} | ${(b.predicted * 100).toFixed(1)}% | ${(b.happened * 100).toFixed(1)}% |`);
  });
  p();
  p("## What this does not show");
  p();
  p("- **Real flow.** Who bets and how much is a model. The volume rows show how much the answer depends on it.");
  p("- **Seconds.** Kalshi's history is by the minute, so in-play pauses and the keeper's reaction are modelled at that grain; the keeper polls every 6 seconds and the simulated one does too, between minute prices.");
  p("- **Hedging fills.** Hedges are assumed to fill at Kalshi's mid plus 1.5¢, as the keeper quotes them; on mainnet they would buy DFlow's tokens of the same Kalshi market.");
  p("- **Player props.** Pools in this sample have the legs the lister could build when it listed; props listed later are not added.");
  p();
  return L.join("\n");
}
