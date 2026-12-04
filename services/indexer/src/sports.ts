// Live scores, play-by-play, team and player statistics for the games on the
// board, from ESPN's public site API, plus spot prices for crypto legs and
// conference standings for the NFL title race.
//
// ESPN's feed is free and unofficial: fine for a devnet beta, but a real
// launch would license a feed (Sportradar, Genius Sports). Every answer is
// cached, so visitors never hit ESPN directly and a slow feed only delays
// the next refresh.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { staleWhileRevalidate } from "./markets";

export const LEAGUES: Record<string, string> = {
  NBA: "basketball/nba",
  NFL: "football/nfl",
  NHL: "hockey/nhl",
  "Premier League": "soccer/eng.1",
  "Champions League": "soccer/uefa.champions",
};

/** The fields of a /markets row this module reads. */
export interface MarketRef {
  address: string;
  name: string;
  category: string;
  closeTime: number;
  legs: { ticker: string; label: string }[];
}

export type GameState = "pre" | "in" | "post";

export interface TeamLine {
  name: string;
  abbr: string;
  score: string | null;
  home: boolean;
  winner: boolean;
  /** Season record, "18-5" or "7-4-2" (W-D-L) in football. */
  record: string | null;
  /** Home or road record, whichever this game is. */
  venueRecord: string | null;
  /** Last five results, oldest first. */
  form: { result: "W" | "L" | "D"; score: string; opponent: string }[];
}

export interface ScoreLine {
  espnId: string;
  state: GameState;
  /** "Q3 4:12", "45'", "Final", "Sat 5 Dec 7:00 PM". */
  detail: string;
  /** Pool order: the teams as the game's name lists them. */
  teams: [TeamLine, TeamLine];
}

export interface Play {
  text: string;
  clock: string | null;
  period: number | null;
  scoring: boolean;
  /** 0 or 1 in pool order, when the play belongs to a team. */
  team: 0 | 1 | null;
}

export interface GameDetail extends ScoreLine {
  kind: "game";
  league: string;
  link: string | null;
  plays: Play[];
  /** Box score while playing or after; season averages before kickoff. */
  teamStats: { label: string; values: [string, string] }[];
  leaders: { category: string; players: [{ name: string; value: string } | null, { name: string; value: string } | null] }[];
  /** Top players from the box score, per team. */
  players: { team: 0 | 1; labels: string[]; rows: { name: string; stats: string[] }[] }[];
  injuries: { team: 0 | 1; name: string; status: string }[];
  series: string | null;
}

export interface CryptoDetail {
  kind: "crypto";
  spot: { asset: string; price: number }[];
}

export interface StandingsDetail {
  kind: "standings";
  league: string;
  rows: { team: string; conference: string; record: string; pct: string; streak: string; seed: number | null; diff: string }[];
}

export type Detail = GameDetail | CryptoDetail | StandingsDetail;

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The two sides as the pool's name gives them ("Chicago vs Nashville"), or null for futures and price pools. */
export function poolTeams(name: string): [string, string] | null {
  if (name.includes(" + ")) return null;
  const parts = name.split(/ vs\.? | at /);
  return parts.length === 2 ? [parts[0].trim(), parts[1].trim()] : null;
}

/** Whether a Kalshi team name ("Los Angeles R", "Bournemouth", "New York I") names this ESPN team. */
export function sameTeam(kalshi: string, team: any): boolean {
  const k = norm(kalshi);
  if (!k) return false;
  const names = [team?.displayName, team?.shortDisplayName, team?.location, team?.name, team?.abbreviation].filter(Boolean).map((s: string) => norm(s));
  return names.some((n: string) => n === k || n.startsWith(`${k}`) || ` ${n} `.includes(` ${k} `));
}

const DAY = 86_400;
const ymd = (t: number) => new Date(t * 1000).toISOString().slice(0, 10).replace(/-/g, "");

