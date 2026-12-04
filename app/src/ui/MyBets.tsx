import { useEffect, useState } from "react";
import { useWalletAccountTransactionSendingSigner } from "@solana/react";
import type { UiWalletAccount } from "@wallet-standard/react";
import { IconExternalLink } from "@tabler/icons-react";
import { fetchPositions, type Position } from "@predictorial/sdk";
import type { Address } from "@solana/kit";
import { explorerTx, planCashOut, planClaim } from "../chain/onchain";
import { CHAIN, explainSimulation, useChainVersion, useDevnetAccount, useTx } from "../chain/useTx";
import { RPC_URL } from "../config";
import { displayName, odds, phaseOf, type Market } from "../data/markets";
import { legsOf, loadPool, rpc, simFromMarket, type PoolAccounts } from "../data/pool";
import { selectionFromSet, type Pick } from "../sim/combo";
import type { Carry } from "./BetSlip";
import { isOpen, priceOf, quoteCashOut } from "../sim/engine";
import { usdc } from "../format";
import { WalletButton } from "../components/WalletButton";
import { StatePill } from "./bits";
import { Empty } from "./Home";
import { Portfolio } from "./Portfolio";
import { fetchBettor, type Bettor } from "../data/social";

interface Row {
  address: string;
  position: Position;
  market: Market | null;
  pool: PoolAccounts | null;
}

type OnCarry = (carry: Carry, picks: Pick[] | null) => void;

export function MyBets({ markets, now, onCarry }: { markets: Market[] | null; now: number; onCarry: OnCarry }) {
  const { account, wrongChain } = useDevnetAccount();
  return (
    <div className="bets">
      <h1 className="page-title">My bets</h1>
      {account && (
        <p className="lede">
          Your bets also make up your <a href={`#/u/${account.address}`}>public record</a>: anyone can check it, and copy your open bets.
        </p>
      )}
      {wrongChain && <Empty title="Wrong network">Switch your wallet to Solana devnet to see your bets.</Empty>}
      {!account && !wrongChain && (
        <div className="empty">
          <b>Connect a wallet to see your bets</b>
          <p>Bets live onchain under your wallet address, so they follow you to any device.</p>
          <WalletButton />
        </div>
      )}
      {account && <MyPortfolio key={`p-${account.address}`} address={account.address} />}
      {account && <h2 className="section-title">Open bets</h2>}
      {account && <BetList key={account.address} account={account} markets={markets} now={now} onCarry={onCarry} />}
    </div>
  );
}

/** Analytics over every bet this wallet placed, settled ones included (from the indexer's record). */
function MyPortfolio({ address }: { address: string }) {
  const version = useChainVersion();
  const [bettor, setBettor] = useState<Bettor | null>(null);
  useEffect(() => {
    let live = true;
    fetchBettor(address)
      .then((b) => live && setBettor(b))
      .catch(() => {
        /* the record is extra; My bets still works from the chain */
      });
    return () => {
      live = false;
    };
  }, [address, version]);
  if (!bettor || !bettor.bets.length) return null;
  return (
    <>
      <Portfolio bettor={bettor} />
      <p className="fine">
        Settled bets and their transactions are on your <a href={`#/u/${address}`}>public record</a>.
      </p>
    </>
  );
}

