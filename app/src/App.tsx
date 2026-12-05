import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  IconCheck,
  IconCoins,
  IconDeviceGamepad2,
  IconFlame,
  IconHelpCircle,
  IconMenu2,
  IconReceipt,
  IconChartLine,
  IconScale,
  IconSearch,
  IconStar,
  IconTrophy,
  IconX,
} from "@tabler/icons-react";
import { livePhase, noLabel, OutcomeSet, tradingEnd, type Quote } from "@predictorial/sdk";
import { ClockBar, SettlePanel } from "./components/Controls";
import { Positions } from "./components/Positions";
import { WalletButton } from "./components/WalletButton";
import { NamePrompt } from "./components/NamePrompt";
import { useFaucet } from "./chain/faucet";
import { useOnboarding, type OnboardingStep } from "./chain/onboarding";
import { useDevnetAccount, useUsdcBalance } from "./chain/useTx";
import {
  CATEGORIES,
  clockTime,
  displayName,
  kickoffClock,
  liveOpen,
  phaseOf,
  teamsOf,
  useMarkets,
  useNow,
  type Market,
} from "./data/markets";
import { isFollowed, useFavourites } from "./data/favourites";
import { legsOf, usePool } from "./data/pool";
import { useGameInfo, useScores, type ScoreLine } from "./data/sports";
import { href, useRoute, type Route } from "./route";
import { emptySelection, type Pick, type Selection } from "./sim/combo";
import { createDemoSim } from "./sim/demo";
import { applyQuote, cashOut, crowdFlow, isOpen, marginals, setClock, settle, walletOf, YOU, type LegInfo, type Sim } from "./sim/engine";
import { shares, usdc } from "./format";
import { BetSlip, type Carry, type SlipPool } from "./ui/BetSlip";
import { CategoryIcon, compactUsd, Money, StatePill } from "./ui/bits";
import { GamePage, type GameView } from "./ui/GamePage";
import { GameExtras } from "./ui/GameSections";
import { Proof } from "./ui/Proof";
import { Risks } from "./ui/Risks";
import { Empty, Home } from "./ui/Home";
import { HowItWorks } from "./ui/HowItWorks";
import { MyBets } from "./ui/MyBets";
import { Mark } from "./ui/Mark";
import { Landing } from "./ui/Landing";
import { featuredMarket, featuredPicks } from "./ui/Hero";
import { Group, Leaders, Profile, type OnCopy } from "./ui/Social";

interface Slip {
  address: string | null;
  picks: Pick[];
  /** A bet being swapped or winnings being rolled through this slip. */
  carry?: Carry | null;
  /** The bettor whose slip this copies; their wallet earns the referral fee. */
  ref?: string | null;
}

const FAUCET_AMOUNT = "1,000";

