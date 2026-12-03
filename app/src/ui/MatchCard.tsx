import { IconChevronRight } from "@tabler/icons-react";
import { canBet, displayName, legLabel, shortLabel, teamsOf, type Market } from "../data/markets";
import type { Pick } from "../sim/combo";
import { href } from "../route";
import { CategoryIcon, compactUsd, OddsButton, StatePill, TeamBadge } from "./bits";

interface Props {
  market: Market;
  now: number;
  picks: Pick[] | null;
  onPick: (market: Market, leg: number) => void;
}

const SHOWN = 4;

export function MatchCard({ market: m, now, picks, onPick }: Props) {
  const teams = teamsOf(m);
  const open = canBet(m, now);
  const more = m.legs.length - SHOWN;
  const link = href({ page: "market", address: m.address });
  return (
    <article className="mcard">
      <header className="mcard-head">
        <span className="mcard-comp">
          <CategoryIcon category={m.category} size={16} />
          {m.category}
        </span>
        <StatePill market={m} now={now} />
      </header>

      <a className="mcard-body" href={link}>
        {teams ? (
          <ul className="teams">
            {teams.map((t) => (
              <li key={t}>
                <TeamBadge name={t} />
                <span>{t}</span>
              </li>
            ))}
          </ul>
        ) : (
          <h3 className="mcard-title">{displayName(m)}</h3>
        )}
        <span className="mcard-pool">
          {compactUsd(m.cash)} pool · {m.legs.length} picks
          <IconChevronRight size={16} aria-hidden />
        </span>
      </a>

      <div className="odds-row" style={{ "--n": Math.min(SHOWN, m.legs.length) + (more > 0 ? 1 : 0) } as React.CSSProperties}>
        {m.legs.slice(0, SHOWN).map((l, i) => (
          <OddsButton
            key={l.ticker}
            label={shortLabel(legLabel(m, i), l.ticker)}
            title={legLabel(m, i)}
            price={l.price}
            on={picks?.[i] === "yes"}
            disabled={!open}
            onClick={() => onPick(m, i)}
          />
        ))}
        {more > 0 && (
          <a className="odd more" href={link} aria-label={`${more} more picks`}>
            +{more}
          </a>
        )}
      </div>
    </article>
  );
}
