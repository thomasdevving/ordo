import { useMemo } from "react";
import type { Quote } from "@predictorial/sdk";
import { emptySelection, hasPicks, naivePrice, selectionLabel, selectionSet, type Selection } from "../sim/combo";
import { isOpen, marginals, priceOf, quoteForStake, walletOf, YOU, type Sim } from "../sim/engine";
import { parseUsdc, pct, pts, shares, usdc } from "../format";

interface Props {
  sim: Sim;
  selection: Selection;
  onSelection: (sel: Selection) => void;
  stake: string;
  onStake: (s: string) => void;
  onBuy: (q: Quote) => void;
  integrator?: boolean;
  message?: string | null;
}

const CLIP_NOTES: Record<string, string> = {
  size: "Clipped to the largest single trade (25% of current depth).",
  exposure: "Clipped: the vault is near its exposure limit on these outcomes.",
};

export function useComboQuote(sim: Sim, selection: Selection, stake: string, integrator = false) {
  return useMemo(() => {
    const c = sim.cluster;
    const set = selectionSet(selection, c.numLegs, c.valid);
    const picked = hasPicks(selection);
    const joint = picked ? priceOf(sim, set) : 0;
    const naive = naivePrice(selection, marginals(sim));
    const amount = parseUsdc(stake);
    let quote: Quote | null = null;
    let error: string | null = null;
    if (!picked) error = null;
    else if (set.isEmpty()) error = "These picks cannot all happen together.";
    else if (c.valid.andNot(set).isEmpty()) error = "That covers every outcome; pick something that can lose.";
    else if (!isOpen(sim)) error = sim.settlement ? "This cluster has settled." : "Trading is closed.";
    else if (amount === null || amount === 0n) error = "Enter a stake.";
    else {
      quote = quoteForStake(sim, set, amount, { integrator });
      if (!quote.ok) error = quote.reason ?? "No quote.";
    }
    return { set, picked, joint, naive, amount, quote: quote?.ok ? quote : null, error };
  }, [sim, selection, stake, integrator]);
}

export function ComboSlip({ sim, selection, onSelection, stake, onStake, onBuy, integrator, message }: Props) {
  const { set, picked, joint, naive, amount, quote, error } = useComboQuote(sim, selection, stake, integrator);
  const wallet = walletOf(sim, YOU) ?? 0n;
  const short = quote ? wallet < quote.total : false;
  const lift = naive && naive > 0 ? joint / naive - 1 : null;
  const label = selectionLabel(selection, sim.legs, set, sim.cluster.valid);

  return (
    <div className="slip">
      <div className="slip-head">
        <div>
          <div className="eyebrow">Your combo</div>
          <div className="slip-title">{label}</div>
        </div>
        {picked && (
          <button type="button" className="link" onClick={() => onSelection(emptySelection(sim.cluster.numLegs))}>
            Clear
          </button>
        )}
      </div>

      {picked && !set.isEmpty() && (
        <div className="compare">
          <div>
            <div className="k">Combo price</div>
            <div className="v big">{pct(joint)}</div>
          </div>
          <div>
            <div className="k">Legs multiplied</div>
            <div className="v">{naive === null ? "–" : pct(naive)}</div>
          </div>
          <div>
            <div className="k">Correlation</div>
            <div className={`v ${lift === null ? "" : lift >= 0 ? "pos" : "neg"}`}>
              {lift === null ? "–" : `${lift >= 0 ? "+" : "−"}${Math.abs(lift * 100).toFixed(0)}%`}
            </div>
          </div>
        </div>
      )}
      {lift !== null && Math.abs(lift) > 0.05 && (
        <p className="hint">
          {lift > 0
            ? "These legs tend to happen together, so the combo costs more than multiplying the single prices."
            : "These legs pull against each other, so the combo is cheaper than multiplying the single prices."}
        </p>
      )}

      <label className="field">
        <span>Stake (USDC, fees included)</span>
        <input inputMode="decimal" value={stake} onChange={(e) => onStake(e.target.value)} placeholder="25.00" />
      </label>
      <div className="chips">
        {[5, 25, 100, 250].map((v) => (
          <button key={v} type="button" className="chip" onClick={() => onStake(String(v))}>
            {v}
          </button>
        ))}
      </div>

      {quote && (
        <dl className="quote">
          <div>
            <dt>Shares</dt>
            <dd>{shares(quote.shares)}</dd>
          </div>
          <div>
            <dt>Avg price</dt>
            <dd>{pct(quote.avgPrice, 2)}</dd>
          </div>
          <div>
            <dt>Fee</dt>
            <dd>
              {usdc(quote.fee.total)} <small>({pct(Number(quote.fee.total) / Number(quote.cost < 0n ? -quote.cost : quote.cost), 2)})</small>
            </dd>
          </div>
          <div>
            <dt>Price impact</dt>
            <dd>{pts(quote.priceAfter - quote.priceBefore)}</dd>
          </div>
          <div>
            <dt>Slippage vs fair</dt>
            <dd>{pct(quote.avgPrice / quote.priceBefore - 1, 2)}</dd>
          </div>
          <div>
            <dt>You pay</dt>
            <dd>{usdc(quote.total)}</dd>
          </div>
          <div className="win">
            <dt>Payout if it wins</dt>
            <dd>
              {usdc(quote.shares)} <small>({(Number(quote.shares) / Number(quote.total)).toFixed(2)}×)</small>
            </dd>
          </div>
        </dl>
      )}
      {quote?.clippedBy && CLIP_NOTES[quote.clippedBy] && <p className="hint warn">{CLIP_NOTES[quote.clippedBy]}</p>}
      {picked && error && <p className="hint warn">{error}</p>}
      {!picked && <p className="hint">Pick Yes or No on any legs above. One leg is a single bet; two or more make a combo.</p>}

      <button type="button" className="primary" disabled={!quote || short} onClick={() => quote && onBuy(quote)}>
        {short ? "Not enough USDC" : quote ? `Buy for ${usdc(quote.total)} USDC` : "Buy"}
      </button>
      <div className="wallet-line">
        Wallet <b>{usdc(wallet)} USDC</b>
        {amount !== null && quote?.clippedBy && <span> · {usdc((amount ?? 0n) - quote.total)} unspent</span>}
      </div>
      {message && <p className="toast">{message}</p>}
    </div>
  );
}
