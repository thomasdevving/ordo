import { IconChevronRight } from "@tabler/icons-react";
import { canBet, displayName, legLabel, shortLabel, teamsOf, type Market } from "../data/markets";
import type { Pick } from "../sim/combo";
import { href } from "../route";
import type { ScoreLine } from "../data/sports";
import { CategoryIcon, compactUsd, OddsButton, StatePill, TeamBadge } from "./bits";
import { StarButton } from "./GamePage";

interface Props {
  market: Market;
  now: number;
  picks: Pick[] | null;
  onPick: (market: Market, leg: number) => void;
  score?: ScoreLine | null;
  followed?: boolean;
  onFollow?: () => void;
}

const SHOWN = 4;

export function MatchCard({ market: m, now, picks, onPick, score, followed = false, onFollow }: Props) {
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
        <span className="mcard-state">
          {score?.state === "in" && <span className="mcard-clock live">{score.detail}</span>}
          <StatePill market={m} now={now} />
          {onFollow && <StarButton small on={followed} onClick={onFollow} label={followed ? "Stop following this game" : "Follow this game"} />}
        </span>
      </header>

      <a className="mcard-body" href={link}>
        {teams ? (
          <ul className="teams">
            {teams.map((t, i) => {
              const sc = score && score.state !== "pre" ? score.teams[i] : null;
              return (
                <li key={t} className={sc?.winner ? "winner" : ""}>
                  <TeamBadge name={t} />
                  <span>{t}</span>
                  {sc?.score != null && <b className="team-score">{sc.score}</b>}
                </li>
              );
            })}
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
