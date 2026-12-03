import type { OutcomeSet } from "@predictorial/sdk";
import { selectionFromSet, selectionLabel } from "../sim/combo";
import { isOpen, priceOf, quoteCashOut, YOU, type Sim } from "../sim/engine";
import { pct, shares, usdc, usdcSigned } from "../format";

interface Props {
  sim: Sim;
  onCashOut: (set: OutcomeSet) => void;
}

export function Positions({ sim, onCashOut }: Props) {
  const mine = sim.positions.filter((p) => p.owner === YOU);
  const c = sim.cluster;
  const settled = sim.settlement;
  if (!mine.length) return <p className="muted">No positions yet. Buy a combo and it shows up here with a live cash-out price.</p>;

  let totalPnl = 0n;
  const rows = mine.map((pos) => {
    const label = selectionLabel(selectionFromSet(pos.set, c.numLegs, c.valid), sim.legs, pos.set, c.valid);
    const basis = pos.netCost + pos.feesPaid;
    let value = 0n;
    let note = "";
    let canSell = false;
    if (settled) {
      value = pos.set.contains(settled.state) ? pos.shares : 0n;
      note = pos.shares === 0n ? "closed" : value > 0n ? "won" : "lost";
    } else if (pos.shares === 0n) {
      note = "closed";
    } else {
      const q = quoteCashOut(sim, pos);
      if (q.ok) {
        value = q.total;
        canSell = isOpen(sim);
        if (q.shares !== -pos.shares) note = `sells ${shares(-q.shares)} now (${q.clippedBy})`;
      } else note = q.reason ?? "no bid";
    }
    const pnl = value - basis;
    totalPnl += pnl;
    return { pos, label, basis, value, pnl, note, canSell };
  });

  return (
    <div className="positions">
      <table>
        <thead>
          <tr>
            <th>Combo</th>
            <th className="num">Shares</th>
            <th className="num">Paid</th>
            <th className="num">{settled ? "Paid out" : "Cash-out"}</th>
            <th className="num">P&amp;L</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map(({ pos, label, basis, value, pnl, note, canSell }) => (
            <tr key={pos.set.toHex()}>
              <td>
                <div className="pos-label">{label}</div>
                <div className="muted small">
                  {settled ? note : `now ${pct(priceOf(sim, pos.set))}${note ? ` · ${note}` : ""}`}
                </div>
              </td>
              <td className="num">{shares(pos.shares)}</td>
              <td className="num">{usdc(basis)}</td>
              <td className="num">{usdc(value)}</td>
              <td className={`num ${pnl > 0n ? "pos" : pnl < 0n ? "neg" : ""}`}>{usdcSigned(pnl)}</td>
              <td className="num">
                {canSell && (
                  <button type="button" className="ghost" onClick={() => onCashOut(pos.set)}>
                    Cash out
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>Total</td>
            <td />
            <td />
            <td />
            <td className={`num ${totalPnl > 0n ? "pos" : totalPnl < 0n ? "neg" : ""}`}>{usdcSigned(totalPnl)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
      <p className="muted small">Paid is net of anything already sold back, fees included. Cash-out is what selling every share returns right now, after fees.</p>
    </div>
  );
}
