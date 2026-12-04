import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconAdjustmentsHorizontal, IconChevronDown, IconChevronLeft, IconChevronRight, IconChevronUp } from "@tabler/icons-react";
import { CATEGORIES, matchesQuery, phaseOf, teamsOf, type Market } from "../data/markets";
import { isFollowed, useFavourites } from "../data/favourites";
import type { ScoreLine } from "../data/sports";
import { StarButton } from "./GamePage";
import type { Pick } from "../sim/combo";
import { CategoryIcon } from "./bits";
import { featuredMarket, Hero } from "./Hero";
import { MatchCard } from "./MatchCard";

interface Props {
  /** The favourites page: only followed games and teams. */
  favourites?: boolean;
  scores: Record<string, ScoreLine> | null;
  markets: Market[] | null;
  error: string | null;
  now: number;
  query: string;
  category?: string;
  live?: boolean;
  slip: { address: string | null; picks: Pick[] };
  onPick: (m: Market, leg: number) => void;
  onBetCombo: (m: Market, picks: Pick[]) => void;
  balanceCta: ReactNode;
}

export function Home({ favourites, scores, markets, error, now, query, category, live, slip, onPick, onBetCombo, balanceCta }: Props) {
  const favs = useFavourites();
  if (error && !markets) return <Empty title="Markets didn't load">{error} The list retries every 30 seconds.</Empty>;
  if (!markets) return <SkeletonGrid />;

  const picksFor = (m: Market) => (slip.address === m.address ? slip.picks : null);
  const card = (m: Market) => (
    <MatchCard
      key={m.address}
      market={m}
      now={now}
      picks={picksFor(m)}
      onPick={onPick}
      score={scores?.[m.address] ?? null}
      followed={favs.hasGame(m.address)}
      onFollow={() => favs.toggle("games", m.address)}
    />
  );
  const teamNames = (m: Market) => scores?.[m.address]?.teams.flatMap((t) => [t.name, t.abbr]) ?? [];
  const visible = markets.filter((m) => matchesQuery(m, query, teamNames(m)) && (!category || m.category === category));

  if (favourites && !query.trim()) return <FavouritesPage markets={visible} now={now} card={card} />;

  if (query.trim())
    return (
      <Section title={`Results for “${query.trim()}”`} count={visible.length}>
        {visible.length ? <div className="grid">{visible.map(card)}</div> : <Empty title="No markets match">Try a team, a league or a pick like “over”.</Empty>}
      </Section>
    );

  const upcoming = visible.filter((m) => phaseOf(m, now) === "upcoming");
  const inplay = visible.filter((m) => phaseOf(m, now) === "inplay");
  const finished = visible.filter((m) => ["final", "void"].includes(phaseOf(m, now)));
  const isGame = (m: Market) => m.closeTime - now < 8 * 86400;
  const allGames = upcoming.filter(isGame);
  const longer = upcoming.filter((m) => !isGame(m));

  if (live)
    return (
      <Section title="In play" count={inplay.length} live>
        {inplay.length ? (
          <>
            <p className="section-note">Games marked Live keep taking bets while they play, with prices that follow the score. The rest closed at kickoff. Every pool settles from the official result.</p>
            <div className="grid">{inplay.map(card)}</div>
          </>
        ) : (
          <Empty title="Nothing in play right now">Games show up here from kickoff until they settle.</Empty>
        )}
      </Section>
    );

  return (
    <>
      {!category && <Hero market={featuredMarket(markets, now)} now={now} onBet={onBetCombo} balanceCta={balanceCta} />}
      {category && (
        <h1 className="page-title">
          <CategoryIcon category={category} size={28} />
          {category}
        </h1>
      )}
      <SoonSection key={category ?? "all"} title="Upcoming" games={allGames} now={now} sports={!category} card={card} limit={category ? 99 : 6} />
      {inplay.length > 0 && (
        <Section title="In play" count={inplay.length} live>
          <Collapsible items={inplay.map(card)} limit={3} />
        </Section>
      )}
      {longer.length > 0 && (
        <Section title="Futures and long-range">
          <div className="grid">{longer.map(card)}</div>
        </Section>
      )}
      {finished.length > 0 && (
        <Section title="Settled" count={finished.length}>
          <Collapsible items={finished.map(card)} limit={3} />
        </Section>
      )}
      {!category && <Leagues markets={markets} now={now} />}
    </>
  );
}

