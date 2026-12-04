import type { ReactNode } from "react";
import { propOf } from "@predictorial/sdk";
import { IconChevronLeft } from "@tabler/icons-react";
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
}

interface Props {
  view: GameView;
  picks: Pick[] | null;
  onPick: (leg: number, side: "yes" | "no") => void;
  back?: { href: string; label: string };
  children?: ReactNode;
}

/** One pool: every pick with Yes and No odds. Picks from this page build one combo in the slip. */
export function GamePage({ view, picks, onPick, back, children }: Props) {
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
        </div>
        {view.teams ? (
          <div className="game-teams">
            <span className="game-team">
              <TeamBadge name={view.teams[0]} size={52} />
              <b>{view.teams[0]}</b>
            </span>
            <span className="game-vs">vs</span>
            <span className="game-team">
              <TeamBadge name={view.teams[1]} size={52} />
              <b>{view.teams[1]}</b>
            </span>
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
