import { stateLabel } from "../sim/combo";
import { exposureCap, maxLiability, type Sim } from "../sim/engine";
import { pct, usdc } from "../format";
import { shortName } from "./HeatMap";

export function Solvency({ sim }: { sim: Sim }) {
  const c = sim.cluster;
  const cash = c.cash;
  const cap = exposureCap(c);
  const worst = maxLiability(c);
  const capShare = c.params.exposureLimitBps / 10_000;
  const states = c.valid.states(c.numStates);
  const code = (w: number) =>
    sim.legs.map((l, i) => (((w >> i) & 1) === 1 ? "✓" : "✗") + (l.short ?? shortName(l.name))).join(" ");

  return (
    <div className="solvency">
      <div className="stats">
        <Stat k="Vault cash" v={usdc(cash)} />
        <Stat k="Worst-case payout" v={usdc(worst)} />
        <Stat k="Headroom" v={usdc(cash - worst)} tone={cash >= worst ? "pos" : "neg"} />
        <Stat k={`Exposure cap (${pct(capShare, 0)})`} v={usdc(cap)} />
      </div>
      <div className="bars" style={{ ["--cap" as string]: `${capShare * 100}%` }}>
        <div className="bars-legend">
          <span>
            <i className="sw owed" /> owed if this happens
          </span>
          <span>
            <i className="sw capline" /> exposure cap
          </span>
          <span className="muted">bar width = share of vault cash</span>
        </div>
        {states.map((w) => {
          const l = c.liability[w] > 0n ? c.liability[w] : 0n;
          const share = cash > 0n ? Number(l) / Number(cash) : 0;
          return (
            <div key={w} className="bar-row" title={stateLabel(w, sim.legs)}>
              <span className="bar-label">{code(w)}</span>
              <span className="bar-track">
                <span className={`bar-fill${share > capShare ? " over" : ""}`} style={{ width: `${Math.min(100, share * 100)}%` }} />
                <span className="bar-cap" />
              </span>
              <span className="bar-value">{usdc(l)}</span>
            </div>
          );
        })}
      </div>
      <p className="muted small">
        Each buy is clipped so no outcome owes more than {pct(capShare, 0)} of cash, and fees rise as an outcome nears that line. A trade that would leave cash below the
        worst-case payout is rejected, so every bar stays inside the vault.
      </p>
      <div className="stats">
        <Stat k="Volume" v={usdc(c.volume)} />
        <Stat k="Trades" v={c.tradeCount.toString()} />
        <Stat k="Protocol fees" v={usdc(c.protocolFees)} />
        <Stat k="Integrator fees" v={usdc(c.integratorFees)} />
      </div>
    </div>
  );
}

export function Stat({ k, v, tone }: { k: string; v: string; tone?: "pos" | "neg" }) {
  return (
    <div className="stat">
      <div className="k">{k}</div>
      <div className={`v ${tone ?? ""}`}>{v}</div>
    </div>
  );
}
