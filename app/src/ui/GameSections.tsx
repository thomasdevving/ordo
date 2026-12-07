import { useState, type ReactNode } from "react";
import { IconCircleCheck, IconClockHour4, IconExternalLink, IconAlertTriangle } from "@tabler/icons-react";
import { explorerTx } from "../chain/onchain";
import { RPC_URL } from "../config";
import { clip, usePriceHistory } from "../data/history";
import { clockTime, kickoffClock, odds, type Market } from "../data/markets";
import { openProposal, useSettlement, VOID_REASONS, type LegSettlement } from "../data/settlement";
import type { GameDetail, GameInfo } from "../data/sports";
import { shortAddr } from "../format";
import { LineChart, SERIES } from "./LineChart";

const explorerAddress = (a: string, mainnet = false) => (mainnet ? `https://explorer.solana.com/address/${a}` : explorerTx(RPC_URL, a).replace("/tx/", "/address/"));
const txLink = (sig: string) => explorerTx(RPC_URL, sig);
const when = (t: number) => new Date(t * 1000).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const pctText = (v: number) => `${Math.round(v * 100)}%`;

function Section({ title, note, children, id }: { title: string; note?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="panel game-sec" id={id} aria-labelledby={id ? `${id}-h` : undefined}>
      <h2 id={id ? `${id}-h` : undefined}>{title}</h2>
      {note && <p className="fine">{note}</p>}
      {children}
    </section>
  );
}

// ---- price history ---------------------------------------------------------------

type Range = "6h" | "24h" | "3d" | "all";
const RANGES: { k: Range; label: string; s: number }[] = [
  { k: "6h", label: "6H", s: 6 * 3600 },
  { k: "24h", label: "24H", s: 86_400 },
  { k: "3d", label: "3D", s: 3 * 86_400 },
  { k: "all", label: "All", s: Infinity },
];

export function PriceSection({ address, labels, closeTime, live }: { address: string; labels: string[]; closeTime: number; live: boolean }) {
  const { data, loading, error } = usePriceHistory(address, live);
  const [leg, setLeg] = useState(0);
  const [range, setRange] = useState<Range>("all");
  const h = data?.legs[leg];
  const to = data?.to ?? 0;
  const span = RANGES.find((r) => r.k === range)!.s;
  const from = data ? Math.max(data.from, to - span) : 0;
  const pool = h ? clip(h.pool, from, to) : [];
  const kalshi = h ? clip(h.kalshi, from, to) : [];
  const firstOwn = data?.legs.find((l) => l.pool.length)?.pool[0]?.[0];

  return (
    <Section
      title="Price history"
      id="prices"
      note={
        <>
          The Yes price of one pick over time. Ordo's line is this pool's own price{firstOwn ? `, sampled since ${when(firstOwn)}` : ""}; Kalshi's is the middle of its bid and ask, hourly (by the minute near kickoff).
        </>
      }
    >
      <div className="chart-controls">
        <div className="chips" role="group" aria-label="Pick">
          {labels.map((l, i) => (
            <button key={l + i} type="button" className={`chip ${i === leg ? "on" : ""}`} aria-pressed={i === leg} onClick={() => setLeg(i)}>
              {l}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r.k} type="button" className={r.k === range ? "on" : ""} aria-pressed={r.k === range} onClick={() => setRange(r.k)}>
              {r.label}
            </button>
          ))}
        </div>
      </div>
      {loading && !data ? (
        <div className="chart-skel skeleton-card" aria-busy="true" aria-label="Loading price history" />
      ) : !h || (!pool.length && !kalshi.length) ? (
        <p className="chart-empty">{error ? "Price history didn't load. It retries in a moment." : "No price history for this range yet."}</p>
      ) : (
        <LineChart
          label={`Yes price of ${labels[leg]} over time, Ordo and Kalshi`}
          series={[
            { key: "ordo", label: "Ordo", color: SERIES.ordo, points: pool },
            { key: "kalshi", label: "Kalshi", color: SERIES.kalshi, points: kalshi },
          ]}
          from={from}
          to={to}
          yFormat={pctText}
          tFormat={(t) => `${when(t)} · odds ${odds(valueOr(pool, kalshi, t))}`}
          marks={[{ t: closeTime, label: "Kickoff" }]}
        />
      )}
    </Section>
  );
}

