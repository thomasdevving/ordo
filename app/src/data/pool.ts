/**
 * A pool's onchain state as a Sim, so quotes use the SDK's exact mirror of the
 * program's fill. Leg wording comes from /markets; the cluster comes from the RPC.
 */
import { useCallback, useEffect, useState } from "react";
import { createSolanaRpc, fetchCluster, type Cluster } from "@predictorial/sdk";
import { RPC_URL } from "../config";
import type { Address, LegInfo, Sim } from "../sim/engine";
import { displayName, legLabel, noLabel, type Market } from "./markets";

export const rpc = createSolanaRpc(RPC_URL);

const cache = new Map<string, Promise<Cluster | null>>();

export function loadCluster(address: string, fresh = false): Promise<Cluster | null> {
  if (fresh || !cache.has(address)) {
    const p = fetchCluster(rpc, address as Address).catch((e) => {
      cache.delete(address);
      throw e;
    });
    cache.set(address, p);
  }
  return cache.get(address)!;
}

export function legsOf(m: Market): LegInfo[] {
  return m.legs.map((l, i) => {
    const name = legLabel(m, i);
    return { name, short: name, ticker: l.ticker, yesLabel: name, noLabel: noLabel(name) };
  });
}

export function simFromMarket(m: Market, cluster: Cluster): Sim {
  const now = Math.floor(Date.now() / 1000);
  return {
    address: m.address as Address,
    title: displayName(m),
    subtitle: m.category,
    source: "live",
    legs: legsOf(m),
    cluster,
    now: Math.min(Math.max(now, cluster.openTime), cluster.closeTime),
    positions: [],
    wallets: {},
    vaultFees: 0n,
    lpDeposit: cluster.totalLpShares,
    settlement: null,
    trades: [],
  };
}

export interface PoolState {
  sim: Sim | null;
  error: string | null;
  refresh: () => void;
}

/** Load one pool; `refresh` re-reads it from the chain (after a trade). */
export function usePool(market: Market | null | undefined): PoolState {
  const [sim, setSim] = useState<Sim | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const address = market?.address;

  useEffect(() => {
    if (!market) return;
    let live = true;
    setError(null);
    loadCluster(market.address, version > 0)
      .then((c) => {
        if (!live) return;
        if (!c) setError("This pool was not found on devnet.");
        else setSim(simFromMarket(market, c));
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
    // The market object is refetched every 30 s; reload only when the pool or version changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, version]);

  useEffect(() => setSim((s) => (s && s.address === address ? s : null)), [address]);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  return { sim: sim && sim.address === address ? sim : null, error, refresh };
}
