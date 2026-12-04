import { createSolanaRpc, getBase58Decoder, getAddressEncoder, type Address } from "@solana/kit";
import {
  ACCOUNT_DISCRIMINATORS,
  CLUSTER_LAYOUT,
  decodeCluster,
  decodeConfig,
  decodeLeg,
  decodeLiveMarket,
  decodeLpPosition,
  decodePosition,
  POSITION_OWNER_OFFSET,
  type Cluster,
  type Config,
  type Leg,
  type LiveMarket,
  type LpPosition,
  type Position,
} from "./accounts";
import { PROGRAM_ID } from "./constants";
import { parseLedger, type LedgerView } from "./ledger";
import { configAddress, legAddress, liveAddress } from "./pda";

export type Rpc = ReturnType<typeof createSolanaRpc>;

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b58 = getBase58Decoder();
const addrEnc = getAddressEncoder();

// Reads use "confirmed" so state shows up right after a confirmed transaction;
// the RPC default ("finalized") lags by about 13 seconds.
export async function fetchRaw(rpc: Rpc, address: Address): Promise<Uint8Array | null> {
  const { value } = await rpc.getAccountInfo(address, { encoding: "base64", commitment: "confirmed" }).send();
  return value ? b64(value.data[0]) : null;
}

/** Several accounts in one request (getMultipleAccounts takes up to 100). */
export async function fetchRawMany(rpc: Rpc, addresses: Address[]): Promise<(Uint8Array | null)[]> {
  const out: (Uint8Array | null)[] = [];
  for (let i = 0; i < addresses.length; i += 100) {
    const { value } = await rpc.getMultipleAccounts(addresses.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }).send();
    for (const a of value) out.push(a ? b64(a.data[0]) : null);
  }
  return out;
}

export async function fetchConfig(rpc: Rpc): Promise<Config | null> {
  const d = await fetchRaw(rpc, await configAddress());
  return d ? decodeConfig(d) : null;
}

export async function fetchCluster(rpc: Rpc, address: Address): Promise<Cluster | null> {
  const d = await fetchRaw(rpc, address);
  return d ? decodeCluster(d) : null;
}

/** The cluster's in-play account, or null if it never went live. */
export async function fetchLiveMarket(rpc: Rpc, cluster: Address): Promise<LiveMarket | null> {
  const d = await fetchRaw(rpc, await liveAddress(cluster));
  return d ? decodeLiveMarket(d) : null;
}

export async function fetchAllLiveMarkets(rpc: Rpc): Promise<{ address: Address; live: LiveMarket }[]> {
  const rows = await programAccounts(rpc, "LiveMarket");
  return rows.map((r) => ({ address: r.address, live: decodeLiveMarket(r.data) }));
}

export async function fetchLeg(rpc: Rpc, ledger: Address): Promise<Leg | null> {
  const d = await fetchRaw(rpc, await legAddress(ledger));
  return d ? decodeLeg(d) : null;
}

export async function fetchLegByAddress(rpc: Rpc, leg: Address): Promise<Leg | null> {
  const d = await fetchRaw(rpc, leg);
  return d ? decodeLeg(d) : null;
}

export async function fetchLedger(rpc: Rpc, ledger: Address): Promise<LedgerView | null> {
  const d = await fetchRaw(rpc, ledger);
  return d ? parseLedger(d) : null;
}

async function programAccounts(rpc: Rpc, name: string, extra: { offset: number; bytes: Uint8Array }[] = [], dataSize?: number) {
  const filters = [
    { memcmp: { offset: 0n, bytes: b58.decode(Uint8Array.from(ACCOUNT_DISCRIMINATORS[name])), encoding: "base58" } },
    ...extra.map((f) => ({ memcmp: { offset: BigInt(f.offset), bytes: b58.decode(f.bytes), encoding: "base58" } })),
    ...(dataSize ? [{ dataSize: BigInt(dataSize) }] : []),
  ];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await rpc.getProgramAccounts(PROGRAM_ID, { encoding: "base64", commitment: "confirmed", filters: filters as any }).send();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (res as any[]).map((a) => ({ address: a.pubkey as Address, data: b64(a.account.data[0]) }));
}

export async function fetchAllClusters(rpc: Rpc): Promise<{ address: Address; cluster: Cluster }[]> {
  const rows = await programAccounts(rpc, "Cluster", [], CLUSTER_LAYOUT.size);
  return rows.map((r) => ({ address: r.address, cluster: decodeCluster(r.data) }));
}

export async function fetchAllLegs(rpc: Rpc): Promise<{ address: Address; leg: Leg }[]> {
  const rows = await programAccounts(rpc, "Leg");
  return rows.map((r) => ({ address: r.address, leg: decodeLeg(r.data) }));
}

export async function fetchPositions(rpc: Rpc, owner: Address): Promise<{ address: Address; position: Position }[]> {
  const rows = await programAccounts(rpc, "Position", [{ offset: POSITION_OWNER_OFFSET, bytes: addrEnc.encode(owner) as Uint8Array }]);
  return rows.map((r) => ({ address: r.address, position: decodePosition(r.data) }));
}

export async function fetchLpPositions(rpc: Rpc, owner: Address): Promise<{ address: Address; lp: LpPosition }[]> {
  const rows = await programAccounts(rpc, "LpPosition", [{ offset: 40, bytes: addrEnc.encode(owner) as Uint8Array }]);
  return rows.map((r) => ({ address: r.address, lp: decodeLpPosition(r.data) }));
}

export { createSolanaRpc };
