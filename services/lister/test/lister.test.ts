import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEAGUES, parseKalshiEvent, parseLedger, type KalshiEvent } from "@predictorial/sdk";
import { openLedgerWrites, poolId, syntheticSource } from "../src/chain";
import { generateKeyPairSigner } from "@solana/kit";
import { Limits, transferChecked, transferSol } from "../src/faucet";
import { kickoffOf, pickProp, planNflRace, planPointsGame, planSoccerGame, playerTeam, siblings } from "../src/plan";

const fixture = (t: string): KalshiEvent => parseKalshiEvent(JSON.parse(readFileSync(new URL(`./fixtures/${t}.json`, import.meta.url), "utf8")));
const league = (k: string) => LEAGUES.find((l) => l.key === k)!;
const marginal = (probs: number[], leg: number) => probs.reduce((s, p, w) => (((w >> leg) & 1) === 1 ? s + p : s), 0);

describe("points games (NBA: Washington vs Miami)", () => {
  const game = fixture("KXNBAGAME-26DEC03WASMIA");
  const plan = planPointsGame(league("NBA"), game, fixture("KXNBASPREAD-26DEC03WASMIA"), fixture("KXNBATOTAL-26DEC03WASMIA"))!;

  it("finds sibling events from the game ticker", () => {
    expect(siblings(league("NBA"), game.eventTicker)).toEqual({ spread: "KXNBASPREAD-26DEC03WASMIA", total: "KXNBATOTAL-26DEC03WASMIA", btts: null, props: "KXNBAPTS-26DEC03WASMIA" });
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
    capStrike: null,
    strikeType: "",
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

  it("writes ledgers the AMM reads as open", () => {
    const source = syntheticSource("KXNBAGAME-26DEC03WASMIA-MIA");
    const data = new Uint8Array(568);
    for (const w of openLedgerWrites(source)) data.set(w.bytes, w.offset);
    expect(parseLedger(data)).toMatchObject({ yesMint: source, outcome: "pending", settled: 0 });
    // Results land through propose_result / finalize_result (see programs/ledger-mirror/tests).
  });
});

describe("faucet", () => {
  it("allows one claim per wallet a day and undoes failed ones", () => {
    const l = new Limits(10, 3);
    const t = 1_800_000_000_000;
    expect(l.check("w1", "ip", t)).toBeNull();
    const at = l.record("w1", "ip", t);
    expect(l.check("w1", "ip", t + 1000)).toMatch(/already got test USDC/);
    expect(l.check("w1", "ip", t + 25 * 3600_000)).toBeNull();
    l.forget("w1", "ip", at);
    expect(l.check("w1", "ip", t + 1000)).toBeNull();
  });

  it("limits claims per IP and per day", () => {
    const l = new Limits(4, 2);
    const t = 1_800_000_000_000;
    l.record("a", "ip1", t);
    l.record("b", "ip1", t);
    expect(l.check("c", "ip1", t)).toMatch(/this network/);
    l.record("c", "ip2", t);
    l.record("d", "ip3", t);
    expect(l.check("e", "ip4", t)).toMatch(/today's test USDC/);
  });

  it("encodes transfers the way the token and system programs expect", async () => {
    const signer = await generateKeyPairSigner();
    const to = (await generateKeyPairSigner()).address;
    const tc = transferChecked(to, to, to, signer, 1_000_000_000n);
    expect([...tc.data!]).toEqual([12, 0, 202, 154, 59, 0, 0, 0, 0, 6]);
    const sol = transferSol(signer, to, 10_000_000n);
    expect([...sol.data!]).toEqual([2, 0, 0, 0, 128, 150, 152, 0, 0, 0, 0, 0]);
  });
});

describe("player props (NBA: Philadelphia vs Atlanta)", () => {
  const game = fixture("KXNBAGAME-26DEC04PHIATL");
  const props = fixture("KXNBAPTS-26DEC04PHIATL");
  const plan = planPointsGame(league("NBA"), game, fixture("KXNBASPREAD-26DEC04PHIATL"), fixture("KXNBATOTAL-26DEC04PHIATL"), props)!;
  const without = planPointsGame(league("NBA"), game, fixture("KXNBASPREAD-26DEC04PHIATL"), fixture("KXNBATOTAL-26DEC04PHIATL"))!;

  it("adds one star points line per team after the game legs", () => {
    const extra = plan.legs.slice(without.legs.length);
    expect(extra.length).toBe(2);
    expect(plan.legs.length).toBeLessThanOrEqual(8);
    for (const l of extra) expect(l.label).toMatch(/^.+ \d+\+ points$/);
    const teams = extra.map((l) => playerTeam(props.markets.find((m) => m.ticker === l.ticker)!, "PHI", "ATL"));
    expect(new Set(teams)).toEqual(new Set(["PHI", "ATL"]));
  });

  it("prices each prop at Kalshi's mid and leaves the game legs as they were", () => {
    without.legs.forEach((_, i) => expect(marginal(plan.probs, i)).toBeCloseTo(marginal(without.probs, i), 4));
    plan.legs.slice(without.legs.length).forEach((l, j) => {
      const m = props.markets.find((x) => x.ticker === l.ticker)!;
      expect(marginal(plan.probs, without.legs.length + j)).toBeCloseTo(m.mid!, 4);
      expect(m.mid!).toBeGreaterThanOrEqual(0.35);
      expect(m.mid!).toBeLessThanOrEqual(0.65);
    });
    expect(plan.valid.count()).toBe(without.valid.count() * 4);
  });

  it("skips props with a wide or one-sided book", () => {
    const thin = { ...props, markets: props.markets.map((m) => ({ ...m, bid: 0.1, ask: 0.9 })) };
    expect(pickProp(thin, league("NBA").props!, "PHI", "ATL")).toBeNull();
  });
});
