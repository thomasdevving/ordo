import { useState } from "react";
import { lpSummary, maxLossForDeposit } from "@predictorial/sdk";
import { stateLabel } from "../sim/combo";
import { lpValueByState, prices, type Sim } from "../sim/engine";
import { parseUsdc, pct, usdc, usdcSigned } from "../format";
import { Stat } from "./Solvency";

interface Props {
  sim: Sim;
  onRestart?: (deposit: bigint) => void;
}

export function LpPanel({ sim, onRestart }: Props) {
  const c = sim.cluster;
  const [text, setText] = useState("5000");
  const amount = parseUsdc(text);
  const preview = amount && amount > 0n ? maxLossForDeposit(Number(amount), c.params.depthMult, c.params.pMinPpm) : null;
  const summary = lpSummary(c);
  const rows = lpValueByState(sim);
  const p = prices(sim);
  const deposit = sim.lpDeposit;
  const span = rows.reduce((m, r) => {
    const a = r.pnl < 0n ? -r.pnl : r.pnl;
    return a > m ? a : m;
  }, 1n);
  const expectedPnl = summary.expectedLpValue - Number(deposit);
  const settledValue = sim.settlement ? sim.settlement.lpPool : null;

  return (
    <div className="lp">
      <div className="lp-preview">
        <label className="field">
          <span>Deposit (USDC)</span>
          <input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        {preview ? (
          <div className="stats">
            <Stat k="Max loss" v={usdc(preview.bound)} tone="neg" />
            <Stat k="Opening depth b₀" v={usdc(preview.b0)} />
            <Stat k={`Loss bound b₀·ln(1/p_min)`} v={usdc(preview.b0 * Math.log(1_000_000 / c.params.pMinPpm))} />
          </div>
        ) : (
          <p className="hint warn">Enter an amount.</p>
        )}
        <p className="muted small">
          Plain LMSR could lose {c.params.depthMult}× the deposit at this depth. Here the loss stops at the deposit: buys are capped at{" "}
          {pct(c.params.exposureLimitBps / 10_000, 0)} of cash per outcome and nothing trades if cash would fall below the worst payout.
        </p>
        {onRestart && amount !== null && amount > 0n && (
          <button type="button" className="ghost" onClick={() => onRestart(amount)}>
            Restart the simulation with this deposit
          </button>
        )}
      </div>

      <div className="stats">
        <Stat k="Deposited" v={usdc(deposit)} />
        <Stat k="Fees earned" v={usdc(sim.vaultFees)} tone="pos" />
        <Stat k="Worst case" v={usdcSigned(summary.worstCaseLpValue - deposit)} tone={summary.worstCaseLpValue >= deposit ? "pos" : "neg"} />
        <Stat k="Expected at current prices" v={usdcSigned(expectedPnl)} tone={expectedPnl >= 0 ? "pos" : "neg"} />
      </div>
      {settledValue !== null && (
        <p className="toast">
          Settled: the LP pool gets {usdc(settledValue)} USDC ({usdcSigned(settledValue - deposit)}).
        </p>
      )}

      <div className="lp-rows">
        <div className="lp-head">
          <span>If it ends as…</span>
          <span className="num">LP value</span>
          <span className="num">P&amp;L</span>
        </div>
        {rows.map((r) => {
          const w = Number(r.pnl) / Number(span);
          return (
            <div key={r.state} className={`lp-row${sim.settlement?.state === r.state ? " won" : ""}`} title={`${pct(p[r.state], 2)} likely`}>
              <span className="lp-label">
                {stateLabel(r.state, sim.legs)}
                <small className="muted"> · {pct(p[r.state], 1)}</small>
              </span>
              <span className="num">{usdc(r.value)}</span>
              <span className={`num ${r.pnl >= 0n ? "pos" : "neg"}`}>{usdcSigned(r.pnl)}</span>
              <span className="pnl-bar" aria-hidden>
                <span className={r.pnl >= 0n ? "up" : "down"} style={{ width: `${Math.abs(w) * 50}%` }} />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