export function App() {
  const route = useRoute();
  const now = useNow(15_000);
  const { markets, error } = useMarkets();
  const [query, setQuery] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [practiceOrigin, setPracticeOrigin] = useState<Sim>(() => createDemoSim());
  const [practice, setPractice] = useState<Sim>(practiceOrigin);
  // Practice keeps its own slip, so practice picks never show up on the live book.
  const [liveSlip, setLiveSlip] = useState<Slip>({ address: null, picks: [] });
  const [practiceSlip, setPracticeSlip] = useState<Slip>({ address: null, picks: [] });
  const [stake, setStake] = useState("10");
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => setDrawer(false), [route]);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  // A shared combo link (#/c/<pool>/<set>[/<stake>]) fills the slip, then shows the game.
  useEffect(() => {
    if (route.page !== "combo" || !markets) return;
    const m = markets.find((x) => x.address === route.cluster);
    const picks = m ? OutcomeSet.fromHex(route.set).picks(m.legs.length, OutcomeSet.fromHex(route.set)) : null;
    if (!m || !picks) {
      setNotice("That shared combo isn't on the board any more.");
      window.location.replace(href({ page: "home" }));
      return;
    }
    setLiveSlip({ address: m.address, picks: picks.map((p) => (p === null ? null : p ? "yes" : "no")), ref: route.ref ?? null });
    if (route.amount) setStake(String(route.amount));
    window.location.replace(href({ page: "market", address: m.address }));
  }, [route, markets]);

  // New wallets get test USDC on connect; once it lands, a starter combo goes in an empty slip.
  const starter = featuredMarket(markets ?? [], now);
  const [starterAddress, setStarterAddress] = useState<string | null>(null);
  const slipBusy = !!liveSlip.address && liveSlip.picks.some(Boolean);
  const onFunded = useCallback(() => {
    if (!starter || slipBusy) {
      setNotice("1,000 test USDC landed. You're ready to bet.");
      return;
    }
    setLiveSlip({ address: starter.address, picks: featuredPicks(starter) });
    setStarterAddress(starter.address);
    setStake("10");
    setNotice("1,000 test USDC landed. A starter combo is in your slip: change any pick, or place it.");
  }, [starter, slipBusy]);
  const onboarding = useOnboarding(onFunded);

  const routeMarket = route.page === "market" ? markets?.find((m) => m.address === route.address) : undefined;
  const favourites = useFavourites();
  // Live data for the game on screen: every 15 s from an hour before kickoff until it settles.
  const routePlaying = !!routeMarket && routeMarket.status !== "settled" && routeMarket.status !== "voided" && routeMarket.closeTime - now < 3600;
  const gameInfo = useGameInfo(routeMarket?.address ?? null, routePlaying);
  const inPractice = route.page === "practice" || route.page === "how";
  const slip = inPractice ? practiceSlip : liveSlip;
  const setSlip = inPractice ? setPracticeSlip : setLiveSlip;
  const slipMarket = liveSlip.address ? markets?.find((m) => m.address === liveSlip.address) : undefined;
  const slipPool = usePool(slipMarket);
  // The game page shows the same pool as the slip most of the time; load it once either way.
  const pagePool = usePool(routeMarket && routeMarket.address !== slipMarket?.address ? routeMarket : undefined);
  const pageSim = routeMarket ? (routeMarket.address === slipMarket?.address ? slipPool.sim : pagePool.sim) : null;

  const pool: SlipPool | null = !slip.address
    ? null
    : slip.address === practice.address
      ? { mode: "practice", address: practice.address, title: `Practice · ${practice.title}`, sim: practice, error: null }
      : { mode: "live", address: slip.address, title: slipMarket ? displayName(slipMarket) : "Loading…", sim: slipPool.sim, error: slipPool.error };

  /** Toggle a pick. Combos stay inside one pool, so a pick from another pool starts a new slip. */
  const pick = (address: string, numLegs: number, leg: number, side: "yes" | "no", title: string) => {
    (address === practice.address ? setPracticeSlip : setLiveSlip)((s) => {
      if (s.address !== address) {
        if (s.address && s.picks.some(Boolean)) setNotice(`New slip for ${title}. Combos are priced inside one game.`);
        const picks: Pick[] = new Array(numLegs).fill(null);
        picks[leg] = side;
        // Winnings can roll into any game; an edit belongs to its own game. A copied slip's referral stays with its game.
        return { address, picks, carry: s.carry?.kind === "roll" ? s.carry : null, ref: null };
      }
      const picks = [...s.picks];
      picks[leg] = picks[leg] === side ? null : side;
      return { ...s, address, picks };
    });
  };
  const pickMarket = (m: Market, leg: number, side: "yes" | "no" = "yes") => pick(m.address, m.legs.length, leg, side, displayName(m));
  const copyBet: OnCopy = (m, picks, ref) => {
    setLiveSlip({ address: m.address, picks, ref });
    setNotice("Bet copied into your slip. Set your stake and place it.");
    window.location.hash = href({ page: "market", address: m.address });
  };

  const practiceBuy = (set: OutcomeSet, q: Quote, label: string): string | null => {
    const r = applyQuote(practice, YOU, set, "buy", q);
    if (!r.ok) return r.reason;
    setPractice(r.sim);
    return `Bet placed: ${shares(q.shares)} shares of ${label} for ${usdc(q.total)} practice USDC.`;
  };
  const restartPractice = (next: Sim) => {
    setPracticeOrigin(next);
    setPractice(next);
    setPracticeSlip({ address: null, picks: [] });
  };

  const counts = useMemo(() => {
    const by: Record<string, number> = {};
    let live = 0;
    for (const m of markets ?? []) {
      const ph = phaseOf(m, now);
      if (ph === "upcoming" || liveOpen(m, now)) by[m.category] = (by[m.category] ?? 0) + 1;
      if (ph === "inplay") live++;
    }
    return { by, live };
  }, [markets, now]);

  const slipCount = slip.picks.filter(Boolean).length;
  const scores = useScores(counts.live > 0);
  const followed = useMemo(() => (markets ?? []).filter((m) => isFollowed(favourites.favs, m.address, teamsOf(m))).length, [markets, favourites.favs]);

  if (route.page === "landing") {
    return (
      <>
        <Landing
          markets={markets}
          error={error}
          now={now}
          onBetCombo={(m, picks) => {
            setLiveSlip({ address: m.address, picks });
            window.location.hash = href({ page: "market", address: m.address });
          }}
        />
        <NamePrompt />
      </>
    );
  }

  return (
    <div className={`shell ${slipCount ? "with-picks" : ""}`}>
      <Sidebar route={route} counts={counts} followed={followed} open={drawer} onClose={() => setDrawer(false)} />
      <div className="main-col">
        <TopBar query={query} onQuery={setQuery} onMenu={() => setDrawer(true)} route={route} />
        <main className="content" id="main">
          {(route.page === "home" || route.page === "favourites") && (
            <Home
              favourites={route.page === "favourites"}
              scores={scores.data}
              markets={markets}
              error={error}
              now={now}
              query={query}
              category={route.page === "home" ? route.category : undefined}
              live={route.page === "home" ? route.live : undefined}
              slip={slip}
              onPick={(m, i) => pickMarket(m, i)}
              onBetCombo={(m, picks) => {
                setSlip({ address: m.address, picks });
                window.location.hash = href({ page: "market", address: m.address });
              }}
              balanceCta={<StartCta step={onboarding.step} message={onboarding.faucet.message} starter={starterAddress && liveSlip.address === starterAddress ? starterAddress : null} />}
            />
          )}
          {route.page === "market" &&
            (routeMarket ? (
              <GamePage
                view={{
                  ...liveView(routeMarket, pageSim, Math.max(now, pageSim?.now ?? 0)),
                  score: scoreView(gameInfo.data?.kind === "game" ? gameInfo.data : (scores.data?.[routeMarket.address] ?? null)),
                }}
                picks={slip.address === routeMarket.address ? slip.picks : null}
                onPick={(i, side) => pickMarket(routeMarket, i, side)}
                back={{ href: href({ page: "home", category: routeMarket.category }), label: routeMarket.category }}
                follow={{
                  game: favourites.hasGame(routeMarket.address),
                  onGame: () => favourites.toggle("games", routeMarket.address),
                  team: favourites.hasTeam,
                  onTeam: (t) => favourites.toggle("teams", t),
                }}
              >
                <GameExtras
                  market={routeMarket}
                  labels={legsOf(routeMarket).map((l) => l.yesLabel)}
                  teams={teamsOf(routeMarket)}
                  info={gameInfo.data}
                  now={now}
                />
              </GamePage>
            ) : markets ? (
              <Empty title="Market not found">
                It may have settled and been removed. <a href="#/sports">Back to all games</a>
              </Empty>
            ) : (
              <div className="skeleton-card game-skel" />
            ))}
          {route.page === "bets" && (
            <MyBets
              markets={markets}
              now={now}
              onCarry={(carry, picks) => {
                setLiveSlip({ address: carry.kind === "edit" ? carry.position.cluster : null, picks: picks ?? [], carry });
                window.location.hash = carry.kind === "edit" ? `#/m/${carry.position.cluster}` : "#/sports";
              }}
            />
          )}
          {route.page === "profile" && <Profile key={route.address} address={route.address} markets={markets} now={now} onCopy={copyBet} />}
          {route.page === "leaders" && <Leaders />}
          {route.page === "risks" && <Risks />}
          {route.page === "proof" && <Proof />}
          {route.page === "group" && <Group key={route.id} id={route.id} />}
          {route.page === "practice" && (
            <GamePage
              view={practiceView(practice)}
              picks={slip.address === practice.address ? slip.picks : null}
              onPick={(i, side) => pick(practice.address, practice.cluster.numLegs, i, side, practice.title)}
            >
              <section className="panel practice-tools">
                <h3>Practice controls</h3>
                <p className="fine">Move the clock toward kickoff, let other bettors trade, then settle the game to see payouts. Nothing here touches the chain.</p>
                <ClockBar
                  sim={practice}
                  onClock={(t) => setPractice(setClock(practice, t))}
                  onCrowd={(n) => setPractice(crowdFlow(practice, n))}
                  onReset={() => restartPractice(createDemoSim(practiceOrigin.lpDeposit))}
                />
              </section>
              <div className="how-grid">
                <section className="panel">
                  <h3>Your practice bets</h3>
                  <Positions sim={practice} onCashOut={(s) => {
                    const r = cashOut(practice, YOU, s);
                    if (r.ok) setPractice(r.sim);
                    else setNotice(r.reason);
                  }} />
                </section>
                <section className="panel">
                  <h3>Final score</h3>
                  <SettlePanel key={String(practice.settlement?.state ?? "")} sim={practice} onSettle={(w) => setPractice(settle(practice, w))} />
                </section>
              </div>
            </GamePage>
          )}
          {route.page === "how" && (
            <HowItWorks
              sim={practice}
              selection={slip.address === practice.address ? { picks: slip.picks } : emptySelection(practice.cluster.numLegs)}
              onSelection={(s: Selection) => setSlip({ address: practice.address, picks: s.picks })}
              onRestart={(d) => restartPractice(createDemoSim(d))}
            />
          )}
          <footer className="foot">
            Ordo devnet beta. Bets use free test USDC on Solana devnet, never real money. Prices are anchored to Kalshi; game results come from Kalshi and
            the NFL title race settles from DFlow's onchain ledgers.{" "}
            <a href="#/risks">Rules and risks</a> ·{" "}
            <a href="https://github.com/thomasdevving/ordo/issues/new?template=beta-feedback.yml" target="_blank" rel="noreferrer">
              Tell us how it went
            </a>
            .
          </footer>
        </main>
      </div>
      <BetSlip
        pool={pool}
        picks={slip.picks}
        onRemove={(i) => setSlip((s) => ({ ...s, picks: s.picks.map((p, j) => (j === i ? null : p)) }))}
        onClear={() => setSlip({ address: null, picks: [] })}
        carry={inPractice ? null : (liveSlip.carry ?? null)}
        onDropCarry={() => setLiveSlip((s) => ({ ...s, carry: null }))}
        copiedFrom={inPractice ? null : (liveSlip.ref ?? null)}
        stake={stake}
        onStake={setStake}
        onPracticeBuy={practiceBuy}
        practiceBalance={walletOf(practice, YOU) ?? 0n}
        faucet={<FaucetButton block />}
        onPlaced={() => slipPool.refresh()}
      />
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
      <NamePrompt />
    </div>
  );
}

