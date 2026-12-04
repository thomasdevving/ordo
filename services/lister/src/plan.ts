// Pure planning: Kalshi games and DFlow futures in, pool designs out.
import {
  constrainedJoint,
  constraintMask,
  fitLadder,
  fitRates,
  footballJoint,
  gameKey,
  legLabel,
  pointsJoint,
  pointsPropsJoint,
  seriesOf,
  type PropLeg,
  type PropSeries,
  type KalshiEvent,
  type KalshiMarket,
  type League,
  type OutcomeSet,
  type PointsLeg,
} from "@predictorial/sdk";

export interface PlannedLeg {
  ticker: string;
  label: string;
  /** A mainnet DFlow ledger to mirror; absent for games, which settle from Kalshi results. */
  dflow?: { ledger: string; yesMint: string };
}

export interface PoolPlan {
  /** Stable key (a Kalshi event ticker or a futures name) that fixes the pool's id. */
  key: string;
  name: string;
  category: string;
  /** Unix seconds; the pool closes here. */
  kickoff: number;
  legs: PlannedLeg[];
  probs: number[];
  valid: OutcomeSet;
  model: "points" | "football" | "race";
}

/** Kalshi sets a game's expected end three hours after the start; close a few minutes before that start. */
export const GAME_LENGTH = 3 * 3600;
export const CLOSE_MARGIN = 5 * 60;

export function kickoffOf(game: KalshiEvent): number | null {
  const t = game.markets.map((m) => m.occurrence).find((x): x is number => x !== null);
  return t === undefined ? null : t - GAME_LENGTH - CLOSE_MARGIN;
}

const code = (ticker: string) => ticker.slice(ticker.lastIndexOf("-") + 1);
const priced = (ms: KalshiMarket[] | undefined) => (ms ?? []).filter((m) => m.status === "active" && m.mid !== null);

/** The market whose price is closest to `target`, inside [lo, hi]. */
function nearest(ms: KalshiMarket[], target: number, lo: number, hi: number): KalshiMarket | undefined {
  return ms.filter((m) => m.mid! >= lo && m.mid! <= hi).sort((a, b) => Math.abs(a.mid! - target) - Math.abs(b.mid! - target))[0];
}

const leg = (m: KalshiMarket): PlannedLeg => ({ ticker: m.ticker, label: legLabel(m) });

/**
 * Basketball, American football, hockey. Legs: the favourite wins, the
 * favourite covers a line near 50%, the total goes over a line near 50%, and
 * over a higher line near 25%. Margin and total are fitted to Kalshi's own
 * spread and total ladders, so the legs are priced consistently.
 */
