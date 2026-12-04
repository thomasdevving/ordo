import { useCallback, useEffect, useMemo, useState } from "react";
import type { Address } from "@solana/kit";
import { useSelectedWalletAccount, useWalletAccountTransactionSendingSigner } from "@solana/react";
import type { UiWalletAccount } from "@wallet-standard/react";
import { createSolanaRpc, type OutcomeSet } from "@predictorial/sdk";
import {
  buildMessage,
  canSendOn,
  chainFor,
  confirm,
  explorerTx,
  loadWalletView,
  planBuy,
  planCashOut,
  planClaim,
  planDeposit,
  planWithdrawLp,
  send,
  simulate,
  type Lifetime,
  type Message,
  type PlannedTx,
  type Simulation,
  type SolanaChain,
  type WalletView,
} from "../chain/onchain";
import { parseUsdc, shortAddr, usdc } from "../format";

interface Props {
  rpcUrl: string;
  clusterAddress: Address;
  set: OutcomeSet | null;
  comboLabel: string;
  stake: bigint | null;
  legNames: string[];
  /** Called after a confirmed transaction so the page reloads the cluster. */
  onConfirmed: () => void;
}

export function OnchainPanel(props: Props) {
  const [selected] = useSelectedWalletAccount();
  const chain = chainFor(props.rpcUrl);
  if (!canSendOn(chain)) return <p className="hint warn">The program is not deployed to mainnet. Point the RPC at devnet or a local validator.</p>;
  if (!selected) return <p className="muted">Connect a Solana wallet (top right) to trade this cluster onchain.</p>;
  if (!selected.chains.includes(chain))
    return (
      <p className="hint warn">
        {shortAddr(selected.address)} is not on {chain}. Switch your wallet's network to match the RPC.
      </p>
    );
  return <Connected key={`${selected.address}:${chain}`} account={selected} chain={chain} {...props} />;
}

type Pending = { plan: PlannedTx; message: Message; lifetime: Lifetime; sim: Simulation };
type Phase = "idle" | "preparing" | "review" | "sending" | "confirming";

