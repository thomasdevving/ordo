/**
 * Wallet-side hooks: the connected devnet account, its test USDC balance, and a
 * plan → simulate → review → sign → confirm flow for any planned transaction.
 */
import { useCallback, useEffect, useState } from "react";
import type { Address, TransactionSendingSigner } from "@solana/kit";
import { useSelectedWalletAccount } from "@solana/react";
import type { UiWalletAccount } from "@wallet-standard/react";
import { associatedTokenAddress, fetchConfig } from "@predictorial/sdk";
import { RPC_URL, USDC_MINT } from "../config";
import { loadPool, rpc } from "../data/pool";
import { buildMessage, chainFor, confirm, send, simulate, type Lifetime, type Message, type PlannedTx, type Simulation } from "./onchain";

export const CHAIN = chainFor(RPC_URL);

/** The selected account if it can sign on devnet; `wrongChain` when it is on another network. */
export function useDevnetAccount(): { account: UiWalletAccount | null; wrongChain: boolean } {
  const [selected] = useSelectedWalletAccount();
  if (!selected) return { account: null, wrongChain: false };
  if (!selected.chains.includes(CHAIN)) return { account: null, wrongChain: true };
  return { account: selected, wrongChain: false };
}

// A tiny event bus so the top bar balance and My bets refresh after any confirmed transaction.
const listeners = new Set<() => void>();
export const onChainChange = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const chainChanged = () => listeners.forEach((fn) => fn());

export function useChainVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => onChainChange(() => setV((n) => n + 1)), []);
  return v;
}

/**
 * Test USDC balance in base units; null when the wallet has no USDC account yet.
 * `checked` is the owner the last finished read was for, so callers can tell
 * "no account" apart from "not read yet".
 */
export function useUsdcBalance(owner: string | null | undefined): { balance: bigint | null; loading: boolean; checked: string | null } {
  const version = useChainVersion();
  const [balance, setBalance] = useState<bigint | null>(null);
  const [loading, setLoading] = useState(false);
  const [checked, setChecked] = useState<string | null>(null);
  useEffect(() => {
    if (!owner) {
      setBalance(null);
      setChecked(null);
      return;
    }
    let live = true;
    setLoading(true);
    associatedTokenAddress(owner as Address, USDC_MINT as Address)
      .then((ata) => rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send())
      .then((r) => live && setBalance(BigInt(r.value.amount)))
      .catch(() => live && setBalance(null))
      .finally(() => {
        if (!live) return;
        setLoading(false);
        setChecked(owner);
      });
    return () => {
      live = false;
    };
  }, [owner, version]);
  return { balance, loading, checked };
}

export type TxPhase = "idle" | "preparing" | "review" | "signing" | "confirming" | "done";
export type Pending = { plan: PlannedTx; message: Message; lifetime: Lifetime; sim: Simulation };
export type PlanCtx = Parameters<typeof import("./onchain").planBuy>[0];

export interface TxFlow {
  phase: TxPhase;
  pending: Pending | null;
  error: string | null;
  signature: string | null;
  prepare: (cluster: string, make: (ctx: PlanCtx) => Promise<PlannedTx>) => Promise<void>;
  approve: () => Promise<void>;
  reset: () => void;
}

const message = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  if (/reject|denied|cancel/i.test(m)) return "You declined the request in your wallet.";
  return m;
};

export function useTx(signer: TransactionSendingSigner, onConfirmed?: () => void): TxFlow {
  const [phase, setPhase] = useState<TxPhase>("idle");
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signature, setSignature] = useState<string | null>(null);

  const prepare = useCallback(
    async (clusterAddress: string, make: (ctx: PlanCtx) => Promise<PlannedTx>) => {
      setError(null);
      setSignature(null);
      setPhase("preparing");
      try {
        const [config, pool] = await Promise.all([fetchConfig(rpc), loadPool(clusterAddress, true)]);
        if (!config || !pool) throw new Error("Could not read this pool from devnet. Try again in a moment.");
        const plan = await make({ signer, clusterAddress: clusterAddress as Address, cluster: pool.cluster, live: pool.live, config, now: Math.floor(Date.now() / 1000) });
        const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
        const msg = buildMessage(signer, lifetime, plan.instructions);
        const sim = await simulate(rpc, msg);
        setPending({ plan, message: msg, lifetime, sim });
        setPhase("review");
      } catch (e) {
        setError(message(e));
        setPhase("idle");
      }
    },
    [signer],
  );

  const approve = useCallback(async () => {
    if (!pending) return;
    setError(null);
    setPhase("signing");
    try {
      const sig = await send(pending.message);
      setSignature(sig);
      setPhase("confirming");
      const res = await confirm(rpc, sig, pending.lifetime.lastValidBlockHeight);
      setPending(null);
      if (!res.ok) {
        setError(explainFailure(res.error));
        setPhase("idle");
        return;
      }
      setPhase("done");
      chainChanged();
      onConfirmed?.();
    } catch (e) {
      setError(message(e));
      setPhase(pending ? "review" : "idle");
    }
  }, [pending, onConfirmed]);

  const reset = useCallback(() => {
    setPending(null);
    setError(null);
    setPhase("idle");
  }, []);

  return { phase, pending, error, signature, prepare, approve, reset };
}

/** Friendly reasons for program errors seen in simulation. */
const CUSTOM: Record<number, string> = {
  6010: "Betting on this game closed before your bet landed.",
  6015: "The pool can't take more on this outcome right now. Try a smaller stake.",
  6016: "The price moved before your bet landed. Review the new price and try again.",
  6024: "Live betting paused before your bet landed. Try again in a few seconds.",
  6025: "The live price went stale before your bet landed. Try again in a few seconds.",
};

/** A failed transaction's error, in words, for the program errors a bettor can hit. */
export function explainFailure(err: string | undefined): string {
  const code = Number(/"Custom":(\d+)/.exec(err ?? "")?.[1]);
  return CUSTOM[code] ?? `The transaction failed: ${err ?? "unknown error"}`;
}

export function explainSimulation(sim: Simulation): string {
  const logs = sim.logs.join("\n");
  if (/insufficient funds|0x1\b/i.test(logs)) return "Not enough test USDC in this wallet.";
  if (/AccountNotInitialized|could not find account|InvalidAccountData/i.test(logs + (sim.error ?? ""))) return "This wallet has no test USDC account yet. Get test USDC first.";
  if (/LiveSuspended/i.test(logs)) return "Live betting is paused for a moment while prices catch up. Try again in a few seconds.";
  if (/PriceStale/i.test(logs)) return "Waiting for a fresh live price. Try again in a few seconds.";
  if (/TradingClosed|closed/i.test(logs)) return "Betting on this game has closed.";
  if (/Slippage/i.test(logs)) return "The price moved. Review the new price and try again.";
  if (/Exposure/i.test(logs)) return "The pool can't take more on this outcome right now. Try a smaller stake.";
  return sim.error ? `Simulation failed: ${sim.error}` : "Simulation failed.";
}
