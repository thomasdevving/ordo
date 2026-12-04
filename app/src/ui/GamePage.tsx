import type { ReactNode } from "react";
import { propOf } from "@predictorial/sdk";
import { IconChevronLeft, IconStar, IconStarFilled } from "@tabler/icons-react";
import type { Pick } from "../sim/combo";
import type { LegInfo } from "../sim/engine";
import { CategoryIcon, OddsButton, TeamBadge } from "./bits";

export interface GameView {
  title: string;
  category: string;
  teams: [string, string] | null;
  pill: ReactNode;
  when: string;
  legs: LegInfo[];
  /** Yes price per leg. */
  prices: number[];
  open: boolean;
  closedNote?: string;
  /** Shown while open, e.g. the in-play state. */
  notice?: { text: string; tone: "live" | "wait" };
  facts: { k: string; v: ReactNode }[];
  /** Live or final score from the sports feed, in the order of `teams`. */
  score?: { scores: [string | null, string | null]; detail: string; live: boolean; winner: [boolean, boolean] } | null;
}

/** Star buttons for the game and each team. */
export interface Follow {
  game: boolean;
  onGame: () => void;
  team: (name: string) => boolean;
  onTeam: (name: string) => void;
}

interface Props {
  view: GameView;
  picks: Pick[] | null;
  onPick: (leg: number, side: "yes" | "no") => void;
  back?: { href: string; label: string };
  follow?: Follow;
  children?: ReactNode;
}

/** One pool: every pick with Yes and No odds. Picks from this page build one combo in the slip. */
export function StarButton({ on, onClick, label, small }: { on: boolean; onClick: () => void; label: string; small?: boolean }) {
  const I = on ? IconStarFilled : IconStar;
  return (
    <button type="button" className={`star ${on ? "on" : ""} ${small ? "small" : ""}`} aria-pressed={on} aria-label={label} title={label} onClick={onClick}>
      <I size={small ? 15 : 18} aria-hidden />
    </button>
  );
}

export function GamePage({ view, picks, onPick, back, follow, children }: Props) {
  const indexed = view.legs.map((l, i) => ({ l, i }));
  const props = indexed.filter(({ l }) => propOf(l.ticker));
  const groups: { title: string | null; legs: typeof indexed }[] = props.length
    ? [
        { title: null, legs: indexed.filter(({ l }) => !propOf(l.ticker)) },
        { title: "Player props", legs: props },
      ]
    : [{ title: null, legs: indexed }];
  return (
    <article className="game">
      {back && (
        <a className="back" href={back.href}>
          <IconChevronLeft size={18} aria-hidden />
          {back.label}
        </a>
      )}
      <header className="game-head">
        <div className="game-comp">
          <CategoryIcon category={view.category} size={16} />
          {view.category}
          {view.pill}
          {follow && <StarButton on={follow.game} onClick={follow.onGame} label={follow.game ? "Stop following this game" : "Follow this game"} />}
        </div>
        {view.teams ? (
          <div className="game-teams">
            {[0, 1].map((i) => (
              <span key={i} className={`game-team ${view.score?.winner[i] ? "winner" : ""}`} style={{ order: i * 2 }}>
                <TeamBadge name={view.teams![i]} size={52} />
                <b>{view.teams![i]}</b>
                {follow && (
                  <StarButton
                    small
                    on={follow.team(view.teams![i])}
                    onClick={() => follow.onTeam(view.teams![i])}
                    label={follow.team(view.teams![i]) ? `Stop following ${view.teams![i]}` : `Follow ${view.teams![i]}`}
                  />
                )}
              </span>
            ))}
            {view.score && view.score.scores[0] !== null ? (
              <span className={`game-score ${view.score.live ? "live" : ""}`} style={{ order: 1 }} aria-live={view.score.live ? "polite" : undefined}>
                <strong>
                  {view.score.scores[0]}
                  <span aria-hidden>–</span>
                  <span className="sr-only"> to </span>
                  {view.score.scores[1]}
                </strong>
                <small>{view.score.detail}</small>
              </span>
            ) : (
              <span className="game-vs" style={{ order: 1 }}>
                vs
              </span>
            )}
          </div>
        ) : (
          <h1 className="game-title">{view.title}</h1>
        )}
        <p className="game-when">{view.when}</p>
        <dl className="game-facts">
          {view.facts.map((f) => (
            <div key={f.k}>
              <dt>{f.k}</dt>
              <dd>{f.v}</dd>
            </div>
          ))}
        </dl>
      </header>

      {!view.open && view.closedNote && <p className="banner">{view.closedNote}</p>}
      {view.open && view.notice && (
        <p className={`banner ${view.notice.tone}`} role="status">
          {view.notice.tone === "live" && <span className="dot" aria-hidden />}
          {view.notice.text}
        </p>
      )}

      <section className="picks" aria-label="Picks">
        <div className="picks-head">
          <h2>Picks</h2>
          <span>Tap Yes or No on any picks to build one combo</span>
        </div>
        {groups.map((g) => (
          <div key={g.title ?? "game"} className="pick-group">
            {g.title && (
              <h3 className="pick-group-title">
                {g.title}
                <span>Priced together with the game: a star scoring big goes with a high total.</span>
              </h3>
            )}
            <ul>
              {g.legs.map(({ l, i }) => (
                <li key={l.ticker + i} className={picks?.[i] ? "picked" : ""}>
                  <span className="pick-name">{l.yesLabel}</span>
                  <div className="pick-odds">
                    <OddsButton label="Yes" price={view.prices[i]} on={picks?.[i] === "yes"} disabled={!view.open} onClick={() => onPick(i, "yes")} />
                    <OddsButton label="No" price={1 - view.prices[i]} on={picks?.[i] === "no"} disabled={!view.open} onClick={() => onPick(i, "no")} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      {children}
    </article>
  );
}
