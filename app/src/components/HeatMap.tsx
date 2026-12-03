import { Fragment, useState } from "react";
import type { OutcomeSet } from "@predictorial/sdk";
import { stateLabel } from "../sim/combo";
import { prices, type Sim } from "../sim/engine";
import { pct, usdc } from "../format";

interface Props {
  sim: Sim;
  selected: OutcomeSet | null;
  onPick?: (state: number) => void;
}

export function shortName(name: string): string {
  return name.length <= 10 ? name : name.split(/[\s-]+/).filter(Boolean).pop()!.slice(0, 10);
}

export function HeatMap({ sim, selected, onPick }: Props) {
  const c = sim.cluster;
  const k = c.numLegs;
  const colBits = Math.ceil(k / 2);
  const rowBits = k - colBits;
  const cols = 1 << colBits;
  const rows = 1 << rowBits;
  const p = prices(sim);
  const top = Math.max(...p);
  const [hover, setHover] = useState<number | null>(null);
  const realized = sim.settlement?.state ?? null;
  const shown = hover ?? realized;

  const axis = (value: number, from: number, count: number) =>
    Array.from({ length: count }, (_, j) => {
      const leg = sim.legs[from + j];
      const yes = ((value >> j) & 1) === 1;
      return (
        <span key={j} className={yes ? "ax yes" : "ax no"}>
          {yes ? "✓" : "✗"} {leg.short ?? shortName(leg.name)}
        </span>
      );
    });

  return (
    <div className="heat">
      <div className="heat-grid" style={{ gridTemplateColumns: `minmax(64px, auto) repeat(${cols}, minmax(0, 1fr))` }}>
        <div />
        {Array.from({ length: cols }, (_, col) => (
          <div key={`c${col}`} className="heat-axis col">
            {axis(col, 0, colBits)}
          </div>
        ))}
        {Array.from({ length: rows }, (_, row) => (
          <Fragment key={row}>
            <div className="heat-axis row">{axis(row, colBits, rowBits)}</div>
            {Array.from({ length: cols }, (_, col) => {
              const w = col | (row << colBits);
              const valid = c.valid.contains(w);
              const share = valid && top > 0 ? Math.sqrt(p[w] / top) : 0;
              const cls = ["cell", valid ? "" : "invalid", selected?.contains(w) ? "sel" : "", realized === w ? "won" : ""].join(" ");
              return (
                <button
                  key={w}
                  type="button"
                  className={cls}
                  disabled={!valid}
                  style={valid ? { ["--heat" as string]: `${Math.round(share * 88)}%` } : undefined}
                  onMouseEnter={() => setHover(w)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(w)}
                  onBlur={() => setHover(null)}
                  onClick={() => valid && onPick?.(w)}
                  aria-label={`${stateLabel(w, sim.legs)}: ${valid ? pct(p[w]) : "impossible"}`}
                >
                  {valid ? pct(p[w], p[w] < 0.1 ? 1 : 0) : "—"}
                </button>
              );
            })}
          </Fragment>
        ))}
      </div>
      <div className="heat-detail" aria-live="polite">
        {shown === null ? (
          <span className="muted">Hover a cell for the outcome and what the house owes on it. Click to bet on that exact outcome.</span>
        ) : (
          <>
            <div className="heat-state">{stateLabel(shown, sim.legs)}</div>
            {c.valid.contains(shown) ? (
              <div className="heat-nums">
                <span>
                  Probability <b>{pct(p[shown], 2)}</b>
                </span>
                <span>
                  House owes <b>{usdc(c.liability[shown] > 0n ? c.liability[shown] : 0n)}</b>
                </span>
                <span>
                  LP left <b>{usdc(c.cash - (c.liability[shown] > 0n ? c.liability[shown] : 0n))}</b>
                </span>
                {realized === shown && <span className="tag">settled here</span>}
              </div>
            ) : (
              <div className="muted">Impossible: this combination cannot happen, so it is never priced.</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