function FavouritesPage({ markets, now, card }: { markets: Market[]; now: number; card: (m: Market) => ReactNode }) {
  const favs = useFavourites();
  const mine = markets.filter((m) => isFollowed(favs.favs, m.address, teamsOf(m)));
  const live = mine.filter((m) => phaseOf(m, now) === "inplay");
  const soon = mine.filter((m) => phaseOf(m, now) === "upcoming");
  const done = mine.filter((m) => ["final", "void"].includes(phaseOf(m, now)));
  return (
    <>
      <h1 className="page-title">Favourites</h1>
      <p className="lede">Star a game to follow it, or star a team on any game page to follow all its games. Favourites stay in this browser.</p>
      {favs.favs.teams.length > 0 && (
        <div className="fav-teams" role="group" aria-label="Followed teams">
          {favs.favs.teams.map((t) => (
            <span key={t} className="chip on">
              {t.replace(/\b\w/g, (c) => c.toUpperCase())}
              <StarButton small on onClick={() => favs.toggle("teams", t)} label={`Stop following ${t}`} />
            </span>
          ))}
        </div>
      )}
      {!mine.length ? (
        <Empty title="Nothing followed yet">
          Tap the star on a game card, or on a team on its game page. <a href="#/sports">Browse games</a>
        </Empty>
      ) : (
        <>
          {live.length > 0 && (
            <Section title="In play" count={live.length} live>
              <div className="grid">{live.map(card)}</div>
            </Section>
          )}
          {soon.length > 0 && (
            <Section title="Upcoming" count={soon.length}>
              <div className="grid">{soon.map(card)}</div>
            </Section>
          )}
          {done.length > 0 && (
            <Section title="Settled" count={done.length}>
              <Collapsible items={done.map(card)} limit={3} />
            </Section>
          )}
        </>
      )}
    </>
  );
}

interface DayPage {
  key: string;
  label: string;
  /** "Fri 4 Dec", or "From Mon 7 Dec" for the last page. */
  date: string;
  from: number;
  to: number;
}

/** A betting day runs until 6am, so a game after midnight still counts as tonight. */
const DAY_ROLLOVER_HOURS = 6;

/** Start of the local betting day `offset` days from `now` (unix seconds). */
export function dayStart(now: number, offset: number) {
  const d = new Date((now - DAY_ROLLOVER_HOURS * 3600) * 1000);
  d.setHours(24 * offset + DAY_ROLLOVER_HOURS, 0, 0, 0);
  return d.getTime() / 1000;
}

const shortDate = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

/** Today, tomorrow, the day after, and everything later. */
function dayPages(now: number): DayPage[] {
  const pages: DayPage[] = [0, 1, 2].map((i) => {
    const from = i === 0 ? -Infinity : dayStart(now, i);
    const label = i === 0 ? "Today" : i === 1 ? "Tomorrow" : new Date(dayStart(now, i) * 1000).toLocaleDateString("en-GB", { weekday: "long" });
    return { key: `d${i}`, label, date: shortDate(dayStart(now, i)), from, to: dayStart(now, i + 1) };
  });
  pages.push({ key: "later", label: "Later", date: `From ${shortDate(dayStart(now, 3))}`, from: dayStart(now, 3), to: Infinity });
  return pages;
}

/** The page name mid-sentence: "tomorrow", but "Sunday". */
const inline = (p: DayPage) => (p.key === "d2" ? p.label : p.label.toLowerCase());

