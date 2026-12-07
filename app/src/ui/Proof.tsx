/**
 * The evidence for Ordo's three claims: LPs make money (a back-test on real
 * Kalshi games plus the settled devnet pools), nobody is limited for winning
 * (the same pool rules for every trader type), and any app can route bets and
 * get paid (a receipt and the live integrator list).
 */
import { useEffect, useState } from "react";
import { useFeed, type Feed } from "../data/feed";
import { shortAddr, usdc, usdcSigned } from "../format";

const REPO = "https://github.com/thomasdevving/ordo/blob/main";
const EXPLORER = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

/** The routed bet in docs/runs/route-receipts.json. */
const RECEIPT = {
  at: "5 December 2026",
  pool: "Chicago vs St. Louis",
  stake: 5,
  earned: 0.012911,
  sig: "4m1LJnsL5iZd9ggrk41sFFFc3X99pe9vHiks4UthSW2F64qHDDe7EZaDWMueyrGQGNtv5VQm6ApBKs2FL4gVvEaL",
  partner: "AooapmC6UbzwsbY4c3K4r1YyqjMUkpuy9w7gPWx5CqsU",
};

interface Trader {
  bets: number;
  paid: number;
  pnl: number;
  roi: number;
  fill: number;
  clipped: Record<string, number>;
}
interface Summary {
  pools: number;
  lpMean: number;
  lpStderr: number;
  lpMedian: number;
  lpP05: number;
  lpWorst: number;
  losingShare: number;
  lpPnlPerPool: number;
  volumePerPool: number;
  traders: Record<string, Trader>;
  byLeague: Record<string, { pools: number; lpMean: number; losingShare: number }>;
}
interface Backtest {
  meta: { from: string; to: string; games: number; leagues: Record<string, number>; seeds: number };
  calibration: { pairs: number; brierJoint: number; brierIndependent: number; logLossJoint: number; logLossIndependent: number };
  scenarios: { key: string; title: string; note: string; summary: Summary }[];
}
interface Vaults {
  pools: number;
  deposited: string;
  lpPnl: string;
  returnBps: number;
  winning: number;
  rows: { cluster: string; settledAt: number; deposited: string; lpPnl: string; returnBps: number; volume: string; trades: number; withdrawn: string }[];
}
interface Integrator {
  integrator: string;
  trades: number;
  volume: string;
  earned: string;
  bettors: number;
  pools: number;
}

const TRADERS: Record<string, string> = {
  recreational: "Recreational bettors",
  "kalshi-arb": "Kalshi arbitrage",
  news: "News traders",
  correlation: "Correlation sharps",
  insider: "Insiders",
};
const SHOWN = ["production", "before", "retail-only", "news", "latency", "insider", "everyone", "deposit-5000", "vol-500", "vol-5000"];

const signedPct = (v: number, d = 1) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(d)}%`;
const dollars = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}$${Math.abs(v).toFixed(Math.abs(v) < 10 ? 2 : 0)}`;
const tone = (v: number) => (v > 0 ? "up" : v < 0 ? "down" : "");

