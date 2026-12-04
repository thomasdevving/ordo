import { useEffect, useState, type ReactNode } from "react";
import { useWalletAccountTransactionSendingSigner } from "@solana/react";
import type { UiWalletAccount } from "@wallet-standard/react";
import { IconChevronUp, IconExternalLink, IconTicket, IconTrash, IconX } from "@tabler/icons-react";
import type { OutcomeSet, Quote } from "@predictorial/sdk";
import { useComboQuote } from "../components/ComboSlip";
import { explorerTx, planBuy } from "../chain/onchain";
import { CHAIN, explainSimulation, useDevnetAccount, useTx, useUsdcBalance } from "../chain/useTx";
import { RPC_URL } from "../config";
import { odds } from "../data/markets";
import { hasPicks, naivePrice, selectionLabel, type Pick } from "../sim/combo";
import { marginals, type Sim } from "../sim/engine";
import { usdc } from "../format";
import { ShareSlip } from "../components/ShareSlip";
import { WalletButton } from "../components/WalletButton";

export interface SlipPool {
  mode: "live" | "practice";
  address: string;
  title: string;
  sim: Sim | null;
  error: string | null;
}

interface Props {
  pool: SlipPool | null;
  picks: Pick[];
  onRemove: (leg: number) => void;
  onClear: () => void;
  stake: string;
  onStake: (s: string) => void;
  onPracticeBuy: (set: OutcomeSet, q: Quote, label: string) => string | null;
  practiceBalance: bigint;
  /** Rendered when the wallet has no test USDC. */
  faucet: ReactNode;
  onPlaced: () => void;
}

export function BetSlip(props: Props) {
  const { pool, picks } = props;
  const count = picks.filter(Boolean).length;
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (!count) setSheet(false);
  }, [count]);
  useEffect(() => {
    const close = () => setSheet(false);
    window.addEventListener("hashchange", close);
    return () => window.removeEventListener("hashchange", close);
  }, []);

  return (
    <aside className={`slip ${sheet ? "sheet-open" : ""} ${count ? "has-picks" : ""}`} aria-label="Bet slip">
      <button type="button" className="slip-bar" onClick={() => setSheet(!sheet)} aria-expanded={sheet}>
        <IconTicket size={20} aria-hidden />
        <span>Bet slip</span>
        {count > 0 && <span className="count">{count}</span>}
        <IconChevronUp className="slip-bar-chev" size={18} aria-hidden />
      </button>
      <div className="slip-panel">
        <header className="slip-top">
          <h2>
            Bet slip {count > 0 && <span className="count">{count}</span>}
          </h2>
          {count > 0 && (
            <button type="button" className="icon-btn" onClick={props.onClear} aria-label="Clear slip">
              <IconTrash size={18} />
            </button>
          )}
          <button type="button" className="icon-btn sheet-close" onClick={() => setSheet(false)} aria-label="Close slip">
            <IconX size={18} />
          </button>
        </header>
        {!pool || count === 0 ? (
          <div className="slip-empty">
            <IconTicket size={36} stroke={1.25} aria-hidden />
            <b>Your slip is empty</b>
            <p>Tap odds on any game. Two or more picks from the same game make a combo, priced as one bet.</p>
          </div>
        ) : !pool.sim ? (
          <div className="slip-empty">{pool.error ? <p className="warn">{pool.error}</p> : <span className="skeleton wide" />}</div>
        ) : (
          <SlipBody {...props} pool={pool} sim={pool.sim} />
        )}
      </div>
    </aside>
  );
}

