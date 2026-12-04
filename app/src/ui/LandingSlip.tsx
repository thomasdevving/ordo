import { useEffect, useMemo, useRef, useState } from "react";
import { IconArrowRight, IconTicket } from "@tabler/icons-react";
import { useComboQuote } from "../components/ComboSlip";
import { canBet, kickoffClock, legLabel, odds, teamsOf, type Market } from "../data/markets";
import { usePool } from "../data/pool";
import type { Pick } from "../sim/combo";
import type { Sim } from "../sim/engine";
import { usdc } from "../format";
import { CategoryIcon, TeamBadge } from "./bits";
import { featuredMarket, featuredPicks } from "./Hero";
import { Close, countdown, Devnet, Faq, LandingFoot, LandingNav, Programme, startWord, useClock } from "./Landing";
import "../landing.css";

interface Props {
  markets: Market[] | null;
  error: string | null;
  now: number;
  onBetCombo: (m: Market, picks: Pick[]) => void;
}

const STAKE = "10";

/**
 * Landing variant: the page is one bet being built. Each scroll step adds to a sticky slip:
 * the game, then the picks one by one, then the single price, then stake and payout.
 */
export function LandingSlip({ markets, error, now, onBetCombo }: Props) {
  const market = useMemo(() => (markets ? featuredMarket(markets, now) : null), [markets, now]);
  const picks = useMemo(() => (market ? featuredPicks(market) : []), [market]);
  const chosen = picks.map((p, i) => (p ? i : -1)).filter((i) => i >= 0);
  const { sim } = usePool(market);
  const step = useStep(`${market?.address ?? ""}:${chosen.length}`);

  const games = useMemo(
    () =>
      (markets ?? [])
        .filter((m) => canBet(m, now) && teamsOf(m) && m.closeTime - now < 8 * 86400)
        .sort((a, b) => a.closeTime - b.closeTime)
        .slice(0, 8),
    [markets, now],
  );

  // Steps: 0 intro, 1 game, 2..(1+n) one pick each, then price, then stake.
  const pickSteps = Math.max(chosen.length, 1);
  const shownPicks = Math.max(0, Math.min(chosen.length, step - 1));
  const priceStep = 2 + pickSteps;
  const stakeStep = priceStep + 1;
  const visiblePicks: Pick[] = picks.map((p, i) => (chosen.indexOf(i) > -1 && chosen.indexOf(i) < shownPicks ? p : null));

  const teams = market ? teamsOf(market) : null;

  return (
    <div className="landing ls">
      <LandingNav />
      <main id="main">
        <div className="ls-story">
          <div className="ls-steps">
            <section className="ls-step ls-intro" data-step={0}>
              <h1>
                Same-game combos,
                <br />
                priced as one bet.
              </h1>
              <p>Scroll to build one. Every number on the slip is the live price from a real devnet pool.</p>
              <div className="poster-actions">
                <a className="btn light big" href="#/sports">
                  Open the app
                  <IconArrowRight size={18} aria-hidden />
                </a>
                <a className="btn ghost big" href="#/practice">
                  Try a practice game
                </a>
              </div>
            </section>

            <section className="ls-step" data-step={1}>
              <h2>Pick a game</h2>
              {market && teams ? (
                <>
                  <p className="ls-game">
                    <TeamBadge name={teams[0]} size={34} />
                    {teams[0]}
                    <span className="prog-vs">vs</span>
                    <TeamBadge name={teams[1]} size={34} />
                    {teams[1]}
                  </p>
                  <p>
                    {market.category} · {kickoffClock(market.closeTime)}. Games open about three days before they start and close at kickoff.
                  </p>
                </>
              ) : (
                <p>NBA, NFL, NHL, Premier League and Champions League games open about three days before they start.</p>
              )}
            </section>

            {market
              ? chosen.map((leg, k) => (
                  <section key={leg} className="ls-step" data-step={2 + k}>
                    <h2>{k === 0 ? "Add a pick" : k === 1 ? "Add another" : "And one more"}</h2>
                    <p className="ls-pick">
                      {legLabel(market, leg)} <b className="tnum">{odds(market.legs[leg].price)}</b>
                    </p>
                    <p>
                      {k === 0
                        ? "Winner, margin, totals, both teams scoring: tap anything the game offers, yes or no."
                        : k === 1
                          ? "Picks from the same game stack into one combo on the slip."
                          : "Up to every leg in the game, in any mix."}
                    </p>
                  </section>
                ))
              : (
                  <section className="ls-step" data-step={2}>
                    <h2>Add your picks</h2>
                    <p>Winner, margin, totals, both teams scoring. Yes or no on any of them.</p>
                  </section>
                )}

            <section className="ls-step" data-step={priceStep}>
              <h2>One price for all of it</h2>
              <p>
                Predictorial prices the exact combination from one probability table for the whole game, instead of multiplying the single odds. Picks that go together cost what
                they're actually worth.
              </p>
            </section>

            <section className="ls-step" data-step={stakeStep}>
              <h2>One stake, one payout</h2>
              <p>
                Your wallet signs it on Solana devnet with free test USDC. Cash out any time before the game starts, or claim after it settles. The payout on the slip already
                includes the fee and the price move your bet causes.
              </p>
              <div className="poster-actions">
                <a className="btn light big" href="#/sports">
                  Open the app
                  <IconArrowRight size={18} aria-hidden />
                </a>
              </div>
            </section>
          </div>

          <aside className="ls-slip-col" aria-label="Your slip, building as you scroll">
            <div className="ls-slip">
              <div className="ls-slip-top">
                <IconTicket size={20} aria-hidden />
                Bet slip
                {shownPicks > 0 && <span className="count">{shownPicks}</span>}
              </div>

              {step < 1 || !market || !teams ? (
                <div className="ls-empty">
                  <IconTicket size={34} stroke={1.25} aria-hidden />
                  <b>Pick a game</b>
                  <span>Scroll, and this slip builds a real combo.</span>
                </div>
              ) : (
                <>
                  <SlipGame market={market} teams={teams} />
                  <ul className="ls-picks">
                    {chosen.slice(0, shownPicks).map((leg) => (
                      <li key={leg} className="ls-in">
                        <span>{legLabel(market, leg)}</span>
                        <b className="tnum">{odds(market.legs[leg].price)}</b>
                      </li>
                    ))}
                    {shownPicks === 0 && <li className="ls-hint">Your picks land here.</li>}
                  </ul>
                  {sim && shownPicks > 0 && (
                    <SlipNumbers sim={sim} picks={visiblePicks} showPrice={step >= priceStep} showStake={step >= stakeStep} count={shownPicks} />
                  )}
                  <button type="button" className="btn primary block" disabled={step < stakeStep} onClick={() => onBetCombo(market, picks)}>
                    {step < stakeStep ? "Keep scrolling" : "Bet this combo"}
                    <IconArrowRight size={18} aria-hidden />
                  </button>
                </>
              )}
            </div>
          </aside>
        </div>

        <Programme games={games} loading={!markets} error={error} now={now} />
        <Devnet />
        <Faq />
        <Close />
      </main>
      <LandingFoot />
    </div>
  );
}

