// Lister: keeps live Kalshi games listed as funded pools on devnet and posts
// their results to the game ledgers; also creates DFlow-settled futures pools.
//
//   lister run --keypair services.json [--leagues NBA,NFL,NHL,EPL,UCL] [--per-day 3] [--per-league 9]
//              [--horizon-hours 72] [--deposit 2000] [--interval 900] [--results-interval 120] [--once]
//   lister plan [--leagues ...]                      print what would be listed, touch nothing
//   With PORT set (Railway sets it when the service has a domain), `run` also serves the test USDC
//   faucet: POST /faucet {"address"} (see src/faucet.ts). FAUCET_MINT overrides the beta USDC mint.
//   lister futures --keypair services.json [--deposit 10000] [--close 2027-01-09T18:00:00Z] [--dry-run]
//
// RPC_URL / WS_URL point at devnet; MAINNET_RPC_URL is read for DFlow futures.
import { address, createSolanaRpc } from "@solana/kit";
import { fetchAllLegs, LEAGUES, type League } from "@predictorial/sdk";
import { arg, connect, every, flag, loadSigner, log } from "@predictorial/service-common";
import { createPool, postResult, reclaimLiquidity, type Ctx } from "./chain";
import { openDflowMarkets } from "./dflow";
import { DEFAULT_FAUCET, startFaucet } from "./faucet";
import * as kalshi from "./kalshi";
import { CLOSE_MARGIN, planNflRace, planPointsGame, planSoccerGame, siblings, type PoolPlan } from "./plan";

const cmd = process.argv[2];
const usd = (x: string) => BigInt(Math.round(Number(x) * 1e6));

/** UTC calendar day of a game, so the board can page through today, tomorrow and the day after. */
const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

async function upcomingPlans(leagues: League[], perLeague: number, horizonHours: number, perDay = perLeague): Promise<PoolPlan[]> {
  const now = Date.now() / 1000;
  const plans: PoolPlan[] = [];
  for (const league of leagues) {
    const games = await kalshi.openEvents(league.game);
    const soon = games
      .map((g) => ({ g, plan: null as PoolPlan | null }))
      .filter(({ g }) => {
        const t = g.markets[0]?.occurrence;
        return t !== null && t !== undefined && t - 3 * 3600 > now + 2 * 3600 && t - 3 * 3600 < now + horizonHours * 3600;
      })
      .sort((a, b) => a.g.markets[0].occurrence! - b.g.markets[0].occurrence!);
    let taken = 0;
    const byDay = new Map<string, number>();
    for (const { g } of soon) {
      if (taken >= perLeague) break;
      const day = dayOf(g.markets[0].occurrence! - 3 * 3600);
      if ((byDay.get(day) ?? 0) >= perDay) continue;
      const sib = siblings(league, g.eventTicker);
      const plan =
        league.sport === "points"
          ? planPointsGame(league, g, sib.spread ? await kalshi.event(sib.spread) : null, await kalshi.event(sib.total), sib.props ? await kalshi.event(sib.props).catch(() => null) : null)
          : planSoccerGame(league, g, await kalshi.event(sib.total), sib.btts ? await kalshi.event(sib.btts) : null);
      const start = plan && (await kalshi.startTime(g.eventTicker));
      if (plan && start) plan.kickoff = start - CLOSE_MARGIN;
      // The estimate above can land on the wrong side of midnight; count by the real kickoff.
      const kickDay = plan ? dayOf(plan.kickoff) : day;
      if (plan && (byDay.get(kickDay) ?? 0) >= perDay) continue;
      if (plan && plan.kickoff > now + 3600) {
        plans.push(plan);
        taken++;
        byDay.set(kickDay, (byDay.get(kickDay) ?? 0) + 1);
      } else log("lister", "game skipped: not enough priced markets", { event: g.eventTicker });
    }
  }
  return plans;
}