/** The ESPN event for a pool: both teams match and it starts within six hours of the pool's kickoff. */
export function findEvent(events: any[], m: MarketRef): { event: any; order: [number, number] } | null {
  const teams = poolTeams(m.name);
  if (!teams) return null;
  let best: { event: any; order: [number, number]; gap: number } | null = null;
  for (const e of events) {
    const comps: any[] = e?.competitions?.[0]?.competitors ?? [];
    if (comps.length !== 2) continue;
    const gap = Math.abs(Date.parse(e.date) / 1000 - m.closeTime);
    if (!(gap < 6 * 3600)) continue;
    const a = comps.findIndex((c) => sameTeam(teams[0], c.team));
    const b = comps.findIndex((c, i) => i !== a && sameTeam(teams[1], c.team));
    if (a < 0 || b < 0) continue;
    if (!best || gap < best.gap) best = { event: e, order: [a, b], gap };
  }
  return best && { event: best.event, order: best.order };
}

function stateOf(status: any): GameState {
  const s = status?.type?.state;
  return s === "in" || s === "post" ? s : "pre";
}

function teamLine(c: any): TeamLine {
  const records: any[] = c?.records ?? c?.record ?? [];
  const total = records.find((r) => r.type === "total" || r.name === "overall" || r.name === "All Splits") ?? records[0];
  const venue = records.find((r) => r.type === (c?.homeAway === "home" ? "home" : "road"));
  return {
    name: c?.team?.displayName ?? "",
    abbr: c?.team?.abbreviation ?? "",
    score: c?.score === undefined || c?.score === null ? null : String(typeof c.score === "object" ? (c.score.displayValue ?? c.score.value) : c.score),
    home: c?.homeAway === "home",
    winner: c?.winner === true,
    record: total?.summary ?? total?.displayValue ?? null,
    venueRecord: venue?.summary ?? venue?.displayValue ?? null,
    form: [],
  };
}

function scoreLine(event: any, order: [number, number]): ScoreLine {
  const comp = event.competitions[0];
  const comps: any[] = comp.competitors;
  const status = comp.status ?? event.status;
  const state = stateOf(status);
  const teams: [TeamLine, TeamLine] = [teamLine(comps[order[0]]), teamLine(comps[order[1]])];
  // Before kickoff ESPN reports 0-0; no score reads better.
  if (state === "pre") for (const t of teams) t.score = null;
  return { espnId: String(event.id), state, detail: status?.type?.shortDetail ?? status?.type?.detail ?? "", teams };
}

const PLAYS_SHOWN = 15;

function plays(d: any, teamIds: [string, string]): Play[] {
  const raw: any[] = d.plays?.length
    ? d.plays
    : d.keyEvents?.length
      ? d.keyEvents
      : [...(d.scoringPlays ?? []), ...(d.drives?.current?.plays ?? [])];
  const side = (p: any): 0 | 1 | null => {
    const id = String(p?.team?.id ?? "");
    return id === teamIds[0] ? 0 : id === teamIds[1] ? 1 : null;
  };
  return raw
    .filter((p) => p && (p.text || p.type?.text))
    .slice(-PLAYS_SHOWN)
    .reverse()
    .map((p) => ({
      text: String(p.text ?? p.type?.text).slice(0, 240),
      clock: p.clock?.displayValue ?? null,
      period: p.period?.number ?? null,
      scoring: p.scoringPlay === true || p.type?.type === "goal" || /goal/i.test(p.type?.text ?? ""),
      team: side(p),
    }));
}