export function planPointsGame(league: League, game: KalshiEvent, spread: KalshiEvent | null, total: KalshiEvent | null, props: KalshiEvent | null = null): PoolPlan | null {
  const teams = priced(game.markets);
  const kickoff = kickoffOf(game);
  if (teams.length !== 2 || kickoff === null) return null;
  const [fav, dog] = [...teams].sort((a, b) => b.mid! - a.mid!);
  const pFav = fav.mid! / (fav.mid! + dog.mid!);
  const fc = code(fav.ticker);
  const dc = code(dog.ticker);
  const isLine = (m: KalshiMarket, team: string) => new RegExp(`^${team}\\d+$`).test(code(m.ticker)) && m.floorStrike !== null;

  const spreads = priced(spread?.markets);
  const favLines = spreads.filter((m) => isLine(m, fc));
  const ladder = [
    { line: 0, p: pFav },
    ...favLines.map((m) => ({ line: m.floorStrike!, p: m.mid! })),
    ...spreads.filter((m) => isLine(m, dc)).map((m) => ({ line: -m.floorStrike!, p: 1 - m.mid! })),
  ];
  const margin = fitLadder(ladder, league.marginSd ?? 10);

  const totals = priced(total?.markets).filter((m) => m.floorStrike !== null);
  const totalFit = totals.length ? fitLadder(totals.map((m) => ({ line: m.floorStrike!, p: m.mid! })), league.totalSd ?? 10) : { mean: 0, sd: 1 };

  const legs: { market: KalshiMarket; on: PointsLeg }[] = [{ market: fav, on: { on: "margin", line: 0 } }];
  const cover = nearest(favLines, 0.5, 0.25, 0.75);
  if (cover) legs.push({ market: cover, on: { on: "margin", line: cover.floorStrike! } });
  const over = nearest(totals, 0.5, 0.25, 0.75);
  if (over) {
    legs.push({ market: over, on: { on: "total", line: over.floorStrike! } });
    const high = nearest(totals.filter((m) => m.floorStrike! > over.floorStrike!), 0.25, 0.08, 0.42);
    if (high) legs.push({ market: high, on: { on: "total", line: high.floorStrike! } });
  }
  if (legs.length < 2) return null;

  // One star prop per team, when Kalshi has a liquid one; never past the program's 8 legs.
  const stars = league.props && props ? [pickProp(props, league.props, fc, dc), pickProp(props, league.props, dc, fc)] : [];
  const chosen = stars.filter((x): x is KalshiMarket => !!x).slice(0, 8 - legs.length);
  if (chosen.length) {
    const cfg = league.props!;
    const propLegs: PropLeg[] = chosen.map((m) => ({ p: m.mid!, total: cfg.total, margin: playerTeam(m, fc, dc) === fc ? cfg.margin : -cfg.margin }));
    const { probs, valid } = pointsPropsJoint(legs.map((l) => l.on), margin, totalFit, propLegs);
    return { key: game.eventTicker, name: game.title, category: league.name, kickoff, legs: [...legs.map((l) => leg(l.market)), ...chosen.map(leg)], probs, valid, model: "points" };
  }
  const { probs, valid } = pointsJoint(legs.map((l) => l.on), margin, totalFit);
  return { key: game.eventTicker, name: game.title, category: league.name, kickoff, legs: legs.map((l) => leg(l.market)), probs, valid, model: "points" };
}

/** Which of the two teams a prop's player is on, from the player segment of its ticker ("ATLOOKONGWU17-15"). */
export function playerTeam(m: KalshiMarket, a: string, b: string): string | null {
  const player = m.ticker.split("-").at(-2) ?? "";
  // Longest code first, so "NYI" isn't read as "NY".
  return [a, b].sort((x, y) => y.length - x.length).find((c) => player.startsWith(c)) ?? null;
}

/**
 * A team's prop leg: for "line" props the star's line nearest even money
 * (the biggest line priced 35–65%), for "scorer" props the likeliest scorer
 * (1+, priced 15–70%). Both need a tight two-sided book.
 */
export function pickProp(event: KalshiEvent, cfg: PropSeries, team: string, other: string): KalshiMarket | null {
  const ok = event.markets.filter(
    (m) => m.status === "active" && m.mid !== null && m.bid !== null && m.ask !== null && m.bid > 0 && m.ask - m.bid <= 0.06 && m.floorStrike !== null && playerTeam(m, team, other) === team,
  );
  if (cfg.kind === "line") {
    const near = ok.filter((m) => m.mid! >= 0.35 && m.mid! <= 0.65);
    return near.sort((x, y) => y.floorStrike! - x.floorStrike! || Math.abs(x.mid! - 0.5) - Math.abs(y.mid! - 0.5))[0] ?? null;
  }
  const scorers = ok.filter((m) => m.floorStrike === 0.5 && m.mid! >= 0.15 && m.mid! <= 0.7);
  return scorers.sort((x, y) => y.mid! - x.mid!)[0] ?? null;
}

