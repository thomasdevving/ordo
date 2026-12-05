import { useEffect, useState, type ReactNode } from "react";
import { useWalletAccountTransactionSendingSigner } from "@solana/react";
import type { UiWalletAccount } from "@wallet-standard/react";
import { IconChevronUp, IconExternalLink, IconTicket, IconTrash, IconX } from "@tabler/icons-react";
import { associatedTokenAddress, type OutcomeSet, type Position, type Quote } from "@predictorial/sdk";
import { isAddress, type Address } from "@solana/kit";
import { useComboQuote } from "../components/ComboSlip";
import { explorerTx, planBuy, planEdit, planRoll } from "../chain/onchain";
import { CHAIN, explainSimulation, useDevnetAccount, useTx, useUsdcBalance } from "../chain/useTx";
import { RPC_URL } from "../config";
import { odds } from "../data/markets";
import { loadPool, rpc } from "../data/pool";
import { useName } from "../data/social";
import { hasPicks, naivePrice, selectionLabel, type Pick } from "../sim/combo";
import { marginals, quote as quoteSim, quoteCashOut, type Sim } from "../sim/engine";
import { shortAddr, usdc } from "../format";
import { ShareSlip } from "../components/ShareSlip";
import { WalletButton } from "../components/WalletButton";

/**
 * Money a slip moves instead of new stake: an open bet being swapped for new
 * picks in the same game, or a winning bet's payout rolled into another game.
 */
export interface Carry {
  kind: "edit" | "roll";
  position: Position;
  /** The bet it comes from, in words. */
  label: string;
  /** That bet's game. */
  game: string;
}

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
  carry: Carry | null;
  onDropCarry: () => void;
  /** Wallet whose bet this slip copies; it earns the referral share of the fee. */
  copiedFrom: string | null;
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
        {props.carry && <CarryNote carry={props.carry} onDrop={props.onDropCarry} empty={!pool || count === 0} />}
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

/**
 * The largest bet this combo takes right now. It comes from the pool's size
 * and what it already owes on these outcomes, so it's the same number for
 * every wallet, whatever their record.
 */
function MaxBet({ sim, set }: { sim: Sim; set: OutcomeSet }) {
  const top = quoteSim(sim, set, "buy", 10n ** 15n);
  if (!top.ok) return null;
  return (
    <p className="max-bet">
      Max bet on this combo now <b>{usdc(top.total)} USDC</b>. The same for every wallet: Ordo never limits anyone for winning.{" "}
      <a href="#/risks">Why</a>
    </p>
  );
}

function CarryNote({ carry, onDrop, empty }: { carry: Carry; onDrop: () => void; empty: boolean }) {
  return (
    <div className="carry" role="status">
      <b>{carry.kind === "edit" ? "Editing your bet" : `Rolling ${usdc(carry.position.shares)} in winnings`}</b>
      <p>
        {carry.label} <span className="muted">· {carry.game}</span>
      </p>
      {empty && <p className="fine">{carry.kind === "edit" ? "Pick the new legs for this game." : "Pick any open game and build the combo to roll into."}</p>}
      <button type="button" className="link-btn" onClick={onDrop}>
        {carry.kind === "edit" ? "Keep my bet as it is" : "Don't roll"}
      </button>
    </div>
  );
}

/** What a carried bet brings to the slip, in USDC, when it can be moved right now. */
function carriedAmount(carry: Carry | null, sim: Sim): { amount: bigint | null; why: string | null } {
  if (!carry) return { amount: null, why: null };
  if (carry.kind === "roll") return { amount: carry.position.shares, why: null };
  if (carry.position.cluster !== sim.address) return { amount: null, why: "An edit stays in the same game. Go back to that game, or keep your bet." };
  const q = quoteCashOut(sim, { owner: "you", set: carry.position.outcomeSet, shares: carry.position.shares, netCost: carry.position.netCost, feesPaid: carry.position.feesPaid });
  return q.ok ? { amount: q.total, why: null } : { amount: null, why: q.reason ?? "This bet can't be cashed out right now." };
}

function SlipBody({ pool, sim, picks, onRemove, stake, onStake, onPracticeBuy, practiceBalance, faucet, onPlaced, carry: carryIn, onDropCarry, copiedFrom }: Props & { pool: SlipPool; sim: Sim }) {
  const selection = { picks };
  const carry = pool.mode === "live" ? carryIn : null;
  const carried = carriedAmount(carry, sim);
  const effectiveStake = carried.amount !== null ? (Number(carried.amount) / 1e6).toFixed(2) : stake;
  const { set, joint, naive, quote, error, amount } = useComboQuote(sim, selection, effectiveStake);
  const label = selectionLabel(selection, sim.legs, set, sim.cluster.valid);
  const count = picks.filter(Boolean).length;
  const legP = marginals(sim);
  const payoutX = quote ? Number(quote.shares) / Number(quote.total) : null;
  const naiveOdds = naivePrice(selection, legP);
  const [practiceMsg, setPracticeMsg] = useState<string | null>(null);

  return (
    <div className="slip-body">
      <p className="slip-game">{pool.title}</p>
      {copiedFrom && pool.mode === "live" && !carry && <CopiedNote from={copiedFrom} />}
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

      {carry ? (
        <dl className="slip-sum carry-sum">
          <div>
            <dt>{carry.kind === "edit" ? "Moves from your bet" : "Winnings rolled"}</dt>
            <dd>{carried.amount !== null ? usdc(carried.amount) : "–"}</dd>
          </div>
        </dl>
      ) : (
        <>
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
        </>
      )}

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
      {hasPicks(selection) && !set.isEmpty() && <MaxBet sim={sim} set={set} />}
      {quote?.clippedBy && (
        <p className="note">
          {quote.clippedBy === "exposure" ? "The pool is near its limit on these outcomes, so only part of your stake fits." : "Stake trimmed to the largest single bet this pool takes right now."}{" "}
          {amount !== null && `${usdc(amount - quote.total)} USDC stays in your wallet.`}
        </p>
      )}
      {carried.why ? <p className="note warn">{carried.why}</p> : error && <p className="note warn">{error}</p>}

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
          <LivePlace
            sim={sim}
            set={set}
            label={label}
            quote={carried.why ? null : quote}
            stake={amount}
            faucet={faucet}
            onPlaced={onPlaced}
            carry={carried.why ? null : carry}
            onCarried={onDropCarry}
            referrer={carry ? null : copiedFrom}
          />
          {!set.isEmpty() && <ShareSlip key={`${pool.address}:${set.toHex()}`} cluster={pool.address} set={set} stake={Number(stake) || null} label={label} odds={odds(joint)} />}
        </>
      )}
    </div>
  );
}

