import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEAGUES, parseKalshiEvent, parseLedger, type KalshiEvent } from "@predictorial/sdk";
import { openLedgerWrites, poolId, resultWrite, syntheticSource } from "../src/chain";
import { kickoffOf, planNflRace, planPointsGame, planSoccerGame, siblings } from "../src/plan";

const fixture = (t: string): KalshiEvent => parseKalshiEvent(JSON.parse(readFileSync(new URL(`./fixtures/${t}.json`, import.meta.url), "utf8")));
const league = (k: string) => LEAGUES.find((l) => l.key === k)!;
const marginal = (probs: number[], leg: number) => probs.reduce((s, p, w) => (((w >> leg) & 1) === 1 ? s + p : s), 0);

describe("points games (NBA: Washington vs Miami)", () => {
  const game = fixture("KXNBAGAME-26DEC03WASMIA");
  const plan = planPointsGame(league("NBA"), game, fixture("KXNBASPREAD-26DEC03WASMIA"), fixture("KXNBATOTAL-26DEC03WASMIA"))!;

  it("finds sibling events from the game ticker", () => {
    expect(siblings(league("NBA"), game.eventTicker)).toEqual({ spread: "KXNBASPREAD-26DEC03WASMIA", total: "KXNBATOTAL-26DEC03WASMIA", btts: null });
  });

  it("builds favourite, cover, over and high-over legs in plain words", () => {
    expect(plan.legs.map((l) => l.label)).toEqual(["Miami win", expect.stringMatching(/^Miami wins by over \d+\.5 points$/), expect.stringMatching(/^Over \d+\.5 points$/), expect.stringMatching(/^Over \d+\.5 points$/)]);
    expect(plan.legs.every((l) => !l.dflow)).toBe(true);
    expect(plan.valid.count()).toBe(9);
  });

  it("prices legs close to Kalshi", () => {
    const favMid = game.markets.find((m) => m.ticker.endsWith("-MIA"))!.mid!;
    const dogMid = game.markets.find((m) => m.ticker.endsWith("-WAS"))!.mid!;
    expect(marginal(plan.probs, 0)).toBeCloseTo(favMid / (favMid + dogMid), 1);
    expect(marginal(plan.probs, 1)).toBeGreaterThan(0.2);
    expect(marginal(plan.probs, 1)).toBeLessThan(marginal(plan.probs, 0));
    expect(marginal(plan.probs, 3)).toBeLessThan(marginal(plan.probs, 2));
  });

  it("closes five minutes before the estimated start", () => {
    expect(plan.kickoff).toBe(Date.parse("2026-12-04T00:25:00Z") / 1000);
    expect(kickoffOf({ ...game, markets: [] })).toBeNull();
  });

  it("skips a game whose team markets are not both priced", () => {
    const half = { ...game, markets: game.markets.map((m, i) => (i === 0 ? { ...m, mid: null } : m)) };
    expect(planPointsGame(league("NBA"), half, null, null)).toBeNull();
  });
});

describe("soccer (EPL: Chelsea vs Liverpool)", () => {
  const plan = planSoccerGame(league("EPL"), fixture("KXEPLGAME-26DEC05CFCLFC"), fixture("KXEPLTOTAL-26DEC05CFCLFC"), fixture("KXEPLBTTS-26DEC05CFCLFC"))!;

  it("uses home, away, over 2.5 and both-teams-score", () => {
    expect(plan.legs.map((l) => l.label)).toEqual(["Chelsea win", "Liverpool win", "Over 2.5 goals", "Both teams score"]);
    expect(plan.model).toBe("football");
  });

  it("never lets both teams win", () => {
    for (let w = 0; w < 16; w++) if ((w & 3) === 3) expect(plan.valid.contains(w)).toBe(false);
  });

  it("matches the 1X2 and total prices it was fitted to", () => {
    expect(marginal(plan.probs, 0)).toBeCloseTo(0.285 / (0.285 + 0.245 + 0.475), 1);
    expect(marginal(plan.probs, 2)).toBeCloseTo(0.645, 1);
  });
});