/** A game summary, in pool order. */
export function gameDetail(d: any, event: any, order: [number, number], league: string): GameDetail {
  const line = scoreLine(event, order);
  const comps: any[] = d.header?.competitions?.[0]?.competitors ?? event.competitions[0].competitors;
  // Summary competitors can come in another order than the scoreboard's; map by team id.
  const sbComps: any[] = event.competitions[0].competitors;
  const ids: [string, string] = [String(sbComps[order[0]].team?.id ?? sbComps[order[0]].id), String(sbComps[order[1]].team?.id ?? sbComps[order[1]].id)];
  const pos = (id: unknown): 0 | 1 | null => (String(id) === ids[0] ? 0 : String(id) === ids[1] ? 1 : null);

  // Records and form from the summary header, which has them before kickoff too.
  for (const c of comps) {
    const i = pos(c.team?.id ?? c.id);
    if (i === null) continue;
    const t = teamLine(c);
    line.teams[i].record ??= t.record;
    line.teams[i].venueRecord ??= t.venueRecord;
  }
  for (const f of d.lastFiveGames ?? []) {
    const i = pos(f.team?.id);
    if (i === null) continue;
    line.teams[i].form = (f.events ?? [])
      .slice(0, 5)
      .reverse()
      .map((g: any) => ({ result: g.gameResult === "W" || g.gameResult === "L" || g.gameResult === "D" ? g.gameResult : "D", score: String(g.score ?? ""), opponent: g.opponent?.abbreviation ?? "" }));
  }

  const statRows = new Map<string, [string, string]>();
  for (const t of d.boxscore?.teams ?? []) {
    const i = pos(t.team?.id);
    if (i === null) continue;
    for (const s of t.statistics ?? []) {
      const label = s.label ?? s.name;
      if (!label || s.displayValue === undefined) continue;
      const row = statRows.get(label) ?? ["–", "–"];
      row[i] = String(s.displayValue);
      statRows.set(label, row);
    }
  }

  const leaders = new Map<string, [{ name: string; value: string } | null, { name: string; value: string } | null]>();
  for (const t of d.leaders ?? []) {
    const i = pos(t.team?.id);
    if (i === null) continue;
    for (const c of t.leaders ?? []) {
      const top = c.leaders?.[0];
      if (!top?.athlete) continue;
      const row = leaders.get(c.displayName) ?? [null, null];
      row[i] = { name: top.athlete.displayName ?? top.athlete.shortName ?? "", value: String(top.displayValue ?? "") };
      leaders.set(c.displayName, row);
    }
  }

  const players: GameDetail["players"] = [];
  for (const t of d.boxscore?.players ?? []) {
    const i = pos(t.team?.id);
    const group = t.statistics?.[0];
    if (i === null || !group?.athletes?.length) continue;
    const rows = group.athletes
      .filter((a: any) => a.stats?.length && !a.didNotPlay)
      .slice(0, 6)
      .map((a: any) => ({ name: a.athlete?.shortName ?? a.athlete?.displayName ?? "", stats: (a.stats as unknown[]).map(String) }));
    if (rows.length) players.push({ team: i, labels: (group.labels ?? []).map(String), rows });
  }

  const injuries: GameDetail["injuries"] = [];
  for (const t of d.injuries ?? []) {
    const i = pos(t.team?.id);
    if (i === null) continue;
    for (const inj of (t.injuries ?? []).slice(0, 5)) injuries.push({ team: i, name: inj.athlete?.displayName ?? "", status: inj.status ?? inj.type?.description ?? "" });
  }

  const series = d.seasonseries?.[0];
  return {
    ...line,
    kind: "game",
    league,
    link: event.links?.find((l: any) => l.rel?.includes("summary"))?.href ?? event.links?.[0]?.href ?? null,
    plays: plays(d, ids),
    teamStats: [...statRows].map(([label, values]) => ({ label, values })).slice(0, 12),
    leaders: [...leaders].map(([category, players]) => ({ category, players })).slice(0, 6),
    players,
    injuries,
    series: series ? (series.summary || series.shortSummary || series.description || null) : null,
  };
}

const CRYPTO: Record<string, string> = { KXSOL: "SOL", KXBTC: "BTC", KXETH: "ETH" };
export const cryptoAssets = (m: MarketRef) => [...new Set(m.legs.map((l) => Object.entries(CRYPTO).find(([p]) => l.ticker.startsWith(p))?.[1]).filter((a): a is string => !!a))];