const leagues = (arg("leagues", "NBA,NFL,NHL,EPL,UCL") ?? "").split(",").map((k) => LEAGUES.find((l) => l.key === k.trim())).filter((l): l is League => !!l);
// Up to --per-day games per league on each of the next three days, so every day on the board has games.
const perDay = Number(arg("per-day", "3"));
const perLeague = Number(arg("per-league", "9"));
const horizon = Number(arg("horizon-hours", "72"));

if (cmd === "plan") {
  for (const p of await upcomingPlans(leagues, perLeague, horizon, perDay))
    console.log(JSON.stringify({ name: p.name, category: p.category, kickoff: new Date(p.kickoff * 1000).toISOString(), model: p.model, states: p.valid.count(), legs: p.legs.map((l) => l.label) }));
} else if (cmd === "run") {
  const ctx: Ctx = { conn: connect(), operator: await loadSigner(arg("keypair")!) };
  const deposit = usd(arg("deposit", "2000")!);
  const once = flag("once");
  if (process.env.PORT && !once) {
    const mint = address(process.env.FAUCET_MINT ?? "6w9qAX6stRSris9znvsyfSsCxM6iWvtzcCyZqgiiyckU");
    startFaucet(ctx.conn, ctx.operator, { ...DEFAULT_FAUCET, mint }, Number(process.env.PORT));
  }

  const discover = async () => {
    for (const plan of await upcomingPlans(leagues, perLeague, horizon, perDay)) {
      try {
        await createPool(ctx, plan, deposit);
      } catch (e) {
        log("lister", "pool failed", { name: plan.name, error: String(e).slice(0, 300) });
      }
    }
  };
  const results = async () => {
    const now = Date.now() / 1000;
    for (const { leg } of await fetchAllLegs(ctx.conn.rpc)) {
      if (leg.kickoff > now) continue;
      const m = await kalshi.market(leg.ticker);
      if (!m || m.status === "active" || m.result === "") continue;
      try {
        await postResult(ctx, leg.ticker, leg.ledger, m.result);
      } catch (e) {
        log("lister", "result failed", { ticker: leg.ticker, error: String(e).slice(0, 300) });
      }
    }
    await reclaimLiquidity(ctx).catch((e) => log("lister", "reclaim failed", { error: String(e).slice(0, 300) }));
  };
  await Promise.all([
    every(Number(arg("interval", "900")) * 1000, "lister", discover, once),
    every(Number(arg("results-interval", "120")) * 1000, "lister-results", results, once),
  ]);
} else if (cmd === "futures") {
  const mainnet = createSolanaRpc(process.env.MAINNET_RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const [afc, nfc, sb] = await Promise.all(["KXNFLAFCCHAMP", "KXNFLNFCCHAMP", "KXSB"].map((s) => kalshi.openEvents(s)));
  const dflow = await openDflowMarkets(mainnet, new Set(["KXNFLAFCCHAMP", "KXNFLNFCCHAMP", "KXSB"]));
  log("lister", "dflow futures found", { markets: dflow.length });
  const close = Date.parse(arg("close", "2027-01-09T18:00:00Z")!) / 1000;
  const plan = afc[0] && nfc[0] && sb[0] ? planNflRace(afc[0], nfc[0], sb[0], dflow, close) : null;
  if (!plan) throw new Error("could not build the NFL race: missing Kalshi events or DFlow ledgers");
  console.log(JSON.stringify({ name: plan.name, states: plan.valid.count(), legs: plan.legs.map((l) => ({ label: l.label, ticker: l.ticker, ledger: l.dflow?.ledger })) }, null, 1));
  if (!flag("dry-run")) {
    const ctx: Ctx = { conn: connect(), operator: await loadSigner(arg("keypair")!) };
    const cluster = await createPool(ctx, plan, usd(arg("deposit", "10000")!));
    log("lister", "futures pool ready", { cluster });
  }
} else {
  console.error("usage: lister <run|plan|futures> ...");
  process.exit(1);
}