function Connected({ account, chain, rpcUrl, clusterAddress, set, comboLabel, stake, legNames, onConfirmed }: Props & { account: UiWalletAccount; chain: SolanaChain }) {
  const signer = useWalletAccountTransactionSendingSigner(account, chain);
  const rpc = useMemo(() => createSolanaRpc(rpcUrl), [rpcUrl]);
  const [view, setView] = useState<WalletView | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSig, setLastSig] = useState<string | null>(null);
  const [deposit, setDeposit] = useState("100");

  const refresh = useCallback(async () => {
    try {
      setView(await loadWalletView(rpc, clusterAddress, signer.address));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [rpc, clusterAddress, signer.address]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const prepare = async (make: (ctx: Parameters<typeof planBuy>[0]) => Promise<PlannedTx>) => {
    setError(null);
    setLastSig(null);
    setPhase("preparing");
    try {
      const fresh = await loadWalletView(rpc, clusterAddress, signer.address);
      setView(fresh);
      const plan = await make({
        signer,
        clusterAddress,
        cluster: fresh.cluster,
        live: fresh.live,
        config: fresh.config,
        now: Math.floor(Date.now() / 1000),
      });
      const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const message = buildMessage(signer, lifetime, plan.instructions);
      const sim = await simulate(rpc, message);
      setPending({ plan, message, lifetime, sim });
      setPhase("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("idle");
    }
  };

  const approve = async () => {
    if (!pending) return;
    setError(null);
    setPhase("sending");
    try {
      const sig = await send(pending.message);
      setLastSig(sig);
      setPhase("confirming");
      const res = await confirm(rpc, sig, pending.lifetime.lastValidBlockHeight);
      if (!res.ok) setError(`Transaction failed: ${res.error}`);
      setPending(null);
      await refresh();
      onConfirmed();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPhase("idle");
    }
  };

  const cluster = view?.cluster;
  const status = cluster?.statusName;
  const busy = phase !== "idle" && phase !== "review";
  const label = (s: OutcomeSet) => s.describe(legNames, cluster?.valid);
  const depositAmount = parseUsdc(deposit);

  return (
    <div className="onchain">
      <div className="onchain-meta muted small">
        <span>
          {chain} · <code>{rpcUrl}</code>
        </span>
        <span>
          Wallet <code>{shortAddr(signer.address)}</code> · {view?.usdc != null ? `${usdc(view.usdc)} USDC` : "no USDC account"}
        </span>
      </div>

      {pending && phase === "review" ? (
        <div className="review" role="dialog" aria-label="Review transaction">
          <h3>Review before signing</h3>
          <ul>
            {pending.plan.summary.map((line) => (
              <li key={line}>{line}</li>
            ))}
            <li className="muted small">
              Fee payer <code>{shortAddr(signer.address)}</code> · {chain} · {pending.plan.instructions.length} instruction(s)
            </li>
          </ul>
          <p className={pending.sim.ok ? "hint" : "hint warn"}>
            Simulation {pending.sim.ok ? "passed" : `failed: ${pending.sim.error}`}
            {pending.sim.unitsConsumed != null && ` · ${pending.sim.unitsConsumed.toString()} CU`}
          </p>
          {!pending.sim.ok && pending.sim.logs.length > 0 && (
            <pre className="logs">{pending.sim.logs.slice(-6).join("\n")}</pre>
          )}
          <div className="row">
            <button type="button" disabled={!pending.sim.ok} onClick={approve}>
              Sign and send
            </button>
            <button type="button" className="ghost" onClick={() => { setPending(null); setPhase("idle"); }}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="row">
            <button
              type="button"
              disabled={busy || !set || !stake || status !== "open"}
              onClick={() => set && stake && prepare((ctx) => planBuy(ctx, set, stake, comboLabel))}
            >
              {phase === "preparing" ? "Simulating…" : `Buy onchain${stake ? ` · ${usdc(stake)} USDC` : ""}`}
            </button>
            {status && status !== "open" && <span className="muted small">Cluster is {status}; buying is closed.</span>}
          </div>

          <h3>Your onchain positions</h3>
          {view && view.positions.length === 0 && <p className="muted small">None in this cluster yet.</p>}
          {view && view.positions.length > 0 && (
            <table>
              <tbody>
                {view.positions.map(({ address, position }) => (
                  <tr key={address}>
                    <td>{label(position.outcomeSet)}</td>
                    <td className="num">{usdc(position.shares)} sh</td>
                    <td className="num">
                      {status === "open" && (
                        <button type="button" className="ghost" disabled={busy} onClick={() => prepare((ctx) => planCashOut(ctx, position, label(position.outcomeSet)))}>
                          Cash out
                        </button>
                      )}
                      {(status === "settled" || status === "voided") && (
                        <button type="button" className="ghost" disabled={busy} onClick={() => prepare((ctx) => planClaim(ctx, position, label(position.outcomeSet)))}>
                          Claim
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h3>Liquidity</h3>
          {view?.lp && <p className="small">Your LP stake: {usdc(view.lp.lp.deposited)} USDC deposited ({usdc(view.lp.lp.shares)} LP shares).</p>}
          {status === "funding" && (
            <div className="row">
              <label className="field">
                <span>Deposit USDC</span>
                <input value={deposit} onChange={(e) => setDeposit(e.target.value)} inputMode="decimal" />
              </label>
              <button type="button" className="ghost" disabled={busy || !depositAmount} onClick={() => depositAmount && prepare((ctx) => planDeposit(ctx, depositAmount))}>
                Review deposit
              </button>
            </div>
          )}
          {view?.lp && (status === "settled" || status === "voided") && (
            <button type="button" className="ghost" disabled={busy} onClick={() => view.lp && prepare((ctx) => planWithdrawLp(ctx, view.lp!.lp))}>
              Withdraw LP share
            </button>
          )}
        </>
      )}

      {phase === "sending" && <p className="hint">Waiting for your wallet…</p>}
      {phase === "confirming" && <p className="hint">Confirming…</p>}
      {lastSig && (
        <p className="hint">
          Sent:{" "}
          <a href={explorerTx(rpcUrl, lastSig)} target="_blank" rel="noreferrer">
            {shortAddr(lastSig)}
          </a>
        </p>
      )}
      {error && <p className="hint warn">{error}</p>}
    </div>
  );
}