interface PlaceProps {
  sim: Sim;
  set: OutcomeSet;
  label: string;
  quote: Quote | null;
  stake: bigint | null;
  faucet: ReactNode;
  onPlaced: () => void;
  carry: Carry | null;
  onCarried: () => void;
  referrer: string | null;
}

function CopiedNote({ from }: { from: string }) {
  const name = useName(from);
  return (
    <p className="copied">
      Copying <a href={`#/u/${from}`}>{name ?? shortAddr(from)}</a>'s bet. They earn part of the fee; your price is the same.
    </p>
  );
}

/** The referrer's USDC account, when it exists and isn't the bettor's own. */
async function referralAccount(referrer: string | null, bettor: string, mint: Address): Promise<Address | undefined> {
  // The referrer comes from a shared link, so anything odd just means no referral.
  if (!referrer || referrer === bettor || !isAddress(referrer)) return undefined;
  try {
    const ata = await associatedTokenAddress(referrer, mint);
    const info = await rpc.getAccountInfo(ata, { encoding: "base64", commitment: "confirmed" }).send();
    return info?.value ? ata : undefined;
  } catch {
    return undefined;
  }
}

function LivePlace(p: PlaceProps) {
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

function Signed({ account, sim, set, label, quote, stake, faucet, onPlaced, carry, onCarried, referrer }: PlaceProps & { account: UiWalletAccount }) {
  const signer = useWalletAccountTransactionSendingSigner(account, CHAIN);
  const [moved, setMoved] = useState<Carry | null>(null);
  const tx = useTx(signer, () => {
    onPlaced();
    if (moved) onCarried();
  });
  const { balance } = useUsdcBalance(account.address);
  // A carried bet pays for itself; only slippage can touch the wallet.
  const short = !carry && quote && balance !== null && balance < quote.total;
  const place = () => {
    if (!quote) return;
    setMoved(carry);
    if (carry?.kind === "edit") return void tx.prepare(sim.address, (ctx) => planEdit(ctx, carry.position, set, carry.label, label));
    if (carry?.kind === "roll")
      return void tx.prepare(carry.position.cluster, async (ctx) => {
        const to = await loadPool(sim.address, true);
        if (!to) throw new Error("Could not read that game from devnet. Try again in a moment.");
        return planRoll(ctx, carry.position, carry.label, { address: sim.address as never, cluster: to.cluster, live: to.live, set, label });
      });
    if (stake) void tx.prepare(sim.address, async (ctx) => planBuy(ctx, set, stake, label, undefined, await referralAccount(referrer, account.address, ctx.cluster.mint)));
  };

  if (tx.phase === "done" && tx.signature)
    return (
      <div className="placed" role="status">
        <b>{moved?.kind === "edit" ? "Bet updated" : moved?.kind === "roll" ? "Winnings rolled" : "Bet placed"}</b>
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
            {tx.phase === "signing" ? "Waiting for wallet…" : tx.phase === "confirming" ? "Confirming…" : moved ? "Sign" : "Sign and place bet"}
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
      {!carry && (balance === null || balance === 0n) ? (
        <div className="connect-cta">
          {faucet}
          <p className="fine">You need test USDC on devnet to place a bet.</p>
        </div>
      ) : (
        <button
          type="button"
          className="btn primary block"
          disabled={!quote || (!carry && !stake) || !!short || tx.phase === "preparing"}
          onClick={place}
        >
          {tx.phase === "preparing"
            ? "Checking the price…"
            : short
              ? "Not enough test USDC"
              : carry?.kind === "edit"
                ? "Swap my bet"
                : carry?.kind === "roll"
                  ? `Claim and roll${quote ? ` · ${usdc(quote.total)}` : ""}`
                  : quote
                    ? `Place bet · ${usdc(quote.total)} USDC`
                    : "Place bet"}
        </button>
      )}
      {balance !== null && balance > 0n && <p className="fine">Balance {usdc(balance)} test USDC · max 1% price move</p>}
      {tx.error && <p className="note warn">{tx.error}</p>}
    </>
  );
}
