import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconArrowRight, IconBrandGithub, IconCheck, IconChevronDown, IconChevronRight, IconPlus } from "@tabler/icons-react";
import { canBet, displayName, kickoffClock, legLabel, odds, shortLabel, teamsOf, type Market } from "../data/markets";
import { usePool } from "../data/pool";
import { naivePrice, selectionSet, type Pick } from "../sim/combo";
import { marginals, priceOf } from "../sim/engine";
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

export function Landing({ markets, error, now, onBetCombo }: Props) {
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
    if (set.isEmpty()) return { joint: null, naive: null };
    return { joint: priceOf(sim, set), naive: naivePrice({ picks }, marginals(sim)) };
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
        .filter((m) => canBet(m, now) && teamsOf(m) && m.closeTime - now < 8 * 86400)
        .sort((a, b) => a.closeTime - b.closeTime)
        .slice(0, 8),
    [markets, now],
  );

  return (
    <div className="landing">
      <LandingNav />
      <main id="main">
        <Poster market={featured} loading={!markets} picks={picks} onToggle={toggle} joint={prices?.joint ?? null} impossible={!!prices && prices.joint === null} pricing={!!featured && !sim} onBet={() => featured && onBetCombo(featured, picks)} />
        <Programme games={games} loading={!markets} error={error} now={now} />
        {featured && prices?.joint != null && prices.naive != null && count > 1 && <WhyOnePrice market={featured} picks={picks} joint={prices.joint} naive={prices.naive} />}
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
  const lines = teams ?? ["Same-game", "combos"];

  return (
    <section className="poster" aria-labelledby="poster-title">
      <div className="poster-head">
        <div className="poster-names" aria-label={teams ? `${teams[0]} versus ${teams[1]}` : undefined}>
          <FitName className="pn pn-a">{lines[0]}</FitName>
          {teams && (
            <span className="pn-vs" aria-hidden>
              vs
            </span>
          )}
          <FitName className="pn pn-b">{lines[1]}</FitName>
        </div>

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

      <div className="poster-copy">
        <h1 id="poster-title">Same-game combos, priced as one bet.</h1>
        <p className="poster-sub">
          Pick any mix of outcomes in one game. Predictorial prices the whole combo from one probability table built on Kalshi's lines, and you play with free test USDC on Solana
          devnet.
        </p>
        <div className="poster-actions">
          <a className="btn light big" href={APP}>
            Open the app
            <IconArrowRight size={18} aria-hidden />
          </a>
          <a className="btn ghost-light big" href="#/practice">
            Try a practice game
          </a>
        </div>
      </div>
    </section>
  );
}

export function Programme({ games, loading, error, now }: { games: Market[]; loading: boolean; error: string | null; now: number }) {
  return (
    <section className="l-section programme" aria-labelledby="programme-title">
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
          {games.map((m) => {
            const teams = teamsOf(m)!;
            const soon = m.closeTime - now < 3 * 3600;
            return (
              <li key={m.address}>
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

function WhyOnePrice({ market, picks, joint, naive }: { market: Market; picks: Pick[]; joint: number; naive: number }) {
  const chosen = picks.map((p, i) => (p ? legLabel(market, i) : null)).filter((x): x is string => !!x);
  const together = joint > naive;
  const same = Math.abs(joint / naive - 1) < 0.03;
  return (
    <section className="l-section why" aria-labelledby="why-title">
      <h2 id="why-title">Picks that go together, priced together.</h2>
      <p className="why-picks">
        Your picks on {displayName(market)}: <b>{chosen.join(" + ")}</b>
      </p>
      <div className="duel">
        <div className="duel-side">
          <span>Multiplying the single odds</span>
          <b className="tnum">{odds(naive)}</b>
          <p>Treats every pick as if it had nothing to do with the others.</p>
        </div>
        <div className="duel-side ours">
          <span>Predictorial, one price</span>
          <b className="tnum">{odds(joint)}</b>
          <p>Prices the exact combo from one table of every way the game can end.</p>
        </div>
      </div>
      <p className="why-copy">
        {same
          ? "These picks barely affect each other, so both ways land close. Change the picks on the ticket above and watch them split."
          : together
            ? "These picks tend to happen together: when one lands, the others become more likely. Multiplying ignores that and quotes a price the combo isn't worth. One table gets it right, and one vault pays every combo in the game."
            : "These picks pull against each other, so the real chance of all of them landing is lower than multiplying suggests, and the combo pays more."}
      </p>
    </section>
  );
}

export function Devnet() {
  return (
    <section className="l-section devnet-band" aria-labelledby="devnet-title">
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
    <section className="l-section faq" aria-labelledby="faq-title">
      <h2 id="faq-title">Questions</h2>
      <div className="faq-list">
        {FAQ.map(([q, a]) => (
          <details key={q}>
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
    <section className="l-close" aria-labelledby="close-title">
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
