import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  IconCoins,
  IconDeviceGamepad2,
  IconFlame,
  IconHelpCircle,
  IconMenu2,
  IconReceipt,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import type { OutcomeSet, Quote } from "@predictorial/sdk";
import { ClockBar, SettlePanel } from "./components/Controls";
import { Positions } from "./components/Positions";
import { WalletButton } from "./components/WalletButton";
import { useFaucet } from "./chain/faucet";
import { useDevnetAccount, useUsdcBalance } from "./chain/useTx";
import {
  canBet,
  CATEGORIES,
  displayName,
  kickoffClock,
  phaseOf,
  teamsOf,
  useMarkets,
  useNow,
  type Market,
} from "./data/markets";
import { legsOf, usePool } from "./data/pool";
import { href, useRoute, type Route } from "./route";
import { emptySelection, type Pick, type Selection } from "./sim/combo";
import { createDemoSim } from "./sim/demo";
import { applyQuote, cashOut, crowdFlow, isOpen, marginals, setClock, settle, walletOf, YOU, type Sim } from "./sim/engine";
import { shares, usdc } from "./format";
import { BetSlip, type SlipPool } from "./ui/BetSlip";
import { CategoryIcon, compactUsd, Money, StatePill } from "./ui/bits";
import { GamePage, type GameView } from "./ui/GamePage";
import { Empty, Home } from "./ui/Home";
import { HowItWorks } from "./ui/HowItWorks";
import { MyBets } from "./ui/MyBets";

interface Slip {
  address: string | null;
  picks: Pick[];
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

  const routeMarket = route.page === "market" ? markets?.find((m) => m.address === route.address) : undefined;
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
        return { address, picks };
      }
      const picks = [...s.picks];
      picks[leg] = picks[leg] === side ? null : side;
      return { address, picks };
    });
  };
  const pickMarket = (m: Market, leg: number, side: "yes" | "no" = "yes") => pick(m.address, m.legs.length, leg, side, displayName(m));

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
      if (ph === "upcoming") by[m.category] = (by[m.category] ?? 0) + 1;
      if (ph === "inplay") live++;
    }
    return { by, live };
  }, [markets, now]);

  const slipCount = slip.picks.filter(Boolean).length;

  return (
    <div className={`shell ${slipCount ? "with-picks" : ""}`}>
      <Sidebar route={route} counts={counts} open={drawer} onClose={() => setDrawer(false)} />
      <div className="main-col">
        <TopBar query={query} onQuery={setQuery} onMenu={() => setDrawer(true)} route={route} />
        <main className="content" id="main">
          {route.page === "home" && (
            <Home
              markets={markets}
              error={error}
              now={now}
              query={query}
              category={route.category}
              live={route.live}
              slip={slip}
              onPick={(m, i) => pickMarket(m, i)}
              onBetCombo={(m, picks) => {
                setSlip({ address: m.address, picks });
                window.location.hash = href({ page: "market", address: m.address });
              }}
              balanceCta={<BalanceCta />}
            />
          )}
          {route.page === "market" &&
            (routeMarket ? (
              <GamePage
                view={liveView(routeMarket, pageSim, now)}
                picks={slip.address === routeMarket.address ? slip.picks : null}
                onPick={(i, side) => pickMarket(routeMarket, i, side)}
                back={{ href: href({ page: "home", category: routeMarket.category }), label: routeMarket.category }}
              />
            ) : markets ? (
              <Empty title="Market not found">
                It may have settled and been removed. <a href="#/">Back to all games</a>
              </Empty>
            ) : (
              <div className="skeleton-card game-skel" />
            ))}
          {route.page === "bets" && <MyBets markets={markets} now={now} />}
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
            Predictorial devnet beta. Bets use free test USDC on Solana devnet, never real money. Prices are anchored to Kalshi; game results come from Kalshi and
            the NFL title race settles from DFlow's onchain ledgers.
          </footer>
        </main>
      </div>
      <BetSlip
        pool={pool}
        picks={slip.picks}
        onRemove={(i) => setSlip((s) => ({ ...s, picks: s.picks.map((p, j) => (j === i ? null : p)) }))}
        onClear={() => setSlip({ address: null, picks: [] })}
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
    </div>
  );
}

function liveView(m: Market, sim: Sim | null, now: number): GameView {
  const prices = sim ? marginals(sim) : m.legs.map((l) => l.price);
  const legs = sim?.legs ?? legsOf(m);
  const phase = phaseOf(m, now);
  return {
    title: displayName(m),
    category: m.category,
    teams: teamsOf(m),
    pill: <StatePill market={m} now={now} />,
    when: phase === "upcoming" ? `Kickoff ${kickoffClock(m.closeTime)} · betting closes at kickoff` : `Kicked off ${kickoffClock(m.closeTime)}`,
    legs,
    prices,
    open: canBet(m, now) && !!sim,
    closedNote:
      phase === "inplay"
        ? "This game is in play, so betting is closed. The pool settles from the official result after the final whistle."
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
    ],
  };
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

function Sidebar({ route, counts, open, onClose }: { route: Route; counts: { by: Record<string, number>; live: number }; open: boolean; onClose: () => void }) {
  const is = (r: Route) => href(r) === href(route);
  return (
    <>
      <div className={`scrim ${open ? "on" : ""}`} onClick={onClose} aria-hidden />
      <nav className={`side ${open ? "open" : ""}`} aria-label="Main">
        <div className="side-head">
          <a className="brand" href="#/">
            <Mark />
            Predictorial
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
        <NavLink to={{ page: "practice" }} active={route.page === "practice"} icon={<IconDeviceGamepad2 size={20} stroke={1.75} />}>
          Practice
        </NavLink>
        <NavLink to={{ page: "how" }} active={route.page === "how"} icon={<IconHelpCircle size={20} stroke={1.75} />}>
          How it works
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
      <a className="brand top-brand" href="#/" aria-label="Predictorial home">
        <Mark />
      </a>
      <label className="search">
        <IconSearch size={18} aria-hidden />
        <input
          type="search"
          placeholder="Search games"
          value={query}
          onChange={(e) => {
            onQuery(e.target.value);
            if (route.page !== "home" && e.target.value) window.location.hash = "#/";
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

/** Hero call to action: connect first, then claim test USDC. */
function BalanceCta() {
  const { account } = useDevnetAccount();
  const { balance } = useUsdcBalance(account?.address);
  if (!account) return <WalletButton label="Connect wallet to start" />;
  if (balance === null || balance < 5_000_000n) return <FaucetButton hero />;
  return (
    <a className="btn light" href="#/bets">
      <IconReceipt size={18} aria-hidden />
      My bets
    </a>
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

/** Brand mark: three picks joining into one bet. */
function Mark() {
  return (
    <svg className="mark" width="30" height="30" viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id="mk" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a58bff" />
          <stop offset="1" stopColor="#6a2cf5" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#mk)" />
      <path d="M8 9.5h6.5M8 16h9M8 22.5h6.5" stroke="#fff" strokeOpacity=".55" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M14.5 9.5 21 16l-6.5 6.5M17 16h4" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="23.5" cy="16" r="2.6" fill="#fff" />
    </svg>
  );
}