function useBacktest() {
  const [bt, setBt] = useState<Backtest | null | "error">(null);
  useEffect(() => {
    fetch("/backtest.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setBt, () => setBt("error"));
  }, []);
  return bt;
}

export function Proof() {
  const bt = useBacktest();
  const vaults = useFeed<Vaults>("/vaults", 30_000);
  const integrators = useFeed<Integrator[]>("/integrators", 30_000);
  const data = bt && bt !== "error" ? bt : null;
  const prod = data?.scenarios.find((s) => s.key === "production")?.summary;
  const everyone = data?.scenarios.find((s) => s.key === "everyone")?.summary;

  return (
    <div className="how proof">
      <h1 className="page-title">Proof</h1>
      <p className="lede">
        Ordo makes three claims. Here is the evidence for each, from a back-test on real Kalshi games and from what happened on devnet, including where it falls short.
      </p>

      <section className="section" aria-labelledby="proof-lp">
        <h2 className="section-title" id="proof-lp">
          1. LPs make money
        </h2>
        {bt === null && <p className="muted">Loading the back-test…</p>}
        {bt === "error" && <p className="muted">The back-test results didn't load.</p>}
        {data && prod && (
          <>
            <p className="lede">
              Every NBA, NHL and NFL game Kalshi settled from {data.meta.from} to {data.meta.to} ({data.meta.games} games), each run as an Ordo pool with production settings: the lister's own pool, Kalshi's recorded prices, the program's fills, fees and limits, the keeper's own pricing and hedging code, and the real results. Who bets is simulated, with Kalshi arbitrage always on.
            </p>
            <dl className="tiles proof-tiles">
              <div>
                <dt>LP return per pool</dt>
                <dd className={tone(prod.lpMean)}>{signedPct(prod.lpMean, 2)}</dd>
                <small>± {(prod.lpStderr * 100).toFixed(2)} pts, on a $2,000 deposit</small>
              </div>
              <div>
                <dt>Pools that lost money</dt>
                <dd>{Math.round(prod.losingShare * 100)}%</dd>
                <small>worst {signedPct(prod.lpWorst)}, 5th percentile {signedPct(prod.lpP05)}</small>
              </div>
              <div>
                <dt>Combos priced better than multiplying singles</dt>
                <dd>{data.calibration.brierJoint < data.calibration.brierIndependent ? "Yes" : "No"}</dd>
                <small>
                  Brier {data.calibration.brierJoint.toFixed(4)} vs {data.calibration.brierIndependent.toFixed(4)} over {data.calibration.pairs.toLocaleString("en-US")} two-pick combos
                </small>
              </div>
            </dl>
            <div className="panel table-wrap">
              <table className="stats-table versus">
                <thead>
                  <tr>
                    <th>Scenario</th>
                    <th>LP return</th>
                    <th>Median</th>
                    <th>Pools losing</th>
                    <th>Worst</th>
                    <th>Bets filled / pool</th>
                  </tr>
                </thead>
                <tbody>
                  {SHOWN.map((k) => data.scenarios.find((s) => s.key === k))
                    .filter((s) => !!s)
                    .map((s) => (
                      <tr key={s.key}>
                        <th title={s.note}>{s.title}</th>
                        <td className={tone(s.summary.lpMean)}>{signedPct(s.summary.lpMean, 2)}</td>
                        <td>{signedPct(s.summary.lpMedian, 2)}</td>
                        <td>{Math.round(s.summary.losingShare * 100)}%</td>
                        <td>{signedPct(s.summary.lpWorst)}</td>
                        <td>${Math.round(s.summary.volumePerPool).toLocaleString("en-US")}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <p className="fine">
              The first run, with the keeper as it was, gave LPs far less: pools kept their listing price until shortly before kickoff, and Kalshi arbitrage took most of the income. Since 5 December the keeper keeps every pool on Kalshi's price before and during the game (the row <i>Keeper before 5 December</i> is the old one). Traders who know where Kalshi's price is going still beat the pool: see <i>News traders</i>.
            </p>
            <p className="fine">
              Each scenario runs every game {data.meta.seeds} {data.meta.seeds === 1 ? "time" : "times"} with different bettor draws. Full method, every scenario and the calibration tables:{" "}
              <a href={`${REPO}/docs/backtest.md`} target="_blank" rel="noreferrer">
                back-test report
              </a>{" "}
              and the{" "}
              <a href={`${REPO}/docs/proof.md`} target="_blank" rel="noreferrer">
                write-up
              </a>
              .
            </p>
          </>
        )}
        <DevnetVaults feed={vaults} />
      </section>

      <section className="section" aria-labelledby="proof-limits">
        <h2 className="section-title" id="proof-limits">
          2. Nobody is limited for winning
        </h2>
        <p className="lede">
          Sportsbooks cut the stakes of customers who win. Ordo can't: the program keeps no record of who is good. A bet is cut down only by the pool's own rules, the same for every wallet. One bet moves the price by at most a quarter of the pool's depth, and the pool may owe at most 35% of its cash on any one outcome. Every bet slip shows the largest bet the pool takes right now.
        </p>
        {everyone && (
          <div className="panel table-wrap">
            <table className="stats-table versus">
              <thead>
                <tr>
                  <th>Back-test, every trader type at once</th>
                  <th>Bets</th>
                  <th>Filled</th>
                  <th>Cut by exposure</th>
                  <th>Profit / pool</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(TRADERS).map(([k, name]) => {
                  const t = everyone.traders[k];
                  if (!t?.bets) return null;
                  return (
                    <tr key={k}>
                      <th>{name}</th>
                      <td>{t.bets.toLocaleString("en-US")}</td>
                      <td>{Math.round(t.fill * 100)}%</td>
                      <td>{Math.round(((t.clipped.exposure ?? 0) / t.bets) * 100)}%</td>
                      <td className={tone(t.pnl)}>{dollars(t.pnl / everyone.pools)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="fine">
          Winning traders keep winning and keep betting under the same rules; what limits everyone is the pool's size. Deeper pools take bigger bets: see the $5,000 deposit row above. The rules are on <a href="#/risks">Rules and risks</a>.
        </p>
      </section>

      <section className="section" aria-labelledby="proof-route">
        <h2 className="section-title" id="proof-route">
          3. Any app can plug in and get paid
        </h2>
        <p className="lede">
          A wallet, a bot or a sports site can quote any combo through the public API, send the bet with its own token account, and the program pays it 10% of the fee in the same transaction. No sign-up, no API key, no contract.
        </p>
        <div className="panel proof-receipt">
          <h3>A routed bet, end to end</h3>
          <p>
            On {RECEIPT.at} a fresh wallet stood in for a partner app. A ${RECEIPT.stake} two-pick combo on {RECEIPT.pool} was quoted through <code>/quote</code>, built with the SDK and sent with the partner's token account. The partner received <b>{RECEIPT.earned} USDC</b> in the same transaction, exactly the quoted share.
          </p>
          <p className="fine">
            <a href={EXPLORER(RECEIPT.sig)} target="_blank" rel="noreferrer">
              See the transaction
            </a>{" "}
            ·{" "}
            <a href={`${REPO}/docs/integrate.md`} target="_blank" rel="noreferrer">
              Integration guide
            </a>
          </p>
        </div>
        <Integrators feed={integrators} />
      </section>

      <section className="section" aria-labelledby="proof-gaps">
        <h2 className="section-title" id="proof-gaps">
          What this doesn't prove yet
        </h2>
        <ul className="proof-gaps">
          <li>
            <b>Real bettors.</b> The back-test's bettors are a model, and devnet's bets are mostly our own tests. The volume rows show how much the LP result depends on flow.
          </li>
          <li>
            <b>Informed traders.</b> A pool that tracks Kalshi gives Kalshi's price to everyone, including someone who knows the next move; with news traders active, LPs lose about 3% per pool. Fees, the surcharge near the exposure limit and size caps are the defence, and they aren't enough yet.
          </li>
          <li>
            <b>Partners.</b> One routed bet shows the plumbing works; it takes another app sending bets of its own to show anyone wants it.
          </li>
          <li>
            <b>Mainnet.</b> Hedges are assumed to fill at Kalshi's price plus 1.5¢. On mainnet they would buy DFlow's tokens of the same Kalshi markets.
          </li>
        </ul>
      </section>
    </div>
  );
}

function DevnetVaults({ feed }: { feed: Feed<Vaults> }) {
  const v = feed.data;
  if (feed.loading) return <p className="muted">Loading devnet pools…</p>;
  if (!v) return <p className="muted">Devnet results are unavailable right now.</p>;
  const traded = v.rows.filter((r) => r.trades > 0);
  const checked = v.rows.filter((r) => BigInt(r.withdrawn) > 0n);
  const match = checked.filter((r) => BigInt(r.withdrawn) - BigInt(r.deposited) === BigInt(r.lpPnl)).length;
  return (
    <div className="panel">
      <h3>On devnet so far</h3>
      <p className="fine">
        {v.pools} settled pools, {traded.length} with bets. LPs put in {usdc(BigInt(v.deposited))} USDC and made <b className={tone(Number(v.lpPnl))}>{usdcSigned(BigInt(v.lpPnl))}</b> ({signedPct(v.returnBps / 10_000, 2)}); {v.winning} {v.winning === 1 ? "pool" : "pools"} ended up. Most bets so far are our own tests, so this checks the accounting more than the business:{" "}
        {checked.length > 0 && (
          <>
            for {match} of {checked.length} pools whose LPs have withdrawn, what they got back equals the deposit plus this result to the last unit.
          </>
        )}
      </p>
      {traded.length > 0 && (
        <div className="table-wrap">
          <table className="stats-table versus">
            <thead>
              <tr>
                <th>Pool</th>
                <th>Settled</th>
                <th>Bets</th>
                <th>Volume</th>
                <th>LP result</th>
              </tr>
            </thead>
            <tbody>
              {traded.slice(0, 8).map((r) => (
                <tr key={r.cluster}>
                  <th>
                    <a href={`https://explorer.solana.com/address/${r.cluster}?cluster=devnet`} target="_blank" rel="noreferrer">
                      {shortAddr(r.cluster)}
                    </a>
                  </th>
                  <td>{new Date(r.settledAt * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</td>
                  <td>{r.trades}</td>
                  <td>{usdc(BigInt(r.volume))}</td>
                  <td className={tone(r.returnBps)}>{signedPct(r.returnBps / 10_000, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Integrators({ feed }: { feed: Feed<Integrator[]> }) {
  const rows = feed.data ?? [];
  if (feed.loading) return null;
  return (
    <div className="panel">
      <h3>Apps routing bets now</h3>
      {rows.length === 0 ? (
        <p className="fine">None yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="stats-table versus">
            <thead>
              <tr>
                <th>App's token account</th>
                <th>Bets</th>
                <th>Bettors</th>
                <th>Volume</th>
                <th>Earned</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.integrator}>
                  <th>
                    <a href={`https://explorer.solana.com/address/${r.integrator}?cluster=devnet`} target="_blank" rel="noreferrer">
                      {shortAddr(r.integrator)}
                    </a>
                    {r.integrator === RECEIPT.partner && <span className="muted"> (our test)</span>}
                  </th>
                  <td>{r.trades}</td>
                  <td>{r.bettors}</td>
                  <td>{usdc(BigInt(r.volume))}</td>
                  <td>{(Number(r.earned) / 1e6).toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">Live from the indexer's public <code>/integrators</code> endpoint.</p>
    </div>
  );
}