function BetList({ account, markets, now, onCarry }: { account: UiWalletAccount; markets: Market[] | null; now: number; onCarry: OnCarry }) {
  const version = useChainVersion();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signer = useWalletAccountTransactionSendingSigner(account, CHAIN);
  const tx = useTx(signer);
  const [acting, setActing] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchPositions(rpc, account.address as Address)
      .then(async (ps) => {
        const open = ps.filter((p) => p.position.shares > 0n);
        const out = await Promise.all(
          open.map(async (p) => ({
            address: p.address,
            position: p.position,
            market: markets?.find((m) => m.address === p.position.cluster) ?? null,
            pool: await loadPool(p.position.cluster, true).catch(() => null),
          })),
        );
        if (live) setRows(out.sort((a, b) => (b.market?.closeTime ?? 0) - (a.market?.closeTime ?? 0)));
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
    // Markets refresh every 30 s; positions reload on wallet change and after transactions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.address, version, markets === null]);

  if (error) return <Empty title="Couldn't read your bets">{error}</Empty>;
  if (!rows)
    return (
      <div className="bet-list" aria-busy="true">
        {[0, 1].map((i) => (
          <div key={i} className="bet skeleton-card" />
        ))}
      </div>
    );
  if (!rows.length)
    return (
      <Empty title="No bets yet">
        Pick a game on the <a href="#/sports">games page</a> and place your first combo.
      </Empty>
    );

  return (
    <>
      {tx.pending && (
        <div className="review-box wide" role="group" aria-label="Review before signing">
          <b>Check before you sign</b>
          <ul>
            {tx.pending.plan.summary.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {tx.pending.sim.ok ? <p className="note ok">Simulation passed.</p> : <p className="note warn">{explainSimulation(tx.pending.sim)}</p>}
          <div className="review-actions">
            <button type="button" className="btn primary" disabled={!tx.pending.sim.ok || tx.phase !== "review"} onClick={() => void tx.approve()}>
              {tx.phase === "signing" ? "Waiting for wallet…" : tx.phase === "confirming" ? "Confirming…" : "Sign"}
            </button>
            <button type="button" className="btn ghost" disabled={tx.phase !== "review"} onClick={tx.reset}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {tx.phase === "done" && tx.signature && (
        <p className="note ok">
          Done.{" "}
          <a href={explorerTx(RPC_URL, tx.signature)} target="_blank" rel="noreferrer">
            View transaction <IconExternalLink size={14} aria-hidden />
          </a>
        </p>
      )}
      {tx.error && <p className="note warn">{tx.error}</p>}
      <ul className="bet-list">
        {rows.map((r) => (
          <BetRow
            key={r.address}
            row={r}
            now={now}
            busy={tx.phase === "preparing" && acting === r.address}
            disabled={tx.phase !== "idle" && tx.phase !== "done"}
            onCarry={onCarry}
            onAct={(kind, label) => {
              setActing(r.address);
              void tx.prepare(r.position.cluster, (ctx) => (kind === "cashout" ? planCashOut(ctx, r.position, label) : planClaim(ctx, r.position, label)));
            }}
          />
        ))}
      </ul>
    </>
  );
}

function BetRow({
  row,
  now,
  busy,
  disabled,
  onAct,
  onCarry,
}: {
  row: Row;
  now: number;
  busy: boolean;
  disabled: boolean;
  onAct: (kind: "cashout" | "claim", label: string) => void;
  onCarry: OnCarry;
}) {
  const { position: p, market: m, pool } = row;
  const c = pool?.cluster ?? null;
  const legs = m ? legsOf(m) : null;
  const sel = c ? selectionFromSet(p.outcomeSet, c.numLegs, c.valid) : null;
  const pickLines =
    legs && sel && !sel.custom
      ? sel.picks.map((pk, i) => (pk ? (pk === "yes" ? legs[i].yesLabel : legs[i].noLabel) : null)).filter((x): x is string => !!x)
      : [c && legs ? p.outcomeSet.describe(legs.map((l) => l.name), c.valid) : "Combo"];
  const label = pickLines.join(" + ");
  const status = c?.statusName;
  const won = status === "settled" && c ? p.outcomeSet.contains(c.realizedState) : null;
  const sim = m && pool ? simFromMarket(m, pool) : null;
  const price = sim ? priceOf(sim, p.outcomeSet) : null;
  const cashOut = sim && isOpen(sim) ? quoteCashOut(sim, { owner: "you", set: p.outcomeSet, shares: p.shares, netCost: p.netCost, feesPaid: p.feesPaid }) : null;
  const staked = p.netCost + p.feesPaid;
  const game = m ? displayName(m) : "Pool " + p.cluster.slice(0, 4);
  const carry = (kind: Carry["kind"]): Carry => ({ kind, position: p, label, game });

  return (
    <li className={`bet ${won === true ? "won" : won === false ? "lost" : ""}`}>
      <div className="bet-head">
        <a href={`#/m/${p.cluster}`}>{m ? displayName(m) : "Pool " + p.cluster.slice(0, 4)}</a>
        {m && <StatePill market={m} now={now} />}
      </div>
      <ul className="bet-picks">
        {pickLines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <dl className="bet-nums">
        <div>
          <dt>Staked</dt>
          <dd>{usdc(staked > 0n ? staked : 0n)}</dd>
        </div>
        <div>
          <dt>{won === true ? "Won" : "Pays"}</dt>
          <dd>{usdc(p.shares)}</dd>
        </div>
        {price !== null && status === "open" && (
          <div>
            <dt>Odds now</dt>
            <dd>{odds(price)}</dd>
          </div>
        )}
      </dl>
      <div className="bet-actions">
        {cashOut?.ok && (
          <button type="button" className="btn ghost" disabled={disabled} onClick={() => onAct("cashout", label)}>
            {busy ? "Checking…" : `Cash out ${usdc(cashOut.total)}`}
          </button>
        )}
        {cashOut?.ok && sel && !sel.custom && (
          <button type="button" className="btn ghost" disabled={disabled} onClick={() => onCarry(carry("edit"), sel.picks)}>
            Edit picks
          </button>
        )}
        {(status === "settled" || status === "voided") && (won !== false || status === "voided") && (
          <button type="button" className="btn primary" disabled={disabled} onClick={() => onAct("claim", label)}>
            {busy ? "Checking…" : status === "voided" ? "Claim refund" : `Claim ${usdc(p.shares)}`}
          </button>
        )}
        {won === true && (
          <button type="button" className="btn ghost" disabled={disabled} onClick={() => onCarry(carry("roll"), null)}>
            Roll into another game
          </button>
        )}
        {won === false && <span className="fine">This combo lost.</span>}
        {m && phaseOf(m, now) === "inplay" && <span className="fine">In play. Settles after the game.</span>}
      </div>
    </li>
  );
}