function valueOr(a: [number, number][], b: [number, number][], t: number): number {
  const at = (pts: [number, number][]) => [...pts].reverse().find((p) => p[0] <= t)?.[1];
  return at(a) ?? at(b) ?? 0;
}

// ---- game info: live plays, stats, form ---------------------------------------------

export function GameInfoSection({ info, teams }: { info: GameInfo; teams: [string, string] | null }) {
  if (info.kind === "crypto")
    return (
      <Section title="Spot prices" note="Live spot price from Coinbase, refreshed every few seconds. The picks settle on Kalshi's reading at the stated time, not on this feed.">
        <dl className="spot">
          {info.spot.map((s) => (
            <div key={s.asset}>
              <dt>{s.asset}</dt>
              <dd>${s.price.toLocaleString("en-US", { maximumFractionDigits: s.price < 1000 ? 2 : 0 })}</dd>
            </div>
          ))}
        </dl>
      </Section>
    );
  if (info.kind === "standings")
    return (
      <Section title="Standings" note="The teams in this race, from the current NFL standings (ESPN).">
        <div className="table-wrap">
          <table className="stats-table">
            <thead>
              <tr>
                <th>Team</th>
                <th>Conf.</th>
                <th>Seed</th>
                <th>Record</th>
                <th>Win %</th>
                <th>Streak</th>
                <th>Pts +/-</th>
              </tr>
            </thead>
            <tbody>
              {info.rows.map((r) => (
                <tr key={r.team}>
                  <th scope="row">{r.team}</th>
                  <td>{r.conference}</td>
                  <td>{r.seed ?? "–"}</td>
                  <td>{r.record}</td>
                  <td>{r.pct}</td>
                  <td>{r.streak}</td>
                  <td>{r.diff}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    );
  return <GameStats g={info} names={teams ?? [info.teams[0].name, info.teams[1].name]} />;
}

function GameStats({ g, names }: { g: GameDetail; names: [string, string] }) {
  const pre = g.state === "pre";
  const [tab, setTab] = useState<"plays" | "stats" | "players">(pre ? "stats" : "plays");
  const tabs = [
    ...(g.plays.length ? [["plays", g.state === "in" ? "Live" : "Plays"] as const] : []),
    ["stats", pre ? "Form and stats" : "Team stats"] as const,
    ...(g.players.length ? [["players", "Players"] as const] : []),
  ];
  const active = tabs.some(([k]) => k === tab) ? tab : tabs[0][0];
  return (
    <Section
      title={pre ? "Before the game" : g.state === "in" ? "In play" : "Game stats"}
      note={
        <>
          Scores and stats from ESPN{g.link ? (
            <>
              {" "}
              (<a href={g.link} target="_blank" rel="noreferrer">full game page</a>)
            </>
          ) : null}
          , for information only. Picks settle on the official result, not on this feed.
        </>
      }
    >
      {tabs.length > 1 && (
        <div className="seg tabs" role="tablist" aria-label="Game details">
          {tabs.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={active === k} className={active === k ? "on" : ""} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {active === "plays" && (
        <ol className="plays" aria-live={g.state === "in" ? "polite" : undefined}>
          {g.plays.map((p, i) => (
            <li key={`${p.text}${i}`} className={p.scoring ? "scoring" : ""}>
              <span className="play-clock">{[p.period ? periodName(g.league, p.period) : null, p.clock].filter(Boolean).join(" · ")}</span>
              <span className="play-text">
                {p.team !== null && <b>{names[p.team]}: </b>}
                {p.text}
              </span>
            </li>
          ))}
        </ol>
      )}
      {active === "stats" && (
        <div className="stats-grid">
          {(g.teams[0].form.length > 0 || g.teams[1].form.length > 0) && (
            <div>
              <h3>Last five</h3>
              {g.teams.map((t, i) => (
                <p key={t.abbr} className="form-row">
                  <span>{names[i]}</span>
                  <span className="form">
                    {t.form.map((f, j) => (
                      <span key={j} className={`form-${f.result}`} title={`${f.result === "W" ? "Won" : f.result === "L" ? "Lost" : "Drew"} ${f.score} vs ${f.opponent}`}>
                        {f.result}
                      </span>
                    ))}
                  </span>
                </p>
              ))}
            </div>
          )}
          <div>
            <h3>Records</h3>
            <table className="stats-table versus">
              <thead>
                <tr>
                  <th />
                  <th>{names[0]}</th>
                  <th>{names[1]}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Season</th>
                  <td>{g.teams[0].record ?? "–"}</td>
                  <td>{g.teams[1].record ?? "–"}</td>
                </tr>
                <tr>
                  <th scope="row">Home / away</th>
                  <td>{g.teams[0].venueRecord ? `${g.teams[0].venueRecord} ${g.teams[0].home ? "home" : "away"}` : g.teams[0].home ? "Home" : "Away"}</td>
                  <td>{g.teams[1].venueRecord ? `${g.teams[1].venueRecord} ${g.teams[1].home ? "home" : "away"}` : g.teams[1].home ? "Home" : "Away"}</td>
                </tr>
                {g.teamStats.map((s) => (
                  <tr key={s.label}>
                    <th scope="row">{s.label}</th>
                    <td>{s.values[0]}</td>
                    <td>{s.values[1]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {g.series && <p className="fine">Season series: {g.series}</p>}
          </div>
          {g.leaders.length > 0 && (
            <div>
              <h3>{pre ? "Season leaders" : "Leaders"}</h3>
              <table className="stats-table versus">
                <tbody>
                  {g.leaders.map((l) => (
                    <tr key={l.category}>
                      <th scope="row">{l.category}</th>
                      {l.players.map((p, i) => (
                        <td key={i}>{p ? <><b>{p.name}</b> <span className="muted">{p.value}</span></> : "–"}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {g.injuries.length > 0 && (
            <div>
              <h3>Injuries</h3>
              <ul className="injuries">
                {g.injuries.map((i) => (
                  <li key={`${i.team}${i.name}`}>
                    <b>{i.name}</b> <span className="muted">{names[i.team]} · {i.status}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {active === "players" &&
        g.players.map((p) => (
          <div key={p.team} className="table-wrap">
            <h3>{names[p.team]}</h3>
            <table className="stats-table">
              <thead>
                <tr>
                  <th>Player</th>
                  {p.labels.map((l) => (
                    <th key={l}>{l}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.rows.map((r) => (
                  <tr key={r.name}>
                    <th scope="row">{r.name}</th>
                    {r.stats.map((s, i) => (
                      <td key={i}>{s}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </Section>
  );
}

function periodName(league: string, n: number): string {
  if (league === "NHL") return n > 3 ? "OT" : `P${n}`;
  if (league === "Premier League" || league === "Champions League") return n === 1 ? "1st half" : n === 2 ? "2nd half" : "ET";
  return n > 4 ? "OT" : `Q${n}`;
}

// ---- settlement ---------------------------------------------------------------------

const RESULT_WORD = { Y: "Yes", N: "No", S: "Neither" } as const;

export function SettlementSection({ market, labels, now }: { market: Market; labels: string[]; now: number }) {
  const done = market.status === "settled" || market.status === "voided";
  const { data, loading, error } = useSettlement(market.address, !done);
  return (
    <Section
      title="How this pool settled"
      id="settlement"
      note="Every step below is a Solana transaction you can open and check. Each pick reads a result ledger; a result is proposed from Kalshi, can be struck during a 30-minute challenge window, and then anyone can make it final and settle the pool."
    >
      {loading && !data ? (
        <div className="chart-skel skeleton-card short" aria-busy="true" aria-label="Loading settlement" />
      ) : !data ? (
        <p className="chart-empty">{error ? "Couldn't read the settlement right now." : "No settlement data for this pool."}</p>
      ) : (
        <>
          <SettleVerdict s={data} labels={labels} />
          <ol className="settle-legs">
            {data.legs.map((l, i) => (
              <SettleLeg key={l.ledger} leg={l} label={labels[i] ?? l.ticker} now={now} />
            ))}
          </ol>
        </>
      )}
    </Section>
  );
}

function SettleVerdict({ s, labels }: { s: NonNullable<ReturnType<typeof useSettlement>["data"]>; labels: string[] }) {
  if (s.status === "settled" && s.realizedState !== null) {
    const outcome = labels.map((l, i) => `${(s.realizedState! >> i) & 1 ? "" : "Not: "}${l}`);
    return (
      <div className="verdict ok">
        <IconCircleCheck size={20} aria-hidden />
        <div>
          <b>Settled{s.resolvedAt ? ` ${when(s.resolvedAt)}` : ""}.</b> Bets on any combo that includes this outcome pay $1 a share: {outcome.join(" · ")}.
          {s.tx && (
            <>
              {" "}
              <a href={txLink(s.tx.sig)} target="_blank" rel="noreferrer">
                Settlement transaction <IconExternalLink size={13} aria-hidden />
              </a>
            </>
          )}
        </div>
      </div>
    );
  }
  if (s.status === "voided")
    return (
      <div className="verdict warn">
        <IconAlertTriangle size={20} aria-hidden />
        <div>
          <b>Voided; every bet is refunded.</b> {s.voidReason !== null ? VOID_REASONS[s.voidReason] ?? "" : ""}
          {s.tx && (
            <>
              {" "}
              <a href={txLink(s.tx.sig)} target="_blank" rel="noreferrer">
                Void transaction <IconExternalLink size={13} aria-hidden />
              </a>
            </>
          )}
        </div>
      </div>
    );
  return (
    <div className="verdict wait">
      <IconClockHour4 size={20} aria-hidden />
      <div>
        <b>Waiting for results.</b> The pool settles once every pick has a final result. If one is still missing 14 days after kickoff ({when(s.closeTime + 14 * 86_400)}), the pool voids and refunds every bet.
      </div>
    </div>
  );
}

function SettleLeg({ leg, label, now }: { leg: LegSettlement; label: string; now: number }) {
  const open = openProposal(leg);
  const status =
    leg.outcome === "yes" ? "Yes" : leg.outcome === "no" ? "No" : leg.outcome === "unexpected" ? "No clean result" : leg.outcome === "missing" ? "Unreadable" : open ? `Proposed: ${RESULT_WORD[open.result ?? "S"]}` : "Waiting";
  return (
    <li>
      <div className="settle-head">
        <b>{label}</b>
        <span className={`result-tag ${leg.outcome}`}>{status}</span>
      </div>
      <ul className="settle-steps">
        {leg.events.map((e) => (
          <li key={e.sig + e.name}>
            <a href={txLink(e.sig)} target="_blank" rel="noreferrer">
              {e.name === "ResultProposed"
                ? `${RESULT_WORD[e.result ?? "S"]} proposed`
                : e.name === "ResultChallenged"
                  ? "Proposal struck"
                  : e.name === "ResultFinalized"
                    ? `${RESULT_WORD[e.result ?? "S"]} made final${e.byOracle ? " from a price feed" : ""}`
                    : e.name === "OracleRemoved"
                      ? "Price feed removed; settles from proposals"
                      : "Price feed registered"}
            </a>{" "}
            <span className="muted">{when(e.time)}</span>
            {e.name === "ResultProposed" && e.finalizesAt && open?.sig === e.sig && (
              <span className="muted"> · {e.finalizesAt > now ? `can be made final from ${clockTime(e.finalizesAt)}` : "challenge window over"}</span>
            )}
          </li>
        ))}
        {!leg.events.length && <li className="muted">No result proposed yet.</li>}
      </ul>
      <p className="settle-src">
        Result ledger{" "}
        <a href={explorerAddress(leg.ledger)} target="_blank" rel="noreferrer">
          {shortAddr(leg.ledger)}
        </a>
        {leg.source && (
          <>
            {" "}· mirrors DFlow ledger{" "}
            <a href={explorerAddress(leg.source, true)} target="_blank" rel="noreferrer" title="The mainnet ledger this devnet copy follows">
              {shortAddr(leg.source)}
            </a>
          </>
        )}
        {leg.ticker && (
          <>
            {" "}· Kalshi{" "}
            <a href={kalshiUrl(leg.ticker)} target="_blank" rel="noreferrer">
              {leg.ticker}
            </a>
          </>
        )}
      </p>
    </li>
  );
}

export const kalshiUrl = (ticker: string) => `https://kalshi.com/markets/${ticker.split("-")[0].toLowerCase()}`;

// ---- rules ----------------------------------------------------------------------------

export function RulesSection({ market, labels }: { market: Market; labels: string[] }) {
  const liveFee = market.live ? (market.live.feeBps / 100).toFixed(market.live.feeBps % 100 ? 1 : 0) : null;
  return (
    <Section title="Rules for this pool" id="rules">
      <dl className="rules">
        <div>
          <dt>Betting closes</dt>
          <dd>
            At kickoff, {kickoffClock(market.closeTime)}.
            {market.live
              ? ` This game also takes bets in play until ${clockTime(market.live.until)} at the latest, with a ${liveFee}% extra fee. In-play betting pauses for a few seconds whenever the price is out of date.`
              : " Nothing can be bought or cashed out after that."}
          </dd>
        </div>
        <div>
          <dt>What each pick means</dt>
          <dd>
            Each pick is one Kalshi market and settles exactly as Kalshi settles it (overtime and stoppage rules included):
            <ul>
              {market.legs.map((l, i) => (
                <li key={l.ticker}>
                  {labels[i]}:{" "}
                  <a href={kalshiUrl(l.ticker)} target="_blank" rel="noreferrer">
                    {l.ticker}
                  </a>
                </li>
              ))}
            </ul>
          </dd>
        </div>
        <div>
          <dt>How a combo pays</dt>
          <dd>A combo wins only if every pick in it lands. Each winning share pays $1 in test USDC, claimed from My bets. A losing combo pays nothing.</dd>
        </div>
        <div>
          <dt>Where results come from</dt>
          <dd>
            Ordo's relayer proposes each result from Kalshi onto a result ledger on Solana. For 30 minutes the result can be struck if it's wrong; after that anyone can make it final and settle the pool. The NFL title race reads DFlow's ledgers directly.
          </dd>
        </div>
        <div>
          <dt>Void and refunds</dt>
          <dd>
            The pool voids, and every bet gets its net stake back (fees aren't refunded), if a pick ends with no Yes or No result (a cancelled game, say), if the results land on an impossible combination, or if any result is still missing 14 days after kickoff.
          </dd>
        </div>
        <div>
          <dt>Fees</dt>
          <dd>2.5% of each bet, plus a size fee that grows with the bet: a fraction of a percent on a small bet, at most 6.25% on the largest bet the pool takes. Up to 5% more applies when a bet adds to an outcome the vault already owes close to its limit. In-play bets pay the same. A slip copied from another bettor's link pays them part of the fee. The exact fee shows in the slip before you sign.</dd>
        </div>
        <div>
          <dt>Limits</dt>
          <dd>One bet can move at most 25% of the pool's depth, and the vault never owes more than 35% of its cash on any one outcome. A bet that would break either limit is refused before you sign.</dd>
        </div>
        <div>
          <dt>Cashing out</dt>
          <dd>While betting is open you can sell a bet back to the pool at its current price, minus the fee. The price can be well below what you paid.</dd>
        </div>
      </dl>
      <p className="fine">
        Read the <a href="#/risks">risks of using Ordo</a> before you bet.
      </p>
    </Section>
  );
}

// ---- the page's sections, in the order that matters for the game's phase -------------

export function GameExtras({ market, labels, teams, info, now }: { market: Market; labels: string[]; teams: [string, string] | null; info: GameInfo | null; now: number }) {
  const started = now >= market.closeTime || market.status === "settled" || market.status === "voided";
  const game = info ? <GameInfoSection info={info} teams={teams} /> : null;
  const prices = <PriceSection address={market.address} labels={labels} closeTime={market.closeTime} live={!started || !!market.live} />;
  return (
    <div className="game-extras">
      {started ? (
        <>
          {game}
          <SettlementSection market={market} labels={labels} now={now} />
          {prices}
        </>
      ) : (
        <>
          {prices}
          {game}
        </>
      )}
      <RulesSection market={market} labels={labels} />
    </div>
  );
}
