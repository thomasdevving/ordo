import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { IconArrowRight, IconBrandGithub, IconCheck, IconChevronDown, IconChevronRight, IconPlus } from "@tabler/icons-react";
import { displayName, isUpcoming, kickoffClock, legLabel, odds, shortLabel, teamsOf, type Market } from "../data/markets";
import { usePool } from "../data/pool";
import { selectionSet, type Pick } from "../sim/combo";
import { priceOf } from "../sim/engine";
import { CategoryIcon, compactUsd, TeamBadge } from "./bits";
import { featuredMarket, featuredPicks } from "./Hero";
import { Mark } from "./Mark";
import "../landing.css";

interface Props {
  markets: Market[] | null;
  error: string | null;
  now: number;
  onBetCombo: (m: Market, picks: Pick[]) => void;
}

const APP = "#/sports";
const MAX_LEGS = 5;

/** What the start of play is called in each sport. */
export function startWord(category: string): string {
  if (category === "NHL") return "Faceoff";
  if (category === "NBA") return "Tip-off";
  return "Kickoff";
}

/** Seconds ticking, for the poster countdown. */
export function useClock(): number {
  const [t, setT] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = window.setInterval(() => setT(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);
  return t;
}

export function countdown(s: number): string {
  if (s <= 0) return "now";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  if (h >= 24) return `in ${Math.floor(h / 24)}d ${h % 24}h ${mm}m`;
  return h > 0 ? `in ${h}:${mm}:${ss}` : `in ${mm}:${ss}`;
}

/** Sections marked data-reveal get data-in once they scroll into view; CSS runs their entrance from that. */
function useReveal(root: RefObject<HTMLElement | null>, key: unknown) {
  useEffect(() => {
    const els = root.current?.querySelectorAll<HTMLElement>("[data-reveal]:not([data-in])");
    if (!els?.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          (e.target as HTMLElement).dataset.in = "";
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [root, key]);
}

export function Landing({ markets, error, now, onBetCombo }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const featured = useMemo(() => (markets ? featuredMarket(markets, now) : null), [markets, now]);
  const featuredKey = featured?.address ?? null;
  const [picks, setPicks] = useState<Pick[]>([]);
  useEffect(() => {
    setPicks(featured ? featuredPicks(featured) : []);
    // Reset only when the featured game changes, not on every price refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featuredKey]);

  const { sim } = usePool(featured);
  const count = picks.filter(Boolean).length;
  const prices = useMemo(() => {
    if (!sim || !count) return null;
    const set = selectionSet({ picks }, sim.cluster.numLegs, sim.cluster.valid);
    return { joint: set.isEmpty() ? null : priceOf(sim, set) };
  }, [sim, picks, count]);

  const toggle = (i: number) =>
    setPicks((p) => {
      const next = [...p];
      next[i] = next[i] ? null : "yes";
      return next;
    });

  const games = useMemo(
    () =>
      (markets ?? [])
        .filter((m) => isUpcoming(m, now) && teamsOf(m) && m.closeTime - now < 8 * 86400)
        .sort((a, b) => a.closeTime - b.closeTime)
        .slice(0, 8),
    [markets, now],
  );
  // The hero deals its slips once: later refreshes update their prices but never swap a slip
  // out while someone is looking, unless its game has gone from the list altogether.
  const dealt = useRef<string[] | null>(null);
  const slipGames = useMemo(() => {
    const byAddress = new Map((markets ?? []).map((m) => [m.address, m]));
    const kept = dealt.current?.map((a) => byAddress.get(a)).filter((m): m is Market => !!m);
    if (kept && kept.length === dealt.current!.length) return kept;
    const fresh = games.filter((m) => m.legs.length >= 3).slice(0, 6);
    if (fresh.length) dealt.current = fresh.map((m) => m.address);
    return fresh;
  }, [games, markets]);
  useReveal(root, `${!!markets}:${games.length}`);

  return (
    <div className="landing" ref={root}>
      <LandingNav />
      <main id="main">
        <Stand games={slipGames} loading={!markets} onBet={onBetCombo} />
        <Poster market={featured} loading={!markets} picks={picks} onToggle={toggle} joint={prices?.joint ?? null} impossible={!!prices && prices.joint === null} pricing={!!featured && !sim} onBet={() => featured && onBetCombo(featured, picks)} />
        <Programme games={games} loading={!markets} error={error} now={now} />
        <WhyOnePrice market={featured} picks={picks} joint={prices?.joint ?? null} />
        <Devnet />
        <Faq />
        <Close />
      </main>
      <LandingFoot />
    </div>
  );
}

export function LandingNav() {
  return (
    <header className="l-nav">
      <a className="brand" href="#/" aria-label="Predictorial home">
        <Mark />
        Predictorial
      </a>
      <nav className="l-links" aria-label="Site">
        <a href={APP}>Games</a>
        <a href="#/how">How it works</a>
        <a href="#/practice">Practice</a>
      </nav>
      <a className="btn light l-open" href={APP}>
        Open the app
        <IconArrowRight size={18} aria-hidden />
      </a>
    </header>
  );
}

/** A team name set to fill its column edge to edge, like a hand-set bill. */
function FitName({ className, children }: { className: string; children: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const box = el?.parentElement;
    if (!el || !box) return;
    // Width scales linearly with font size, so one measurement gives the fitting size.
    const fit = () => {
      const current = parseFloat(getComputedStyle(el).fontSize);
      const w = el.getBoundingClientRect().width;
      const avail = box.clientWidth;
      if (w > 0 && avail > 0) setSize(Math.min(240, Math.floor((current * avail) / w) - 1));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    void document.fonts?.ready.then(fit);
    return () => ro.disconnect();
  }, [children]);
  return (
    <span ref={ref} className={className} style={size ? { fontSize: size } : undefined}>
      {children}
    </span>
  );
}

function Poster({
  market,
  loading,
  picks,
  onToggle,
  joint,
  impossible,
  pricing,
  onBet,
}: {
  market: Market | null;
  loading: boolean;
  picks: Pick[];
  onToggle: (i: number) => void;
  joint: number | null;
  impossible: boolean;
  pricing: boolean;
  onBet: () => void;
}) {
  const clock = useClock();
  const teams = market ? teamsOf(market) : null;
  const count = picks.filter(Boolean).length;
  const lines = teams ?? ["Next game", "soon"];

  return (
    <section className="poster" aria-labelledby="poster-title" data-reveal>
      <div className="poster-head">
        <h2 id="poster-title" className="poster-names" aria-label={teams ? `Next up: ${teams[0]} versus ${teams[1]}` : undefined}>
          <FitName className="pn pn-a">{lines[0]}</FitName>
          {teams && (
            <span className="pn-vs" aria-hidden>
              vs
            </span>
          )}
          <FitName className="pn pn-b">{lines[1]}</FitName>
        </h2>

        <p className="poster-line">
          {market && teams ? (
            <>
              <span className="pl-seg">
                <CategoryIcon category={market.category} size={20} />
                {market.category}
              </span>
              <span className="pl-seg">
                <span className="poster-sep" aria-hidden />
                {kickoffClock(market.closeTime)}
              </span>
              <span className="pl-seg">
                <span className="poster-sep" aria-hidden />
                {startWord(market.category)}<b className="tnum">{countdown(market.closeTime - clock)}</b>
              </span>
            </>
          ) : (
            <span>{loading ? "Loading the games" : "Every game, every mix of picks"}</span>
          )}
        </p>
      </div>

      {market && teams ? (
        <div className="l-ticket ticket" aria-label="Build a combo from this game">
          <div className="ticket-head">
            <span className="ticket-teams">
              <TeamBadge name={teams[0]} size={22} />
              <TeamBadge name={teams[1]} size={22} />
              {teams[0]} vs {teams[1]}
            </span>
          </div>
          <p className="l-ticket-hint">Tap picks in or out. The price is the pool's, live.</p>
          <ul className="ticket-legs l-legs">
            {market.legs.slice(0, MAX_LEGS).map((l, i) => {
              const on = !!picks[i];
              return (
                <li key={l.ticker}>
                  <button type="button" className={`l-leg ${on ? "on" : ""}`} aria-pressed={on} onClick={() => onToggle(i)}>
                    <span className="l-leg-box" aria-hidden>
                      {on ? <IconCheck size={14} stroke={3} /> : <IconPlus size={14} stroke={2.5} />}
                    </span>
                    <span className="l-leg-name">{legLabel(market, i)}</span>
                    <b className="tnum">{odds(l.price)}</b>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="ticket-foot">
            <div>
              <span className={`ticket-k ${impossible ? "warn" : ""}`}>
                {impossible ? "These picks can't all happen" : count > 1 ? `Combo odds · ${count} picks` : count === 1 ? "Single odds" : "Add a pick"}
              </span>
              <span className="ticket-odds tnum" aria-live="polite">
                {pricing ? <span className="skeleton" /> : joint !== null ? <span key={joint.toFixed(4)} className="roll">{odds(joint)}</span> : "–"}
              </span>
            </div>
            <button type="button" className="btn primary" disabled={!count || impossible} onClick={onBet}>
              Bet this combo
              <IconArrowRight size={18} aria-hidden />
            </button>
          </div>
        </div>
      ) : (
        <div className="l-ticket ticket l-ticket-empty" aria-hidden={loading}>
          {loading ? <span className="skeleton wide" /> : <p>New games open about three days before they start. Futures and practice are open any time.</p>}
        </div>
      )}
    </section>
  );
}

/**
 * The pile has four slots. With fewer open games each game deals more than one slip, each a
 * different mix of picks, so the pile isn't copies of one shape.
 */
function slipDeal(games: Market[]): { market: Market; variant: number }[] {
  if (!games.length) return [];
  return Array.from({ length: 4 }, (_, k) => ({ market: games[k % games.length], variant: Math.floor(k / games.length) * 2 + (k % 2) }));
}

function slipPicks(m: Market, variant: number): Pick[] {
  const base = featuredPicks(m);
  const on = base.map((p, i) => (p ? i : -1)).filter((i) => i >= 0);
  const last = m.legs.length - 1;
  const sets = [on, on.slice(0, 2), on.includes(last) ? on.slice(1) : [on[0], last], on.slice(1)];
  const chosen = sets[variant % sets.length];
  return m.legs.map((_, i) => (chosen.includes(i) ? "yes" : null));
}

/** The opening: the hook in the floodlight, real combo slips dealt around it at an angle. */
function Stand({ games, loading, onBet }: { games: Market[]; loading: boolean; onBet: (m: Market, picks: Pick[]) => void }) {
  const slipsRef = useRef<HTMLDivElement>(null);

  // The slips tilt a little toward the pointer. The pointer only sets a target; one rAF loop
  // eases toward it, frame-rate independent, and stops once it has settled.
  useEffect(() => {
    const el = slipsRef.current;
    const stand = el?.parentElement;
    if (!el || !stand || !matchMedia("(pointer: fine)").matches || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const target = { x: 0, y: 0 };
    const cur = { x: 0, y: 0 };
    let raf = 0;
    let last = 0;
    const step = (t: number) => {
      const dt = last ? Math.min(64, t - last) : 16;
      last = t;
      const k = 1 - Math.exp(-dt / 140);
      cur.x += (target.x - cur.x) * k;
      cur.y += (target.y - cur.y) * k;
      el.style.setProperty("--px", cur.x.toFixed(4));
      el.style.setProperty("--py", cur.y.toFixed(4));
      if (Math.abs(target.x - cur.x) + Math.abs(target.y - cur.y) > 0.0005) raf = requestAnimationFrame(step);
      else raf = last = 0;
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(step);
    };
    let rect = stand.getBoundingClientRect();
    const measure = () => (rect = stand.getBoundingClientRect());
    const move = (e: PointerEvent) => {
      target.x = (e.clientX - rect.left) / rect.width - 0.5;
      target.y = (e.clientY - rect.top) / rect.height - 0.5;
      kick();
    };
    const leave = () => {
      target.x = target.y = 0;
      kick();
    };
    stand.addEventListener("pointerenter", measure);
    stand.addEventListener("pointermove", move);
    stand.addEventListener("pointerleave", leave);
    addEventListener("resize", measure);
    addEventListener("scroll", measure, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      stand.removeEventListener("pointerenter", measure);
      stand.removeEventListener("pointermove", move);
      stand.removeEventListener("pointerleave", leave);
      removeEventListener("resize", measure);
      removeEventListener("scroll", measure);
    };
  }, []);

  const deal = loading ? [] : slipDeal(games);
  const slots = loading ? 4 : deal.length;

  return (
    <section className="stand" aria-labelledby="stand-title">
      <div className="stand-copy">
        <h1 id="stand-title">
          <span className="hl">
            <span>Same-game combos,</span>
          </span>{" "}
          <span className="hl em">
            <span>priced as one bet.</span>
          </span>
        </h1>
        <p className="stand-sub">Pick any mix of outcomes in one game. Predictorial prices the whole combo as one bet, and you play free with test USDC on Solana devnet.</p>
        <div className="stand-actions">
          <a className="btn light big" href={APP}>
            Open the app
            <IconArrowRight size={18} aria-hidden />
          </a>
          <a className="btn ghost-light big" href="#/practice">
            Try a practice game
          </a>
        </div>
      </div>

      {/* Slots stay mounted from placeholder to live slip, so each one is dealt exactly once. */}
      <div className="stand-slips" ref={slipsRef}>
        {Array.from({ length: slots }, (_, i) => (
          <div key={i} className={`slip-wrap s${i}`}>
            <div className="slip-card">
              {deal[i] ? (
                <StandSlip key={`${deal[i].market.address}-${deal[i].variant}`} market={deal[i].market} variant={deal[i].variant} onBet={onBet} />
              ) : (
                <div className="pslip pslip-ghost" aria-hidden />
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function StandSlip({ market, variant, onBet }: { market: Market; variant: number; onBet: (m: Market, picks: Pick[]) => void }) {
  const { sim } = usePool(market);
  const picks = useMemo(() => slipPicks(market, variant), [market, variant]);
  const prices = useMemo(() => {
    if (!sim) return null;
    const set = selectionSet({ picks }, sim.cluster.numLegs, sim.cluster.valid);
    return { joint: set.isEmpty() ? null : priceOf(sim, set) };
  }, [sim, picks]);
  const teams = teamsOf(market);
  if (!teams || (prices && prices.joint === null)) return null;
  const chosen = picks.map((p, i) => (p ? i : -1)).filter((i) => i >= 0);

  return (
    <article className="pslip" aria-label={`${teams[0]} vs ${teams[1]}, ${chosen.length}-pick combo`}>
      <p className="pslip-meta">
        <CategoryIcon category={market.category} size={14} />
        {market.category} · {kickoffClock(market.closeTime)}
      </p>
      <p className="pslip-teams">
        <TeamBadge name={teams[0]} size={20} />
        <TeamBadge name={teams[1]} size={20} />
        <span>
          {teams[0]} vs {teams[1]}
        </span>
      </p>
      <ul className="pslip-picks">
        {chosen.map((i) => (
          <li key={i}>
            <span className="pslip-check" aria-hidden>
              <IconCheck size={11} stroke={3.5} />
            </span>
            <span className="pslip-leg">{legLabel(market, i)}</span>
            <b className="tnum">{odds(market.legs[i].price)}</b>
          </li>
        ))}
      </ul>
      <div className="pslip-foot">
        <div>
          <span className="pslip-k">Combo odds</span>
          <span className="pslip-odds tnum">{prices?.joint != null ? <span className="roll">{odds(prices.joint)}</span> : <span className="skeleton" />}</span>
          <span className="pslip-naive">{chosen.length} picks, one price</span>
        </div>
        <button type="button" className="pslip-go" aria-label={`Bet this combo on ${teams[0]} vs ${teams[1]}`} onClick={() => onBet(market, picks)}>
          <IconArrowRight size={18} aria-hidden />
        </button>
      </div>
    </article>
  );
}

export function Programme({ games, loading, error, now }: { games: Market[]; loading: boolean; error: string | null; now: number }) {
  return (
    <section className="l-section programme" aria-labelledby="programme-title" data-reveal>
      <div className="l-head">
        <h2 id="programme-title">Open for betting</h2>
        <a className="l-more" href={APP}>
          Every game
          <IconChevronRight size={18} aria-hidden />
        </a>
      </div>
      {loading ? (
        <div className="prog-list" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="prog-row skeleton-row" />
          ))}
        </div>
      ) : games.length ? (
        <ol className="prog-list">
          {games.map((m, k) => {
            const teams = teamsOf(m)!;
            const soon = m.closeTime - now < 3 * 3600;
            return (
              <li key={m.address} style={{ "--k": k } as CSSProperties}>
                <a className="prog-row" href={`#/m/${m.address}`}>
                  <span className={`prog-time ${soon ? "soon" : ""}`}>{kickoffClock(m.closeTime)}</span>
                  <span className="prog-league">
                    <CategoryIcon category={m.category} size={16} />
                    {m.category}
                  </span>
                  <span className="prog-teams">
                    <TeamBadge name={teams[0]} size={26} />
                    <span>{teams[0]}</span>
                    <span className="prog-vs">vs</span>
                    <TeamBadge name={teams[1]} size={26} />
                    <span>{teams[1]}</span>
                  </span>
                  <span className="prog-odds" aria-label="First picks and odds">
                    {m.legs.slice(0, 3).map((l, i) => (
                      <span key={l.ticker} className="prog-odd" title={legLabel(m, i)}>
                        <small>{shortLabel(legLabel(m, i), l.ticker)}</small>
                        <b className="tnum">{odds(l.price)}</b>
                      </span>
                    ))}
                  </span>
                  <span className="prog-pool">
                    {compactUsd(m.cash)} pool · {m.legs.length} picks
                  </span>
                  <IconChevronRight className="prog-go" size={20} aria-hidden />
                </a>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="l-empty">{error ? "Games didn't load just now. They retry every 30 seconds." : "No games are open right now. New ones open about three days before they start."}</p>
      )}
    </section>
  );
}

/** The problem with pricing a same-game combo by multiplying, and what we do instead. */
function WhyOnePrice({ market, picks, joint }: { market: Market | null; picks: Pick[]; joint: number | null }) {
  const chosen = market ? picks.map((p, i) => (p ? legLabel(market, i) : null)).filter((x): x is string => !!x) : [];
  return (
    <section className="l-section why" aria-labelledby="why-title" data-reveal>
      <h2 id="why-title">Picks that go together, priced together.</h2>
      <div className="duel">
        <div className="duel-side">
          <h3>The problem</h3>
          <strong>Picks in one game move together.</strong>
          <p>
            When the favourite wins, goals are more likely, so "over 2.5" and "both teams score" rise with it. Multiplying the single odds pretends they're unrelated. So sportsbooks
            guess: they refuse these combos, cap them, or fold the correction into a margin you never see.
          </p>
        </div>
        <div className="duel-side ours">
          <h3>Our fix</h3>
          <strong>One table for the whole game.</strong>
          <p>
            Predictorial prices every way the game can end in one probability table and reads your exact combo off it. One vault backs every combo in the game, so none get
            refused, and the fee is shown before you sign.
          </p>
        </div>
      </div>
      {market && joint !== null && chosen.length > 1 && (
        <p className="why-picks">
          Like your picks on {displayName(market)}: <b>{chosen.join(" + ")}</b>, one price, <b className="tnum">{odds(joint)}</b>.
        </p>
      )}
    </section>
  );
}

export function Devnet() {
  return (
    <section className="l-section devnet-band" aria-labelledby="devnet-title" data-reveal>
      <div>
        <h2 id="devnet-title">Free to play. Test USDC, not money.</h2>
        <p>
          Predictorial is a beta on Solana devnet. Connect a Solana wallet set to devnet, claim 1,000 test USDC once a day from the app, and bet with it. Nothing you win or lose is
          real money. No wallet yet? The practice game runs right in your browser.
        </p>
      </div>
      <div className="devnet-actions">
        <a className="btn light big" href={APP}>
          Open the app
          <IconArrowRight size={18} aria-hidden />
        </a>
        <a className="btn ghost big" href="#/practice">
          Practice, no wallet
        </a>
      </div>
    </section>
  );
}

const FAQ: [string, string][] = [
  ["What's a same-game combo?", "Two or more picks from the same game in one bet, like a team winning and the total going over. All of them have to land for it to pay."],
  [
    "Why isn't my combo price the single odds multiplied?",
    "Picks in one game affect each other. Predictorial prices the exact combination from one probability table for the whole game, so a combo of related picks costs what it's actually worth.",
  ],
  [
    "Where do prices and results come from?",
    "Each pool starts from Kalshi's lines for that game, then moves with every bet. Results come from Kalshi; the NFL title race settles from DFlow's onchain ledgers.",
  ],
  ["Can I get out before the game?", "Yes. Cash out any time before the start at the pool's current price. After the game, winning bets are claimed from the pool's vault."],
  ["Which wallets work?", "Any Solana wallet that supports Wallet Standard, set to devnet. The app refuses mainnet."],
  ["Is this real money?", "No. Everything runs on Solana devnet with test USDC from the app's faucet."],
];

export function Faq() {
  return (
    <section className="l-section faq" aria-labelledby="faq-title" data-reveal>
      <h2 id="faq-title">Questions</h2>
      <div className="faq-list">
        {FAQ.map(([q, a], k) => (
          <details key={q} style={{ "--k": k } as CSSProperties}>
            <summary>
              {q}
              <IconChevronDown className="faq-chev" size={20} aria-hidden />
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function Close() {
  return (
    <section className="l-close" aria-labelledby="close-title" data-reveal>
      <h2 id="close-title">The games are open.</h2>
      <a className="btn light big" href={APP}>
        Open the app
        <IconArrowRight size={18} aria-hidden />
      </a>
    </section>
  );
}

export function LandingFoot() {
  return (
    <footer className="l-foot">
      <a className="brand" href="#/">
        <Mark />
        Predictorial
      </a>
      <nav aria-label="Footer">
        <a href={APP}>Games</a>
        <a href="#/practice">Practice</a>
        <a href="#/how">How it works</a>
        <a href="https://github.com/thomasdevving/predictorial-amm" target="_blank" rel="noreferrer">
          <IconBrandGithub size={16} aria-hidden /> GitHub
        </a>
      </nav>
      <p>Devnet beta. Bets use free test USDC on Solana devnet, never real money. Prices start from Kalshi's lines.</p>
    </footer>
  );
}
