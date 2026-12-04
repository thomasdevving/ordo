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
import { configAddress, legAddress, liveAddress, mirrorConfigAddress } from "./pda";
import { decodeExchangeMarket, decodeHedgeBook, exchangeAddress, type ExchangeMarket, type HedgeBook } from "./hedge";
import { Reader } from "./bytes";

export type Rpc = ReturnType<typeof createSolanaRpc>;

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b58 = getBase58Decoder();
const addrEnc = getAddressEncoder();

// Reads use "confirmed" so state shows up right after a confirmed transaction;
// the RPC default ("finalized") lags by about 13 seconds.
// With `owner`, an account owned by any other program reads as missing, so a
// look-alike account from another program can't pass for one of ours.
export async function fetchRaw(rpc: Rpc, address: Address, owner?: Address): Promise<Uint8Array | null> {
  const { value } = await rpc.getAccountInfo(address, { encoding: "base64", commitment: "confirmed" }).send();
  if (!value || (owner && value.owner !== owner)) return null;
  return b64(value.data[0]);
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
  const d = await fetchRaw(rpc, address, PROGRAM_ID);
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
  const d = await fetchRaw(rpc, leg, PROGRAM_ID);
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

/** Every cluster's hedge book (one per cluster that has hedged). */
export async function fetchAllHedgeBooks(rpc: Rpc): Promise<{ address: Address; book: HedgeBook }[]> {
  const rows = await programAccounts(rpc, "HedgeBook");
  return rows.map((r) => ({ address: r.address, book: decodeHedgeBook(r.data) }));
}

/** A leg's outcome exchange, or null if none is open on that ledger. */
export async function fetchExchange(rpc: Rpc, ledger: Address): Promise<{ address: Address; market: ExchangeMarket; reserve: bigint } | null> {
  const address = await exchangeAddress(ledger);
  const d = await fetchRaw(rpc, address);
  if (!d) return null;
  const market = decodeExchangeMarket(d);
  const r = await fetchRaw(rpc, market.reserve);
  // SPL token account: amount is the u64 at offset 64.
  const reserve = r ? new DataView(r.buffer, r.byteOffset).getBigUint64(64, true) : 0n;
  return { address, market, reserve };
}

/** The ledger-mirror program's relayer, who quotes the outcome exchanges. */
export async function fetchMirrorRelayer(rpc: Rpc): Promise<Address | null> {
  const d = await fetchRaw(rpc, await mirrorConfigAddress());
  return d ? new Reader(d, 8).address() : null;
}

export async function fetchLpPositions(rpc: Rpc, owner: Address): Promise<{ address: Address; lp: LpPosition }[]> {
  const rows = await programAccounts(rpc, "LpPosition", [{ offset: 40, bytes: addrEnc.encode(owner) as Uint8Array }]);
  return rows.map((r) => ({ address: r.address, lp: decodeLpPosition(r.data) }));
}

export { createSolanaRpc };