function SoonSection({ title, games, now, sports, card, limit }: { title: string; games: Market[]; now: number; sports: boolean; card: (m: Market) => ReactNode; limit: number }) {
  const [sport, setSport] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const present = CATEGORIES.filter((c) => games.some((m) => m.category === c));
  const activeSport = sport && present.includes(sport as (typeof CATEGORIES)[number]) ? sport : null;
  const filtered = games.filter((m) => !activeSport || m.category === activeSport);

  // "Later" only shows up when something is that far out.
  const all = dayPages(now);
  const counts = all.map((p) => filtered.filter((m) => m.closeTime >= p.from && m.closeTime < p.to).length);
  const pages = all.filter((p, i) => p.key !== "later" || counts[i] > 0);
  // Always open on today; the empty state points to the next day with games.
  const index = Math.max(0, pages.findIndex((p) => p.key === (picked ?? "d0")));
  const page = pages[index];
  const shown = filtered.filter((m) => m.closeTime >= page.from && m.closeTime < page.to);
  const go = (i: number) => setPicked(pages[i].key);

  return (
    <Section
      title={title}
      count={filtered.length}
      action={
        sports &&
        present.length > 1 && (
          <FilterMenu active={activeSport ? 1 : 0} label={`Filter ${title.toLowerCase()}`} onClear={() => setSport(null)}>
            <div className="filter-group">
              <span className="filter-label">Sport</span>
              <div className="filter-chips">
                <button type="button" className={`chip ${!activeSport ? "on" : ""}`} aria-pressed={!activeSport} onClick={() => setSport(null)}>
                  All sports
                </button>
                {present.map((c) => (
                  <button key={c} type="button" className={`chip ${activeSport === c ? "on" : ""}`} aria-pressed={activeSport === c} onClick={() => setSport(activeSport === c ? null : c)}>
                    <CategoryIcon category={c} size={16} />
                    {c}
                  </button>
                ))}
              </div>
            </div>
          </FilterMenu>
        )
      }
    >
      {games.length > 0 && (
        <nav className="day-pager" aria-label="Pick a day">
          <button type="button" className="day-arrow" aria-label={index > 0 ? `Show ${inline(pages[index - 1])}` : "No earlier days"} disabled={index === 0} onClick={() => go(index - 1)}>
            <IconChevronLeft size={20} aria-hidden />
          </button>
          <div className="day-label" aria-live="polite">
            <strong>{page.label}</strong>
            <span>
              {page.date} · {shown.length === 1 ? "1 game" : `${shown.length} games`}
            </span>
          </div>
          <div className="day-dots" aria-hidden>
            {pages.map((p, i) => (
              <span key={p.key} className={`${i === index ? "on" : ""} ${counts[all.indexOf(p)] ? "" : "none"}`} />
            ))}
          </div>
          <button type="button" className="day-arrow" aria-label={index < pages.length - 1 ? `Show ${inline(pages[index + 1])}` : "No later days"} disabled={index === pages.length - 1} onClick={() => go(index + 1)}>
            <IconChevronRight size={20} aria-hidden />
          </button>
        </nav>
      )}
      {shown.length ? (
        <Collapsible key={`${activeSport}-${page.key}`} items={shown.map(card)} limit={limit} />
      ) : filtered.length ? (
        <Empty title={`No ${activeSport ? `${activeSport} ` : ""}games ${page.key === "later" ? "later on" : page.label === "Today" || page.label === "Tomorrow" ? page.label.toLowerCase() : `on ${page.label}`}`}>
          {index < pages.length - 1 && counts[all.indexOf(pages[index + 1])] > 0 ? (
            <button type="button" className="link-btn" onClick={() => go(index + 1)}>
              See {inline(pages[index + 1])}
            </button>
          ) : (
            "New games open automatically about three days before kickoff."
          )}
        </Empty>
      ) : games.length ? (
        <Empty title="No games match this sport">
          <button type="button" className="link-btn" onClick={() => setSport(null)}>
            Show all sports
          </button>
        </Empty>
      ) : (
        <Empty title="No games open right now">New games open automatically about three days before kickoff.</Empty>
      )}
    </Section>
  );
}

function FilterMenu({ active, label, onClear, children }: { active: number; label: string; onClear: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="filter-menu" ref={ref}>
      <button type="button" className={`btn filter-btn ${active ? "has-active" : ""}`} aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}>
        <IconAdjustmentsHorizontal size={18} aria-hidden />
        Filter
        {active > 0 && <span className="count">{active}</span>}
      </button>
      {open && (
        <div className="filter-pop" role="group" aria-label={label}>
          {children}
          <div className="filter-foot">
            <button type="button" className="link-btn" onClick={onClear} disabled={!active}>
              Clear filters
            </button>
            <button type="button" className="btn primary" onClick={() => setOpen(false)}>
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ title, count, live, action, children }: { title: string; count?: number; live?: boolean; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2 className="section-title">
          {live && <span className="dot live-dot" aria-hidden />}
          {title}
          {count !== undefined && <span className="count">{count}</span>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Collapsible({ items, limit }: { items: ReactNode[]; limit: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, limit);
  return (
    <>
      <div className="grid">{shown}</div>
      {items.length > limit && (
        <button type="button" className="btn view-all" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `View all ${items.length}`}
          {all ? <IconChevronUp size={18} aria-hidden /> : <IconChevronDown size={18} aria-hidden />}
        </button>
      )}
    </>
  );
}

function Leagues({ markets, now }: { markets: Market[]; now: number }) {
  return (
    <section className="section leagues-section">
      <h2 className="section-title">Leagues</h2>
      <div className="leagues">
        {CATEGORIES.map((c) => {
          const n = markets.filter((m) => m.category === c && phaseOf(m, now) === "upcoming").length;
          return (
            <a key={c} className="league" href={`#/sport/${encodeURIComponent(c)}`}>
              <CategoryIcon category={c} size={26} />
              <span>{c}</span>
              {n > 0 && <small>{n}</small>}
            </a>
          );
        })}
      </div>
    </section>
  );
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      <p>{children}</p>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid" aria-busy="true" aria-label="Loading markets">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="mcard skeleton-card" />
      ))}
    </div>
  );
}