/** The header score once a game has started. */
function scoreView(s: ScoreLine | null): GameView["score"] {
  if (!s || s.state === "pre") return null;
  return {
    scores: [s.teams[0].score, s.teams[1].score],
    detail: s.detail,
    live: s.state === "in",
    winner: [s.teams[0].winner, s.teams[1].winner],
  };
}

function liveView(m: Market, sim: Sim | null, now: number): GameView {
  const prices = sim ? marginals(sim) : m.legs.map((l) => l.price);
  const legs = sim?.legs ?? legsOf(m);
  const phase = phaseOf(m, now);
  // The pool's own accounts are fresher than /markets; prefer them for the live state.
  const live = sim?.live ?? null;
  const until = live?.liveUntil ?? m.live?.until ?? m.closeTime;
  const inPlayLive = phase === "inplay" && liveOpen(m, now) && (!sim || now < tradingEnd(sim.cluster, live));
  const feePct = ((live?.liveFeeBps ?? m.live?.feeBps ?? 0) / 100).toFixed(live?.liveFeeBps && live.liveFeeBps % 100 ? 1 : 0);
  const state = sim && live ? livePhase(sim.cluster, live, now) : null;
  const notice: GameView["notice"] = !inPlayLive
    ? m.live && phase === "upcoming"
      ? { tone: "live", text: "Live betting stays open after kickoff, with prices that follow the game." }
      : undefined
    : state === "paused"
      ? { tone: "wait", text: "Betting is paused for a moment while prices catch up with the game." }
      : state === "stale"
        ? { tone: "wait", text: "Waiting for a fresh price from the game. Betting resumes in a few seconds." }
        : { tone: "live", text: `Live betting: prices follow the game every few seconds. In-play bets carry a ${feePct}% extra fee.` };
  return {
    title: displayName(m),
    category: m.category,
    teams: teamsOf(m),
    pill: <StatePill market={m} now={now} paused={live ? live.suspended : undefined} />,
    when:
      phase === "upcoming"
        ? `Kickoff ${kickoffClock(m.closeTime)} · ${m.live ? "live betting in play" : "betting closes at kickoff"}`
        : inPlayLive
          ? `Kicked off ${kickoffClock(m.closeTime)} · live betting until ${clockTime(until)} at the latest`
          : `Kicked off ${kickoffClock(m.closeTime)}`,
    legs,
    prices,
    open: (phase === "upcoming" || inPlayLive) && !!sim,
    notice,
    closedNote:
      phase === "inplay"
        ? m.live
          ? "Live betting has ended for this game. The pool settles from the official result after the final whistle."
          : "This game is in play, so betting is closed. The pool settles from the official result after the final whistle."
        : phase === "final"
          ? "This game is settled. Winning bets can be claimed from My bets."
          : phase === "void"
            ? "This pool was voided and every bet is refunded. Claim yours from My bets."
            : sim
              ? undefined
              : "Loading the pool from devnet…",
    facts: [
      { k: "Pool", v: compactUsd(m.cash) },
      { k: "Bets placed", v: String(m.trades) },
      { k: "Picks", v: String(m.legs.length) },
      ...hedgeFact(m, legs),
    ],
  };
}