function SlipGame({ market, teams }: { market: Market; teams: [string, string] }) {
  const clock = useClock();
  return (
    <div className="ls-game-head ls-in">
      <span className="ticket-teams">
        <TeamBadge name={teams[0]} size={22} />
        <TeamBadge name={teams[1]} size={22} />
        {teams[0]} vs {teams[1]}
      </span>
      <span className="ls-when">
        <CategoryIcon category={market.category} size={14} />
        {startWord(market.category)} {countdown(market.closeTime - clock)}
      </span>
    </div>
  );
}

function SlipNumbers({ sim, picks, showPrice, showStake, count }: { sim: Sim; picks: Pick[]; showPrice: boolean; showStake: boolean; count: number }) {
  const { joint, naive, quote } = useComboQuote(sim, { picks }, STAKE);
  return (
    <div className="ls-numbers">
      <div className={`ls-price ${showPrice ? "on" : ""}`}>
        <span>{count > 1 ? "Combo odds" : "Odds"}</span>
        <b className="tnum">{showPrice && joint > 0 ? <span key={joint.toFixed(4)} className="roll">{odds(joint)}</span> : "?"}</b>
        {showPrice && count > 1 && naive !== null && naive > 0 && <small>Multiplying the singles would say {odds(naive)}</small>}
      </div>
      {showStake && quote && (
        <dl className="ls-sum ls-in">
          <div>
            <dt>Stake</dt>
            <dd className="tnum">{usdc(quote.total)} USDC</dd>
          </div>
          <div className="payout">
            <dt>Payout if it wins</dt>
            <dd className="tnum">{usdc(quote.shares)} USDC</dd>
          </div>
        </dl>
      )}
    </div>
  );
}

/** Which story step crosses a line a quarter of the way down the screen. */
function useStep(key: string): number {
  const [step, setStep] = useState(0);
  const seen = useRef(new Map<Element, boolean>());
  useEffect(() => {
    const els = [...document.querySelectorAll<HTMLElement>(".ls-step")];
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.current.set(e.target, e.isIntersecting);
        const active = els.filter((el) => seen.current.get(el)).map((el) => Number(el.dataset.step));
        if (active.length) setStep(Math.max(...active));
      },
      { rootMargin: "-25% 0px -70% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [key]);
  return step;
}
