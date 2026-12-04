import { createSolanaRpc, fetchAllClusters, fetchCluster, fetchLegByAddress, fetchLiveMarket, tradingEnd, type Cluster } from "@predictorial/sdk";
import type { Address, LegInfo, Sim } from "./engine";
import { YOU } from "./engine";
import { DEMO_WALLET } from "./demo";

export const DEFAULT_RPC = "https://api.devnet.solana.com";

export interface LiveCluster {
  address: Address;
  cluster: Cluster;
}

export async function listClusters(rpcUrl: string): Promise<LiveCluster[]> {
  const rpc = createSolanaRpc(rpcUrl);
  const rows = await fetchAllClusters(rpc);
  return rows.sort((a, b) => Number(b.cluster.cash - a.cluster.cash));
}

async function legInfos(rpcUrl: string, cluster: Cluster): Promise<LegInfo[]> {
  const rpc = createSolanaRpc(rpcUrl);
  const legs = await Promise.all(cluster.legs.map((a) => fetchLegByAddress(rpc, a).catch(() => null)));
  return legs.map((l, i) => {
    const name = l?.ticker || `Leg ${i + 1}`;
    return { name, ticker: l?.ticker ?? cluster.legs[i], yesLabel: name, noLabel: `not ${name}` };
  });
}

/**
 * A local copy of an onchain cluster. Trades made in the app apply to the
 * copy only; the Blink link is how a trade reaches the program.
 */
export async function simFromLive(rpcUrl: string, address: Address, known?: Cluster): Promise<Sim> {
  const rpc = createSolanaRpc(rpcUrl);
  const cluster = known ?? (await fetchCluster(rpc, address));
  if (!cluster) throw new Error("cluster account not found");
  const [legs, live] = await Promise.all([legInfos(rpcUrl, cluster), cluster.live ? fetchLiveMarket(rpc, address) : null]);
  const now = Math.floor(Date.now() / 1000);
  return {
    address,
    title: legs.map((l) => l.name).join(" / "),
    subtitle: `Live cluster · ${cluster.statusName} · local copy`,
    source: "live",
    legs,
    cluster,
    live,
    now: Math.min(Math.max(now, cluster.openTime), tradingEnd(cluster, live)),
    positions: [],
    wallets: { [YOU]: DEMO_WALLET },
    vaultFees: 0n,
    lpDeposit: cluster.totalLpShares,
    settlement: null,
    trades: [],
  };
}