/** The vault's cover, when the keeper has hedged this pool: tokens that pay $1 each if that pick lands. */
function hedgeFact(m: Market, legs: LegInfo[]): GameView["facts"] {
  const held = m.hedge?.held.filter((h) => h.tokens > 0n && legs[h.leg]) ?? [];
  if (!held.length) return [];
  const top = held.reduce((a, b) => (b.tokens > a.tokens ? b : a));
  const label = top.side === "yes" ? legs[top.leg].yesLabel : noLabel(legs[top.leg].yesLabel);
  return [
    {
      k: "Vault hedge",
      v: (
        <span title="The pool's vault bought single-pick tokens that pay $1 each if this pick lands, so a run of bets on one outcome can't drain it.">
          {compactUsd(top.tokens)} if {label}
          {held.length > 1 ? ` +${held.length - 1}` : ""}
        </span>
      ),
    },
  ];
}

function practiceView(sim: Sim): GameView {
  const open = isOpen(sim);
  return {
    title: sim.title,
    category: "Premier League",
    teams: ["Wolves", "Arsenal"],
    pill: <span className="pill soon">{sim.settlement ? "Practice · final" : open ? "Practice game" : "Practice · closed"}</span>,
    when: "A simulated Premier League game with a 1,000 USDC practice wallet. Nothing is sent onchain.",
    legs: sim.legs,
    prices: marginals(sim),
    open,
    closedNote: sim.settlement ? "Settled. Restart from the practice controls to play again." : "Kickoff reached; betting is closed. Settle the game below.",
    facts: [
      { k: "Pool", v: compactUsd(sim.cluster.cash) },
      { k: "Bets placed", v: String(sim.trades.length) },
      { k: "Wallet", v: <Money v={walletOf(sim, YOU) ?? 0n} /> },
    ],
  };
}

