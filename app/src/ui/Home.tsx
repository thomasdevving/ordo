import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconAdjustmentsHorizontal, IconChevronDown, IconChevronUp } from "@tabler/icons-react";
import { CATEGORIES, matchesQuery, phaseOf, type Market } from "../data/markets";
import type { Pick } from "../sim/combo";
import { CategoryIcon } from "./bits";
import { featuredMarket, Hero } from "./Hero";
import { MatchCard } from "./MatchCard";

interface Props {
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

export function Home({ markets, error, now, query, category, live, slip, onPick, onBetCombo, balanceCta }: Props) {
  if (error && !markets) return <Empty title="Markets didn't load">{error} The list retries every 30 seconds.</Empty>;
  if (!markets) return <SkeletonGrid />;

  const picksFor = (m: Market) => (slip.address === m.address ? slip.picks : null);
  const card = (m: Market) => <MatchCard key={m.address} market={m} now={now} picks={picksFor(m)} onPick={onPick} />;
  const visible = markets.filter((m) => matchesQuery(m, query) && (!category || m.category === category));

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
            <p className="section-note">Betting closes at kickoff. These pools settle from the official results once the games end.</p>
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
      <SoonSection title={category ? "Upcoming" : "Starting soon"} games={allGames} now={now} sports={!category} card={card} limit={category ? 99 : 6} />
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

const WINDOWS = [
  { key: "all", label: "Any time" },
  { key: "3h", label: "Next 3 hours" },
  { key: "today", label: "Today" },
  { key: "tomorrow", label: "Tomorrow" },
] as const;
type Window = (typeof WINDOWS)[number]["key"];

/** End of the local day `offset` days from `now` (unix seconds). */
function dayEnd(now: number, offset: number) {
  const d = new Date(now * 1000);
  d.setHours(24 * (offset + 1), 0, 0, 0);
  return d.getTime() / 1000;
}

function inWindow(m: Market, w: Window, now: number) {
  if (w === "3h") return m.closeTime - now <= 3 * 3600;
  if (w === "today") return m.closeTime < dayEnd(now, 0);
  if (w === "tomorrow") return m.closeTime >= dayEnd(now, 0) && m.closeTime < dayEnd(now, 1);
  return true;
}

function SoonSection({ title, games, now, sports, card, limit }: { title: string; games: Market[]; now: number; sports: boolean; card: (m: Market) => ReactNode; limit: number }) {
  const [sport, setSport] = useState<string | null>(null);
  const [win, setWin] = useState<Window>("all");
  const present = CATEGORIES.filter((c) => games.some((m) => m.category === c));
  const activeSport = sport && present.includes(sport as (typeof CATEGORIES)[number]) ? sport : null;
  const shown = games.filter((m) => (!activeSport || m.category === activeSport) && inWindow(m, win, now));

  return (
    <Section
      title={title}
      count={shown.length}
      action={
        games.length > 0 && (
          <FilterMenu active={(activeSport ? 1 : 0) + (win !== "all" ? 1 : 0)} label={`Filter ${title.toLowerCase()}`} onClear={() => { setSport(null); setWin("all"); }}>
            {sports && present.length > 1 && (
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
            )}
            <div className="filter-group">
              <span className="filter-label">Kickoff</span>
              <div className="filter-chips">
                {WINDOWS.map((w) => (
                  <button key={w.key} type="button" className={`chip ${win === w.key ? "on" : ""}`} aria-pressed={win === w.key} onClick={() => setWin(w.key)}>
                    {w.label}
                  </button>
                ))}
              </div>
            </div>
          </FilterMenu>
        )
      }
    >
      {shown.length ? (
        <Collapsible key={`${activeSport}-${win}`} items={shown.map(card)} limit={limit} />
      ) : games.length ? (
        <Empty title="No games match these filters">
          <button type="button" className="link-btn" onClick={() => { setSport(null); setWin("all"); }}>
            Clear filters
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
