import { useMemo } from "react";
import { IconArrowRight } from "@tabler/icons-react";
import { isUpcoming, kickoffText, legLabel, odds, teamsOf, type Market } from "../data/markets";
import { usePool } from "../data/pool";
import { selectionSet, type Pick } from "../sim/combo";
import { priceOf } from "../sim/engine";
import { TeamBadge } from "./bits";

/** The next game with a full set of picks: the hero builds a real combo from it. */
export function featuredMarket(markets: Market[], now: number): Market | null {
  const games = markets.filter((m) => isUpcoming(m, now) && teamsOf(m) && m.legs.length >= 3);
  games.sort((a, b) => a.closeTime - b.closeTime);
  return games[0] ?? null;
}

/** Three picks that read as one story: the favourite wins, covers or both teams score, and goals/points go over. */
export function featuredPicks(m: Market): Pick[] {
  const picks: Pick[] = m.legs.map(() => null);
  const soccer = m.legs.some((l) => /BTTS/.test(l.ticker));
  const chosen = soccer ? [m.legs[0].price >= m.legs[1].price ? 0 : 1, 2, 3] : [0, 1, 2];
  chosen.forEach((i) => (picks[i] = "yes"));
  return picks;
}

interface Props {
  market: Market | null;
  now: number;
  onBet: (m: Market, picks: Pick[]) => void;
  balanceCta: React.ReactNode;
}

export function Hero({ market, now, onBet, balanceCta }: Props) {
  const { sim } = usePool(market);
  const picks = useMemo(() => (market ? featuredPicks(market) : []), [market]);
  const joint = useMemo(() => {
    if (!sim || !market) return null;
    const set = selectionSet({ picks }, sim.cluster.numLegs, sim.cluster.valid);
    return set.isEmpty() ? null : priceOf(sim, set);
  }, [sim, market, picks]);
  const teams = market ? teamsOf(market) : null;

  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <h1 id="hero-title">
          Same-game combos,
          <br />
          priced as one bet.
        </h1>
        <p>
          Pick any mix of outcomes in a game. Predictorial prices the whole combo from one probability table built on Kalshi's lines, and one vault pays it out.
        </p>
        <div className="hero-actions">
          {balanceCta}
          <a className="btn ghost-light" href="#/how">
            How it works
          </a>
        </div>
      </div>

      {market && teams && (
        <div className="ticket" aria-label="Featured combo">
          <div className="ticket-head">
            <span className="ticket-teams">
              <TeamBadge name={teams[0]} size={22} />
              <TeamBadge name={teams[1]} size={22} />
              {teams[0]} vs {teams[1]}
            </span>
            <span className="ticket-time">{kickoffText(market.closeTime, now)}</span>
          </div>
          <ol className="ticket-legs">
            {picks.map((p, i) =>
              p ? (
                <li key={i}>
                  <span>{legLabel(market, i)}</span>
                  <b>{odds(market.legs[i].price)}</b>
                </li>
              ) : null,
            )}
          </ol>
          <div className="ticket-foot">
            <div>
              <span className="ticket-k">Combo odds</span>
              <span className="ticket-odds" aria-live="polite">
                {joint === null ? <span className="skeleton" /> : odds(joint)}
              </span>
            </div>
            <button type="button" className="btn primary" onClick={() => onBet(market, picks)}>
              Bet this combo
              <IconArrowRight size={18} aria-hidden />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