export function sportsSource(fetcher: typeof fetch = fetch, clock: () => number = Date.now) {
  const base = process.env.ESPN_API ?? "https://site.api.espn.com/apis/site/v2/sports";
  const get = async (url: string) => {
    const res = await fetcher(url, { headers: { accept: "application/json" } });
    return res.ok ? res.json() : null;
  };
  // Scoreboards and summaries refresh every 15 s while asked for; a stale copy is served meanwhile.
  const scoreboard = staleWhileRevalidate<any[]>(async (key) => {
    const [league, date] = key.split("|");
    const json = await get(`${base}/${league}/scoreboard?dates=${date}`);
    return json ? (json.events ?? []) : null;
  }, 15_000, clock, 15_000);
  const summary = staleWhileRevalidate<any>((key) => {
    const [league, id] = key.split("|");
    return get(`${base}/${league}/summary?event=${id}`);
  }, 15_000, clock, 15_000);
  const spot = staleWhileRevalidate<number>(async (asset) => {
    const json = await get(`https://api.coinbase.com/v2/prices/${asset}-USD/spot`);
    const v = Number(json?.data?.amount);
    return Number.isFinite(v) ? v : null;
  }, 15_000, clock, 15_000);
  const standings = staleWhileRevalidate<any>((league) => get(`${base.replace("/site/v2/", "/v2/")}/${league}/standings`), 10 * 60_000, clock);

  async function eventFor(m: MarketRef) {
    const league = LEAGUES[m.category];
    if (!league || !poolTeams(m.name)) return null;
    // ESPN files games under the US date; look either side of kickoff.
    const dates = [...new Set([ymd(m.closeTime - 12 * 3600), ymd(m.closeTime), ymd(m.closeTime + 12 * 3600)])];
    const events = (await Promise.all(dates.map((d) => scoreboard(`${league}|${d}`)))).flatMap((e) => e ?? []);
    const hit = findEvent(events, m);
    return hit ? { league, ...hit } : null;
  }

  /** Scores for every game on the board from a day before now to a day and a half ahead. */
  async function scores(markets: MarketRef[]): Promise<Record<string, ScoreLine>> {
    const now = clock() / 1000;
    const near = markets.filter((m) => LEAGUES[m.category] && m.closeTime > now - 1.25 * DAY && m.closeTime < now + 1.5 * DAY);
    const out: Record<string, ScoreLine> = {};
    await Promise.all(
      near.map(async (m) => {
        const hit = await eventFor(m).catch(() => null);
        if (hit) out[m.address] = scoreLine(hit.event, hit.order);
      }),
    );
    return out;
  }

  async function detail(m: MarketRef): Promise<Detail | null> {
    if (m.category === "Crypto") {
      const assets = cryptoAssets(m);
      const prices = await Promise.all(assets.map((a) => spot(a)));
      const rows = assets.map((asset, i) => ({ asset, price: prices[i] })).filter((r): r is { asset: string; price: number } => r.price !== null);
      return rows.length ? { kind: "crypto", spot: rows } : null;
    }
    if (m.category === "NFL" && !poolTeams(m.name)) return nflRace(m);
    const hit = await eventFor(m);
    if (!hit) return null;
    const d = await summary(`${hit.league}|${hit.event.id}`);
    return d ? gameDetail(d, hit.event, hit.order, m.category) : { ...scoreLine(hit.event, hit.order), kind: "game", league: m.category, link: null, plays: [], teamStats: [], leaders: [], players: [], injuries: [], series: null };
  }

  /** Standings for the teams in a title-race pool. */
  async function nflRace(m: MarketRef): Promise<StandingsDetail | null> {
    const json = await standings(LEAGUES.NFL);
    if (!json) return null;
    const names = m.legs.map((l) => /^(.*?) win the /.exec(l.label)?.[1]).filter((n): n is string => !!n);
    const rows: StandingsDetail["rows"] = [];
    for (const conf of json.children ?? []) {
      for (const e of conf.standings?.entries ?? []) {
        if (!names.some((n) => sameTeam(n, e.team))) continue;
        const stat = (k: string) => e.stats?.find((s: any) => s.name === k || s.type === k)?.displayValue ?? "";
        rows.push({
          team: e.team?.displayName ?? "",
          conference: conf.abbreviation ?? conf.name ?? "",
          record: stat("overall"),
          pct: stat("winPercent"),
          streak: stat("streak"),
          seed: Number(stat("playoffSeed")) || null,
          diff: stat("differential") || stat("pointDifferential"),
        });
      }
    }
    rows.sort((a, b) => (a.conference === b.conference ? (a.seed ?? 99) - (b.seed ?? 99) : a.conference.localeCompare(b.conference)));
    return rows.length ? { kind: "standings", league: "NFL", rows } : null;
  }

  return { scores, detail };
}