/** Soccer: home win, away win, over 2.5 goals, both teams score, from the Poisson score model. */
export function planSoccerGame(league: League, game: KalshiEvent, total: KalshiEvent | null, btts: KalshiEvent | null): PoolPlan | null {
  const [homeName, awayName] = game.title.split(" vs ").map((s) => s.trim());
  const ms = priced(game.markets);
  const home = ms.find((m) => m.yesSubTitle === homeName);
  const away = ms.find((m) => m.yesSubTitle === awayName);
  const draw = ms.find((m) => code(m.ticker) === "TIE");
  const kickoff = kickoffOf(game);
  if (!home || !away || !draw || kickoff === null) return null;
  const s = home.mid! + draw.mid! + away.mid!;
  const over25 = priced(total?.markets).find((m) => m.floorStrike === 2.5);
  const both = priced(btts?.markets)[0];
  const rates = fitRates(home.mid! / s, draw.mid! / s, away.mid! / s, over25?.mid ?? undefined);

  const chosen: [string, KalshiMarket][] = [["HOME", home], ["AWAY", away]];
  if (over25) chosen.push(["OVER25", over25]);
  if (both) chosen.push(["BTTS", both]);
  const { probs, valid } = footballJoint(chosen.map(([e]) => e), rates.lh, rates.la);
  return { key: game.eventTicker, name: game.title, category: league.name, kickoff, legs: chosen.map(([, m]) => leg(m)), probs, valid, model: "football" };
}

/** Related event tickers for a game event, e.g. KXNBAGAME-X -> KXNBATOTAL-X. */
export function siblings(league: League, gameEvent: string) {
  const k = gameKey(gameEvent);
  return {
    spread: league.spread ? `${league.spread}-${k}` : null,
    total: `${league.total}-${k}`,
    btts: league.btts ? `${league.btts}-${k}` : null,
    props: league.props ? `${league.props.series}-${k}` : null,
  };
}

export interface DflowMarket {
  ledger: string;
  yesMint: string;
  series: string;
  /** DFlow's YES token name, e.g. "Yes Buffalo". */
  name: string;
}

/**
 * NFL title race from DFlow-settled futures: the two AFC and two NFC teams
 * most likely to win the Super Bowl. Legs: each wins its conference, each
 * wins the Super Bowl. One conference winner each, one champion, and a
 * champion must have won its conference.
 */
export function planNflRace(afc: KalshiEvent, nfc: KalshiEvent, sb: KalshiEvent, dflow: DflowMarket[], kickoff: number): PoolPlan | null {
  const ledgerFor = (series: string, team: string) =>
    dflow.filter((d) => d.series === series && d.name === `Yes ${team}`).sort((a, b) => a.ledger.localeCompare(b.ledger))[0];
  const sbBy = new Map(priced(sb.markets).map((m) => [m.yesSubTitle, m]));
  const contenders = (conf: KalshiEvent) =>
    priced(conf.markets)
      .filter((m) => sbBy.has(m.yesSubTitle) && ledgerFor(seriesOf(m.ticker), m.yesSubTitle) && ledgerFor("KXSB", m.yesSubTitle))
      .sort((a, b) => sbBy.get(b.yesSubTitle)!.mid! - sbBy.get(a.yesSubTitle)!.mid!)
      .slice(0, 2);
  const a = contenders(afc);
  const n = contenders(nfc);
  if (a.length < 2 || n.length < 2) return null;
  const confLegs = [...a, ...n];
  const sbLegs = confLegs.map((m) => sbBy.get(m.yesSubTitle)!);
  const markets = [...confLegs, ...sbLegs];
  const valid = constraintMask(8, { exclusive: [[0, 1], [2, 3], [4, 5, 6, 7]], implies: [[4, 0], [5, 1], [6, 2], [7, 3]] });
  const probs = constrainedJoint(markets.map((m) => m.mid!), valid);
  const legs = markets.map((m) => {
    const d = ledgerFor(seriesOf(m.ticker), m.yesSubTitle)!;
    return { ...leg(m), dflow: { ledger: d.ledger, yesMint: d.yesMint } };
  });
  return { key: `nfl-race:${sb.eventTicker}`, name: "Road to the Super Bowl", category: "NFL", kickoff, legs, probs, valid, model: "race" };
}