function SlipBody({ pool, sim, picks, onRemove, stake, onStake, onPracticeBuy, practiceBalance, faucet, onPlaced }: Props & { pool: SlipPool; sim: Sim }) {
  const selection = { picks };
  const { set, joint, naive, quote, error, amount } = useComboQuote(sim, selection, stake);
  const label = selectionLabel(selection, sim.legs, set, sim.cluster.valid);
  const count = picks.filter(Boolean).length;
  const legP = marginals(sim);
  const payoutX = quote ? Number(quote.shares) / Number(quote.total) : null;
  const naiveOdds = naivePrice(selection, legP);
  const [practiceMsg, setPracticeMsg] = useState<string | null>(null);

  return (
    <div className="slip-body">
      <p className="slip-game">{pool.title}</p>
      <ul className="slip-picks">
        {picks.map((p, i) =>
          p ? (
            <li key={i}>
              <div>
                <b>{p === "yes" ? sim.legs[i].yesLabel : sim.legs[i].noLabel}</b>
                <span>{p === "yes" ? "Yes" : "No"}</span>
              </div>
              <span className="slip-pick-odds">{odds(p === "yes" ? legP[i] : 1 - legP[i])}</span>
              <button type="button" className="icon-btn" onClick={() => onRemove(i)} aria-label={`Remove ${sim.legs[i].name}`}>
                <IconX size={16} />
              </button>
            </li>
          ) : null,
        )}
      </ul>

      {hasPicks(selection) && !set.isEmpty() && (
        <div className="combo-odds">
          <span>{count > 1 ? "Combo odds" : "Odds"}</span>
          <b>{odds(joint)}</b>
          {payoutX && (
            <p className="combo-eff">
              Your {usdc(quote!.total)} stake pays {payoutX.toFixed(2)}× after the fee and the price move your bet causes.
            </p>
          )}
          {count > 1 && naiveOdds !== null && naiveOdds > 0 && Math.abs(joint / naiveOdds - 1) > 0.03 && (
            <p>
              {joint > naiveOdds
                ? "These picks tend to happen together, so they're priced as the one outcome they are, not as unrelated bets."
                : "These picks pull against each other, so landing all of them is rarer and the combo pays more."}
            </p>
          )}
        </div>
      )}

      <label className="stake">
        <span>Stake</span>
        <div className="stake-input">
          <input inputMode="decimal" value={stake} onChange={(e) => onStake(e.target.value)} placeholder="0.00" aria-label="Stake in test USDC" />
          <small>USDC</small>
        </div>
      </label>
      <div className="quick">
        {[5, 10, 25, 100].map((v) => (
          <button key={v} type="button" className={Number(stake) === v ? "on" : ""} onClick={() => onStake(String(v))}>
            {v}
          </button>
        ))}
      </div>

      <dl className="slip-sum">
        <div>
          <dt>Fees included</dt>
          <dd>{quote ? usdc(quote.fee.total) : "–"}</dd>
        </div>
        <div className="payout">
          <dt>Payout if it wins</dt>
          <dd>
            {quote ? usdc(quote.shares) : "–"}
            {payoutX && <small> · {payoutX.toFixed(2)}×</small>}
          </dd>
        </div>
      </dl>
      {quote?.clippedBy && (
        <p className="note">
          {quote.clippedBy === "exposure" ? "The pool is near its limit on these outcomes, so only part of your stake fits." : "Stake trimmed to the largest single bet this pool takes right now."}{" "}
          {amount !== null && `${usdc(amount - quote.total)} USDC stays in your wallet.`}
        </p>
      )}
      {error && <p className="note warn">{error}</p>}

      {pool.mode === "practice" ? (
        <>
          <button
            type="button"
            className="btn primary block"
            disabled={!quote || practiceBalance < (quote?.total ?? 0n)}
            onClick={() => quote && setPracticeMsg(onPracticeBuy(set, quote, label))}
          >
            {quote && practiceBalance < quote.total ? "Not enough practice USDC" : quote ? `Place practice bet · ${usdc(quote.total)}` : "Place practice bet"}
          </button>
          <p className="fine">Practice balance {usdc(practiceBalance)} USDC. Nothing is sent onchain.</p>
          {practiceMsg && <p className="note ok">{practiceMsg}</p>}
        </>
      ) : (
        <>
          <LivePlace sim={sim} set={set} label={label} quote={quote} stake={amount} faucet={faucet} onPlaced={onPlaced} />
          {!set.isEmpty() && <ShareSlip key={`${pool.address}:${set.toHex()}`} cluster={pool.address} set={set} stake={Number(stake) || null} label={label} odds={odds(joint)} />}
        </>
      )}
    </div>
  );
}

