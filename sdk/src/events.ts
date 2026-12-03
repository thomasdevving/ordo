import { eq, Reader } from "./bytes";
import idl from "./idl/combo_amm.json";
import { OutcomeSet } from "./outcome";
import type { Address } from "@solana/kit";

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
  | { name: "LiquidityWithdrawn"; cluster: Address; owner: Address; amount: bigint };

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
  }
  return null;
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
