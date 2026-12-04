import { describe, expect, it } from "vitest";
import { findEvent, gameDetail, poolTeams, sameTeam, sportsSource, type MarketRef } from "../src/sports";

const team = (id: string, displayName: string, location: string, abbreviation: string) => ({ id, displayName, location, abbreviation, shortDisplayName: displayName.split(" ").pop() });
const event = (id: string, date: string, home: ReturnType<typeof team>, away: ReturnType<typeof team>, state = "pre", scores = ["0", "0"]) => ({
  id,
  date,
  links: [{ rel: ["summary"], href: `https://espn.test/${id}` }],
  competitions: [
    {
      status: { type: { state, shortDetail: state === "pre" ? "Sat 7:00 PM" : state === "in" ? "Q3 4:12" : "Final" } },
      competitors: [
        { homeAway: "home", team: home, score: scores[0], records: [{ type: "total", summary: "10-5" }, { type: "home", summary: "6-1" }] },
        { homeAway: "away", team: away, score: scores[1], records: [{ type: "total", summary: "8-7" }, { type: "road", summary: "3-4" }] },
      ],
    },
  ],
});

const RAMS = team("14", "Los Angeles Rams", "Los Angeles", "LAR");
const CHIEFS = team("12", "Kansas City Chiefs", "Kansas City", "KC");
const CHARGERS = team("24", "Los Angeles Chargers", "Los Angeles", "LAC");
const kickoff = Date.parse("2026-12-04T01:15:00Z") / 1000;
const market: MarketRef = { address: "pool", name: "Kansas City vs Los Angeles R", category: "NFL", closeTime: kickoff - 300, legs: [{ ticker: "KXNFLGAME-26DEC03KCLAR-LAR", label: "Los Angeles R win" }] };

describe("matching pools to games", () => {
  it("splits a pool name into its two sides", () => {
    expect(poolTeams("Chelsea vs Liverpool")).toEqual(["Chelsea", "Liverpool"]);
    expect(poolTeams("Liverpool at Chelsea")).toEqual(["Liverpool", "Chelsea"]);
    expect(poolTeams("Road to the Super Bowl")).toBeNull();
    expect(poolTeams("Price of Solana + Bitcoin price")).toBeNull();
  });

  it("reads Kalshi's short team names", () => {
    expect(sameTeam("Los Angeles R", RAMS)).toBe(true);
    expect(sameTeam("Los Angeles R", CHARGERS)).toBe(false);
    expect(sameTeam("Bournemouth", team("1", "AFC Bournemouth", "AFC Bournemouth", "BOU"))).toBe(true);
    expect(sameTeam("New York I", team("2", "New York Islanders", "New York", "NYI"))).toBe(true);
  });

  it("finds the game near kickoff, in the pool's team order, and ignores other days", () => {
    const events = [event("old", "2026-11-20T01:15Z", RAMS, CHIEFS), event("e1", "2026-12-04T01:15Z", RAMS, CHIEFS), event("e2", "2026-12-04T01:15Z", CHARGERS, CHIEFS)];
    const hit = findEvent(events, market)!;
    expect(hit.event.id).toBe("e1");
    expect(hit.order).toEqual([1, 0]);
    expect(findEvent([events[0]], market)).toBeNull();
  });

  it("builds a summary in pool order with stats, leaders and plays mapped to teams", () => {
    const e = event("e1", "2026-12-04T01:15Z", RAMS, CHIEFS, "in", ["10", "17"]);
    const summary = {
      header: { competitions: [{ competitors: e.competitions[0].competitors }] },
      boxscore: {
        teams: [
          { team: RAMS, statistics: [{ label: "Total Yards", displayValue: "250" }] },
          { team: CHIEFS, statistics: [{ label: "Total Yards", displayValue: "310" }] },
        ],
      },
      leaders: [{ team: CHIEFS, leaders: [{ displayName: "Passing Yards", leaders: [{ athlete: { displayName: "P. Mahomes" }, displayValue: "201" }] }] }],
      plays: [{ text: "Touchdown", scoringPlay: true, team: { id: "12" }, clock: { displayValue: "4:12" }, period: { number: 3 } }],
      lastFiveGames: [{ team: { id: "14" }, events: [{ gameResult: "W", score: "20-10", opponent: { abbreviation: "SF" } }] }],
    };
    const d = gameDetail(summary, e, [1, 0], "NFL");
    expect(d.teams.map((t) => [t.abbr, t.score, t.home])).toEqual([
      ["KC", "17", false],
      ["LAR", "10", true],
    ]);
    expect(d.teamStats).toEqual([{ label: "Total Yards", values: ["310", "250"] }]);
    expect(d.leaders[0].players[0]).toEqual({ name: "P. Mahomes", value: "201" });
    expect(d.plays[0]).toMatchObject({ text: "Touchdown", scoring: true, team: 0, clock: "4:12", period: 3 });
    expect(d.teams[1].form).toEqual([{ result: "W", score: "20-10", opponent: "SF" }]);
  });

  it("serves scores for nearby games and hides the 0-0 before kickoff", async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ events: url.includes("dates=20261204") ? [event("e1", "2026-12-04T01:15Z", RAMS, CHIEFS)] : [] }));
    }) as typeof fetch;
    const s = sportsSource(fake, () => (kickoff - 3600) * 1000);
    const scores = await s.scores([market, { ...market, address: "far", closeTime: kickoff + 10 * 86_400 }]);
    expect(Object.keys(scores)).toEqual(["pool"]);
    expect(scores.pool.teams.map((t) => t.score)).toEqual([null, null]);
    expect(scores.pool.detail).toBe("Sat 7:00 PM");
    expect(urls.every((u) => u.includes("football/nfl/scoreboard"))).toBe(true);
  });
});