function LivePlace(p: { sim: Sim; set: OutcomeSet; label: string; quote: Quote | null; stake: bigint | null; faucet: ReactNode; onPlaced: () => void }) {
  const { account, wrongChain } = useDevnetAccount();
  if (wrongChain) return <p className="note warn">Switch your wallet to Solana devnet to bet. This beta uses test USDC only.</p>;
  if (!account)
    return (
      <div className="connect-cta">
        <WalletButton label="Connect wallet to bet" block />
        <p className="fine">Devnet beta: bets use free test USDC, not real money.</p>
      </div>
    );
  return <Signed key={account.address} account={account} {...p} />;
}

function Signed({ account, sim, set, label, quote, stake, faucet, onPlaced }: { account: UiWalletAccount; sim: Sim; set: OutcomeSet; label: string; quote: Quote | null; stake: bigint | null; faucet: ReactNode; onPlaced: () => void }) {
  const signer = useWalletAccountTransactionSendingSigner(account, CHAIN);
  const tx = useTx(signer, onPlaced);
  const { balance } = useUsdcBalance(account.address);
  const short = quote && balance !== null && balance < quote.total;

  if (tx.phase === "done" && tx.signature)
    return (
      <div className="placed" role="status">
        <b>Bet placed</b>
        <p>{label}</p>
        <div className="placed-links">
          <a href={explorerTx(RPC_URL, tx.signature)} target="_blank" rel="noreferrer">
            View transaction <IconExternalLink size={14} aria-hidden />
          </a>
          <a href="#/bets">My bets</a>
        </div>
        <button type="button" className="btn ghost block" onClick={tx.reset}>
          Bet again
        </button>
      </div>
    );

  if (tx.pending && (tx.phase === "review" || tx.phase === "signing" || tx.phase === "confirming"))
    return (
      <div className="review-box" role="group" aria-label="Review before signing">
        <b>Check before you sign</b>
        <ul>
          {tx.pending.plan.summary.map((l) => (
            <li key={l}>{l}</li>
          ))}
          <li className="fine">Paid from {account.address.slice(0, 4)}…{account.address.slice(-4)} on Solana devnet</li>
        </ul>
        {tx.pending.sim.ok ? <p className="note ok">Simulation passed. Your wallet will ask you to approve.</p> : <p className="note warn">{explainSimulation(tx.pending.sim)}</p>}
        <div className="review-actions">
          <button type="button" className="btn primary" disabled={!tx.pending.sim.ok || tx.phase !== "review"} onClick={() => void tx.approve()}>
            {tx.phase === "signing" ? "Waiting for wallet…" : tx.phase === "confirming" ? "Confirming…" : "Sign and place bet"}
          </button>
          <button type="button" className="btn ghost" disabled={tx.phase !== "review"} onClick={tx.reset}>
            Cancel
          </button>
        </div>
        {tx.error && <p className="note warn">{tx.error}</p>}
      </div>
    );

  return (
    <>
      {balance === null || balance === 0n ? (
        <div className="connect-cta">
          {faucet}
          <p className="fine">You need test USDC on devnet to place a bet.</p>
        </div>
      ) : (
        <button
          type="button"
          className="btn primary block"
          disabled={!quote || !stake || !!short || tx.phase === "preparing"}
          onClick={() => quote && stake && void tx.prepare(sim.address, (ctx) => planBuy(ctx, set, stake, label))}
        >
          {tx.phase === "preparing" ? "Checking the price…" : short ? "Not enough test USDC" : quote ? `Place bet · ${usdc(quote.total)} USDC` : "Place bet"}
        </button>
      )}
      {balance !== null && balance > 0n && <p className="fine">Balance {usdc(balance)} test USDC · max 1% price move</p>}
      {tx.error && <p className="note warn">{tx.error}</p>}
    </>
  );
}