function NavLink({ to, active, icon, children, badge, live }: { to: Route; active: boolean; icon: ReactNode; children: ReactNode; badge?: number; live?: boolean }) {
  return (
    <a className={`nav ${active ? "on" : ""}`} href={href(to)} aria-current={active ? "page" : undefined}>
      {icon}
      <span>{children}</span>
      {badge ? <span className={`nav-badge ${live ? "live" : ""}`}>{badge}</span> : null}
    </a>
  );
}

function Sidebar({ route, counts, followed, open, onClose }: { route: Route; counts: { by: Record<string, number>; live: number }; followed: number; open: boolean; onClose: () => void }) {
  const is = (r: Route) => href(r) === href(route);
  return (
    <>
      <div className={`scrim ${open ? "on" : ""}`} onClick={onClose} aria-hidden />
      <nav className={`side ${open ? "open" : ""}`} aria-label="Main">
        <div className="side-head">
          <a className="brand" href="#/">
            <Mark />
            Ordo
          </a>
          <button type="button" className="icon-btn side-close" onClick={onClose} aria-label="Close menu">
            <IconX size={20} />
          </button>
        </div>
        <NavLink to={{ page: "home" }} active={is({ page: "home" })} icon={<IconFlame size={20} stroke={1.75} />}>
          Top
        </NavLink>
        <NavLink to={{ page: "home", live: true }} active={is({ page: "home", live: true })} icon={<span className="dot live-dot" aria-hidden />} badge={counts.live} live>
          In play
        </NavLink>
        <NavLink to={{ page: "favourites" }} active={route.page === "favourites"} icon={<IconStar size={20} stroke={1.75} />} badge={followed}>
          Favourites
        </NavLink>
        <p className="side-label">Sports</p>
        {CATEGORIES.map((c) => (
          <NavLink key={c} to={{ page: "home", category: c }} active={is({ page: "home", category: c })} icon={<CategoryIcon category={c} size={20} />} badge={counts.by[c]}>
            {c}
          </NavLink>
        ))}
        <p className="side-label">You</p>
        <NavLink to={{ page: "bets" }} active={route.page === "bets"} icon={<IconReceipt size={20} stroke={1.75} />}>
          My bets
        </NavLink>
        <NavLink to={{ page: "leaders" }} active={route.page === "leaders" || route.page === "group"} icon={<IconTrophy size={20} stroke={1.75} />}>
          Leaderboard
        </NavLink>
        <NavLink to={{ page: "practice" }} active={route.page === "practice"} icon={<IconDeviceGamepad2 size={20} stroke={1.75} />}>
          Practice
        </NavLink>
        <NavLink to={{ page: "how" }} active={route.page === "how"} icon={<IconHelpCircle size={20} stroke={1.75} />}>
          How it works
        </NavLink>
        <NavLink to={{ page: "risks" }} active={route.page === "risks"} icon={<IconScale size={20} stroke={1.75} />}>
          Rules and risks
        </NavLink>
        <NavLink to={{ page: "proof" }} active={route.page === "proof"} icon={<IconChartLine size={20} stroke={1.75} />}>
          Proof
        </NavLink>
        <div className="side-foot">
          <span className="devnet">Devnet beta</span>
          <p>Test USDC only. Nothing here is real money.</p>
        </div>
      </nav>
    </>
  );
}

