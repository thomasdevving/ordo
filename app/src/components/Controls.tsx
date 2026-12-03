import { useState } from "react";
import { stateLabel } from "../sim/combo";
import { currentB, prices, YOU, type Sim } from "../sim/engine";
import { duration, pct, usdc } from "../format";

interface ClockProps {
  sim: Sim;
  onClock: (now: number) => void;
  onCrowd: (n: number) => void;
  onReset: () => void;
}

export function ClockBar({ sim, onClock, onCrowd, onReset }: ClockProps) {
  const c = sim.cluster;
  const span = c.closeTime - c.openTime;
  const left = Math.max(0, c.closeTime - sim.now);
  const b = currentB(sim);
  const ratio = b / Number(c.b0);
  const locked = !!sim.settlement;
  return (
    <div className="clock">
      <div className="clock-top">
        <div>
          <div className="eyebrow">Kickoff in</div>
          <div className="clock-time">{duration(left)}</div>
        </div>
        <div className="depth">
          <div className="eyebrow">Pool depth</div>
          <div>
            <b>{usdc(b)}</b> <span className="muted">of {usdc(c.b0)} ({pct(ratio, 0)})</span>
          </div>
          <div className="meter" aria-hidden>
            <span style={{ width: `${ratio * 100}%` }} />
          </div>
        </div>
      </div>
      <input
        type="range"
        className="slider"
        min={0}
        max={span}
        step={300}
        value={span - left}
        disabled={locked}
        aria-label="Time until kickoff"
        onChange={(e) => onClock(c.openTime + Number(e.target.value))}
      />
      <div className="slider-scale">
        <span>market opens</span>
        <span>kickoff</span>
      </div>
      <p className="muted small">
        Depth shrinks with √(time left) toward {pct(c.params.betaMinBps / 10_000, 0)} of b₀ at kickoff, so the same stake moves prices more late on and the
        vault's possible loss keeps falling.
      </p>
      <div className="row-buttons">
        <button type="button" className="ghost" disabled={locked} onClick={() => onCrowd(10)}>
          Simulate 10 crowd trades
        </button>
        <button type="button" className="ghost" disabled={locked} onClick={() => onCrowd(50)}>
          50 more
        </button>
        <button type="button" className="ghost" onClick={onReset}>
          Reset
        </button>
      </div>
    </div>
  );
}

interface SettleProps {
  sim: Sim;
  onSettle: (state: number) => void;
}

export function SettlePanel({ sim, onSettle }: SettleProps) {
  const c = sim.cluster;
  const p = prices(sim);
  const states = c.valid.states(c.numStates).sort((a, b) => p[b] - p[a]);
  const [pick, setPick] = useState<number>(states[0]);
  const s = sim.settlement;

  if (s) {
    const mine = s.payouts.filter((x) => x.owner === YOU);
    const won = mine.reduce((a, x) => a + x.amount, 0n);
    const crowd = s.payouts.filter((x) => x.owner !== YOU).reduce((a, x) => a + x.amount, 0n);
    return (
      <div className="settle">
        <p>
          Settled on <b>{stateLabel(s.state, sim.legs)}</b>.
        </p>
        <div className="stats">
          <div className="stat">
            <div className="k">Your payout</div>
            <div className="v pos">{usdc(won)}</div>
          </div>
          <div className="stat">
            <div className="k">Other traders</div>
            <div className="v">{usdc(crowd)}</div>
          </div>
          <div className="stat">
            <div className="k">Reserved for winners</div>
            <div className="v">{usdc(s.reserved)}</div>
          </div>
          <div className="stat">
            <div className="k">Left for LPs</div>
            <div className="v">{usdc(s.lpPool)}</div>
          </div>
        </div>
        <p className="muted small">Every share in a set that holds the realized outcome pays 1 USDC. Whatever cash is left goes to the LPs pro rata.</p>
      </div>
    );
  }

  return (
    <div className="settle">
      <label className="field">
        <span>Final result</span>
        <select value={pick} onChange={(e) => setPick(Number(e.target.value))}>
          {states.map((w) => (
            <option key={w} value={w}>
              {stateLabel(w, sim.legs)} ({pct(p[w], 1)})
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="primary" onClick={() => onSettle(pick)}>
        Resolve
      </button>
      <p className="muted small">Impossible results are not listed: a result outside the valid states voids the cluster and refunds traders instead.</p>
    </div>
  );
}
