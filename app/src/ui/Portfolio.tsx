import { useMemo } from "react";
import { fixTeams } from "../data/markets";
import { portfolioOf } from "../data/portfolio";
import type { BetRecord, Bettor } from "../data/social";
import { usdc, usdcSigned } from "../format";
import { CategoryIcon } from "./bits";
import { LineChart, SERIES } from "./LineChart";

const signed = (v: bigint) => (v > 0n ? "up" : v < 0n ? "down" : "");
const pctBps = (bps: number | null) => (bps === null ? "–" : `${bps > 0 ? "+" : ""}${(bps / 100).toFixed(1)}%`);
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** P&L over time, results by sport and a few highlights, from a bettor's public record. */
export function Portfolio({ bettor }: { bettor: Bettor }) {
  const p = useMemo(() => portfolioOf(bettor), [bettor]);
  const t = bettor.totals;
  if (!bettor.bets.length) return null;
  const maxStake = p.bySport.reduce((m, r) => (r.staked > m ? r.staked : m), 0n);
  const game = (b: BetRecord) => {
    const g = bettor.games[b.cluster];
    return g ? fixTeams(g.name, g.category) : "a pool";
  };
  const curveTo = p.curve.length ? p.curve[p.curve.length - 1][0] : 0;
  const curveFrom = p.curve.length ? p.curve[0][0] : 0;

  return (
    <section className="portfolio" aria-label="Portfolio">
      <dl className="tiles">
        <div>
          <dt>Total P&L</dt>
          <dd className={signed(t.pnl)}>{usdcSigned(t.pnl)}</dd>
          <small>open bets at cash-out value</small>
        </div>
        <div>
          <dt>Return</dt>
          <dd className={t.roiBps === null ? "" : t.roiBps >= 0 ? "up" : "down"}>{pctBps(t.roiBps)}</dd>
          <small>on {usdc(t.settledStake)} settled</small>
        </div>
        <div>
          <dt>Win rate</dt>
          <dd>{t.winRate === null ? "–" : `${Math.round(t.winRate * 100)}%`}</dd>
          <small>
            {t.won} won · {t.lost} lost
          </small>
        </div>
        <div>
          <dt>Average payout</dt>
          <dd>{p.avgMultiple === null ? "–" : `${p.avgMultiple.toFixed(2)}×`}</dd>
          <small>stake multiple on settled bets</small>
        </div>
        <div>
          <dt>Open now</dt>
          <dd>{usdc(p.openValue)}</dd>
          <small>
            {t.open} {t.open === 1 ? "bet" : "bets"}, {usdc(p.openStake)} staked
          </small>
        </div>
      </dl>

      <div className="portfolio-grid">
        <div className="panel">
          <h3>Settled P&L over time</h3>
          {p.curve.length > 2 ? (
            <LineChart
              label="Cumulative settled profit and loss in test USDC"
              series={[{ key: "pnl", label: "Settled P&L", color: SERIES.ordo, points: p.curve }]}
              from={curveFrom}
              to={Math.max(curveTo, curveFrom + 1)}
              baseline={0}
              yFormat={(v) => `${v > 0 ? "+" : ""}${Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}K` : v.toFixed(0)}`}
              tFormat={day}
              height={200}
            />
          ) : (
            <p className="chart-empty">The curve starts once two bets have a result.</p>
          )}
        </div>
        <div className="panel">
          <h3>By sport</h3>
          <table className="sport-table">
            <thead>
              <tr>
                <th>Sport</th>
                <th>Bets</th>
                <th>Staked</th>
                <th>P&L</th>
                <th>Return</th>
              </tr>
            </thead>
            <tbody>
              {p.bySport.map((r) => (
                <tr key={r.sport}>
                  <th scope="row">
                    <CategoryIcon category={r.sport} size={16} />
                    {r.sport}
                  </th>
                  <td>
                    {r.bets}
                    {r.settled ? <span className="muted"> · {r.won} won</span> : null}
                  </td>
                  <td>
                    <span className="stake-bar" aria-hidden>
                      <i style={{ width: `${maxStake > 0n ? Math.max(4, Number((r.staked * 100n) / maxStake)) : 0}%` }} />
                    </span>
                    {usdc(r.staked)}
                  </td>
                  <td className={signed(r.pnl)}>{r.settled ? usdcSigned(r.pnl) : "–"}</td>
                  <td>{pctBps(r.roiBps)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="highlights">
            {p.best && (
              <li>
                Best result: <b className="up">{usdcSigned(p.best.pnl)}</b> on {game(p.best)}
              </li>
            )}
            {p.worst && (
              <li>
                Worst: <b className="down">{usdcSigned(p.worst.pnl)}</b> on {game(p.worst)}
              </li>
            )}
            {p.streak && p.streak.n > 1 && (
              <li>
                {p.streak.kind === "won" ? "Winning" : "Losing"} streak: {p.streak.n} in a row
              </li>
            )}
          </ul>
        </div>
      </div>
    </section>
  );
}