function TopBar({ query, onQuery, onMenu, route }: { query: string; onQuery: (q: string) => void; onMenu: () => void; route: Route }) {
  const { account } = useDevnetAccount();
  const { balance } = useUsdcBalance(account?.address);
  return (
    <header className="topbar">
      <button type="button" className="icon-btn menu-btn" onClick={onMenu} aria-label="Open menu">
        <IconMenu2 size={22} />
      </button>
      <a className="brand top-brand" href="#/" aria-label="Ordo home">
        <Mark />
      </a>
      <label className="search">
        <IconSearch size={18} aria-hidden />
        <input
          type="search"
          placeholder="Search teams, games or picks"
          value={query}
          onChange={(e) => {
            onQuery(e.target.value);
            if (route.page !== "home" && e.target.value) window.location.hash = "#/sports";
          }}
          aria-label="Search markets"
        />
      </label>
      <div className="top-right">
        <span className="devnet top-devnet" title="Solana devnet beta: bets use free test USDC, never real money">
          Devnet
        </span>
        {account && (
          <span className="balance" title="Test USDC on Solana devnet">
            <IconCoins size={18} aria-hidden />
            {balance === null ? "0.00" : usdc(balance)}
            <small>USDC</small>
          </span>
        )}
        {account && <FaucetButton compact />}
        <WalletButton />
      </div>
    </header>
  );
}