describe("NFL title race", () => {
  const team = (series: string, name: string, mid: number) => ({
    ticker: `${series}-27-${name.slice(0, 3).toUpperCase()}`,
    eventTicker: `${series}-27`,
    title: name,
    yesSubTitle: name,
    floorStrike: null,
    bid: mid,
    ask: mid,
    mid,
    status: "active",
    result: "",
    occurrence: null,
  });
  const ev = (series: string, ms: ReturnType<typeof team>[]): KalshiEvent => ({ eventTicker: `${series}-27`, seriesTicker: series, title: series, markets: ms });
  const afc = ev("KXNFLAFCCHAMP", [team("KXNFLAFCCHAMP", "Buffalo", 0.3), team("KXNFLAFCCHAMP", "Kansas City", 0.25), team("KXNFLAFCCHAMP", "Denver", 0.1)]);
  const nfc = ev("KXNFLNFCCHAMP", [team("KXNFLNFCCHAMP", "Philadelphia", 0.3), team("KXNFLNFCCHAMP", "Detroit", 0.2)]);
  const sb = ev("KXSB", [team("KXSB", "Buffalo", 0.17), team("KXSB", "Kansas City", 0.13), team("KXSB", "Denver", 0.05), team("KXSB", "Philadelphia", 0.16), team("KXSB", "Detroit", 0.1)]);
  const dflow = ["KXNFLAFCCHAMP:Buffalo", "KXNFLAFCCHAMP:Kansas City", "KXNFLNFCCHAMP:Philadelphia", "KXNFLNFCCHAMP:Detroit", "KXSB:Buffalo", "KXSB:Kansas City", "KXSB:Philadelphia", "KXSB:Detroit"].map((s, i) => {
    const [series, name] = s.split(":");
    return { series, name: `Yes ${name}`, ledger: `L${i}`, yesMint: `M${i}` };
  });

  it("picks the top two per conference that DFlow settles, with rules between legs", () => {
    const plan = planNflRace(afc, nfc, sb, dflow, 1_800_000_000)!;
    expect(plan.legs.map((l) => l.label)).toEqual([
      "Buffalo win the AFC",
      "Kansas City win the AFC",
      "Philadelphia win the NFC",
      "Detroit win the NFC",
      "Buffalo win the Super Bowl",
      "Kansas City win the Super Bowl",
      "Philadelphia win the Super Bowl",
      "Detroit win the Super Bowl",
    ]);
    expect(plan.legs[4].dflow).toEqual({ ledger: "L4", yesMint: "M4" });
    expect(plan.valid.contains(0b0001_0001)).toBe(true); // Buffalo wins AFC and the Super Bowl
    expect(plan.valid.contains(0b0001_0000)).toBe(false); // Super Bowl without the AFC
    expect(plan.valid.contains(0b0011_0101)).toBe(false); // two champions
    [0.3, 0.25, 0.3, 0.2, 0.17, 0.13, 0.16, 0.1].forEach((m, i) => expect(marginal(plan.probs, i)).toBeCloseTo(m, 4));
  });

  it("needs DFlow ledgers for every leg", () => {
    expect(planNflRace(afc, nfc, sb, dflow.slice(1), 1_800_000_000)).toBeNull();
  });
});

describe("game ledgers", () => {
  it("derives a stable source and pool id", () => {
    expect(syntheticSource("KXNBAGAME-26DEC03WASMIA-MIA")).toBe(syntheticSource("KXNBAGAME-26DEC03WASMIA-MIA"));
    expect(syntheticSource("A")).not.toBe(syntheticSource("B"));
    expect(poolId("KXNBAGAME-26DEC03WASMIA")).toBe(poolId("KXNBAGAME-26DEC03WASMIA"));
  });

  it("writes ledgers the AMM reads as open, then settled", () => {
    const source = syntheticSource("KXNBAGAME-26DEC03WASMIA-MIA");
    const data = new Uint8Array(568);
    for (const w of openLedgerWrites(source)) data.set(w.bytes, w.offset);
    expect(parseLedger(data)).toMatchObject({ yesMint: source, outcome: "pending", settled: 0 });

    for (const [result, outcome, payout] of [["yes", "yes", 10_000], ["no", "no", 0], ["void", "unexpected", 0]] as const) {
      const settled = data.slice();
      const w = resultWrite(result);
      settled.set(w.bytes, w.offset);
      expect(parseLedger(settled)).toMatchObject({ outcome, settled: 1, yesPayout: payout });
    }
  });
});
