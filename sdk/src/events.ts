import { eq, Reader } from "./bytes";
import idl from "./idl/combo_amm.json";
import { OutcomeSet } from "./outcome";
import { getBase58Encoder, type Address } from "@solana/kit";

const DISC: Record<string, number[]> = Object.fromEntries(idl.events.map((e) => [e.name, e.discriminator]));

export type ProgramEvent =
  | { name: "ClusterCreated"; cluster: Address; creator: Address; id: bigint; numLegs: number; closeTime: number }
  | { name: "LiquidityDeposited"; cluster: Address; owner: Address; amount: bigint; cash: bigint }
  | { name: "ClusterOpened"; cluster: Address; b0: bigint; cash: bigint; openTime: number }
  | { name: "BaseUpdated"; cluster: Address; offset: number; len: number }
  | {
      name: "Traded";
      cluster: Address;
      owner: Address;
      position: Address;
      outcomeSet: OutcomeSet;
      shares: bigint;
      cost: bigint;
      fee: bigint;
      feeVault: bigint;
      feeProtocol: bigint;
      feeIntegrator: bigint;
      integrator: Address | null;
      priceBefore: number;
      b: bigint;
      cash: bigint;
      maxLiability: bigint;
    }
  | { name: "ClusterClosed"; cluster: Address }
  | { name: "ClusterSettled"; cluster: Address; realizedState: number; reserved: bigint; lpPool: bigint }
  | { name: "ClusterVoided"; cluster: Address; reason: number; refundPool: bigint; lpPool: bigint }
  | { name: "Claimed"; cluster: Address; owner: Address; position: Address; amount: bigint }
  | { name: "LiquidityWithdrawn"; cluster: Address; owner: Address; amount: bigint }
  | { name: "LiveUpdated"; cluster: Address; liveUntil: bigint; freshAt: bigint; maxStale: number; liveFeeBps: number; suspended: boolean }
  | { name: "HedgePlaced"; cluster: Address; leg: number; side: number; usdcIn: bigint; tokens: bigint; worstBefore: bigint; worstAfter: bigint }
  | { name: "HedgeRedeemed"; cluster: Address; leg: number; side: number; tokens: bigint; paid: bigint };

export function decodeEvent(data: Uint8Array): ProgramEvent | null {
  const head = data.subarray(0, 8);
  const name = Object.keys(DISC).find((k) => eq(head, DISC[k]));
  if (!name) return null;
  const r = new Reader(data, 8);
  switch (name) {
    case "ClusterCreated":
      return { name, cluster: r.address(), creator: r.address(), id: r.u64(), numLegs: r.u8(), closeTime: Number(r.i64()) };
    case "LiquidityDeposited":
      return { name, cluster: r.address(), owner: r.address(), amount: r.u64(), cash: r.u64() };
    case "ClusterOpened":
      return { name, cluster: r.address(), b0: r.u64(), cash: r.u64(), openTime: Number(r.i64()) };
    case "BaseUpdated":
      return { name, cluster: r.address(), offset: r.u16(), len: r.u16() };
    case "Traded":
      return {
        name,
        cluster: r.address(),
        owner: r.address(),
        position: r.address(),
        outcomeSet: new OutcomeSet([r.u64(), r.u64(), r.u64(), r.u64()]),
        shares: r.i64(),
        cost: r.i64(),
        fee: r.u64(),
        feeVault: r.u64(),
        feeProtocol: r.u64(),
        feeIntegrator: r.u64(),
        integrator: r.option(() => r.address()),
        priceBefore: Number(r.u64()) / 2 ** 62,
        b: r.u64(),
        cash: r.u64(),
        maxLiability: r.i64(),
      };
    case "ClusterClosed":
      return { name, cluster: r.address() };
    case "ClusterSettled":
      return { name, cluster: r.address(), realizedState: r.u16(), reserved: r.u64(), lpPool: r.u64() };
    case "ClusterVoided":
      return { name, cluster: r.address(), reason: r.u8(), refundPool: r.u64(), lpPool: r.u64() };
    case "Claimed":
      return { name, cluster: r.address(), owner: r.address(), position: r.address(), amount: r.u64() };
    case "LiquidityWithdrawn":
      return { name, cluster: r.address(), owner: r.address(), amount: r.u64() };
    case "LiveUpdated":
      return { name, cluster: r.address(), liveUntil: r.i64(), freshAt: r.i64(), maxStale: r.u32(), liveFeeBps: r.u16(), suspended: r.bool() };
    case "HedgePlaced":
      return { name, cluster: r.address(), leg: r.u8(), side: r.u8(), usdcIn: r.u64(), tokens: r.u64(), worstBefore: r.i64(), worstAfter: r.i64() };
    case "HedgeRedeemed":
      return { name, cluster: r.address(), leg: r.u8(), side: r.u8(), tokens: r.u64(), paid: r.u64() };
  }
  return null;
}

/** Anchor's EVENT_IX_TAG (0x1d9acb512ea545e4) in little-endian: prefix of the self-CPI that carries an event. */
export const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

interface TxLike {
  meta?: {
    logMessages?: readonly string[] | null;
    innerInstructions?: readonly { instructions: readonly { programIdIndex: number; data: string }[] }[] | null;
    loadedAddresses?: { writable: readonly string[]; readonly: readonly string[] } | null;
  } | null;
  transaction: { message: { accountKeys: readonly string[] } };
}

const base58 = (v: string) => getBase58Encoder().encode(v) as Uint8Array;
const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/**
 * Event payloads of one transaction as "Program data: <base64>" lines, whether the
 * program logged them (emit!, older transactions) or carried them in a self-CPI
 * (emit_cpi!, which can't be truncated out of the logs). Feed them to eventsFromLogs.
 * Expects a getTransaction result with encoding "json".
 */
export function eventLinesFromTransaction(tx: TxLike, programId: string): string[] {
  const out = (tx.meta?.logMessages ?? []).filter((l) => l.startsWith("Program data: "));
  const keys = [...tx.transaction.message.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  for (const group of tx.meta?.innerInstructions ?? []) {
    for (const ixn of group.instructions) {
      if (keys[ixn.programIdIndex] !== programId) continue;
      const data = base58(ixn.data);
      if (data.length < 16 || !eq(data.subarray(0, 8), EVENT_IX_TAG)) continue;
      out.push(`Program data: ${toBase64(data.subarray(8))}`);
    }
  }
  return out;
}

/** Events from a transaction's log messages ("Program data: <base64>"). */
export function eventsFromLogs(logs: readonly string[]): ProgramEvent[] {
  const out: ProgramEvent[] = [];
  for (const line of logs) {
    const m = line.match(/^Program data: (.+)$/);
    if (!m) continue;
    const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    const ev = decodeEvent(bytes);
    if (ev) out.push(ev);
  }
  return out;
}
