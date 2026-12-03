import type { Pick, Selection } from "../sim/combo";
import type { LegInfo } from "../sim/engine";
import { pct } from "../format";

interface Props {
  legs: LegInfo[];
  marginals: number[];
  selection: Selection;
  onChange: (sel: Selection) => void;
  showTickers?: boolean;
}

export function LegPicker({ legs, marginals, selection, onChange, showTickers }: Props) {
  const toggle = (i: number, p: Exclude<Pick, null>) => {
    const picks = [...selection.picks];
    picks[i] = picks[i] === p ? null : p;
    onChange({ picks });
  };
  return (
    <ul className="legs">
      {legs.map((leg, i) => {
        const yes = marginals[i] ?? 0;
        const pick = selection.custom ? null : selection.picks[i];
        return (
          <li key={i} className="leg">
            <div className="leg-name">
              <span>{leg.name}</span>
              {showTickers && <span className="ticker">{leg.ticker}</span>}
            </div>
            <div className="leg-bar" aria-hidden>
              <span style={{ width: `${yes * 100}%` }} />
            </div>
            <div className="leg-buttons">
              <button type="button" className={`pick yes${pick === "yes" ? " on" : ""}`} aria-pressed={pick === "yes"} onClick={() => toggle(i, "yes")}>
                Yes <b>{pct(yes, 0)}</b>
              </button>
              <button type="button" className={`pick no${pick === "no" ? " on" : ""}`} aria-pressed={pick === "no"} onClick={() => toggle(i, "no")}>
                No <b>{pct(1 - yes, 0)}</b>
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