/**
 * Hero call to action and first-run progress: connect is the only step a new
 * user takes; test USDC and a starter combo follow on their own.
 */
function StartCta({ step, message, starter }: { step: OnboardingStep; message: string | null; starter: string | null }) {
  if (step === "connect")
    return (
      <div className="start">
        <WalletButton label="Get started free" />
        <p className="start-note">Connect a devnet wallet. We send 1,000 test USDC and set up a first combo for you.</p>
      </div>
    );
  if (step === "wrong-chain") return <p className="start-note warn">Switch your wallet to Solana devnet to start. This beta uses test USDC only.</p>;
  if (step === "ready")
    return (
      <a className="btn light" href="#/bets">
        <IconReceipt size={18} aria-hidden />
        My bets
      </a>
    );
  if (step === "empty" || step === "faucet-error")
    return (
      <div className="start">
        <FaucetButton hero />
        {step === "empty" && <p className="start-note">Your wallet is low on test USDC.</p>}
      </div>
    );
  const funded = step === "funded";
  const steps: [string, "done" | "now" | "next"][] = [
    ["Wallet connected", "done"],
    [funded ? "1,000 test USDC received" : step === "checking" ? "Checking your balance" : "Sending 1,000 test USDC", funded ? "done" : "now"],
    [starter ? "Starter combo in your slip" : "Pick a combo", funded ? (starter ? "done" : "now") : "next"],
  ];
  return (
    <div className="start">
      <ol className="onboard" aria-live="polite">
        {steps.map(([label, state]) => (
          <li key={label} className={state}>
            <span className="dot" aria-hidden>
              {state === "done" ? <IconCheck size={14} stroke={3} /> : null}
            </span>
            {label}
          </li>
        ))}
      </ol>
      {funded && starter && (
        <a className="btn light" href={href({ page: "market", address: starter })}>
          Review and place it
        </a>
      )}
      {message && !funded && step !== "checking" && <p className="start-note">{message}</p>}
    </div>
  );
}

function FaucetButton({ compact, hero, block }: { compact?: boolean; hero?: boolean; block?: boolean }) {
  const { account } = useDevnetAccount();
  const f = useFaucet();
  if (!account) return null;
  const text = f.status === "sending" ? "Sending…" : compact ? "Get test USDC" : `Get ${FAUCET_AMOUNT} test USDC`;
  return (
    <span className={`faucet ${block ? "block" : ""}`}>
      <button
        type="button"
        className={`btn ${hero ? "light" : block ? "primary block" : "ghost small"}`}
        disabled={f.status === "sending"}
        onClick={() => void f.claim(account.address)}
      >
        <IconCoins size={18} aria-hidden />
        {text}
      </button>
      {f.message && (
        <span className={`faucet-msg ${f.status === "error" ? "warn" : "ok"}`} role="status">
          {f.message}
        </span>
      )}
    </span>
  );
}
