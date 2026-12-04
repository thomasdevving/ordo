import { AccountRole, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { Reader, Writer, eq } from "./bytes";
import { LEDGER_MIRROR_PROGRAM_ID, SYSTEM_PROGRAM_ID } from "./constants";
import idl from "./idl/ledger_mirror.json";
import { mirrorConfigAddress, mirrorLedgerAddress, oracleAddress, programDataAddress, proposalAddress } from "./pda";

// Instructions for the devnet ledger mirror. The relayer copies mainnet DFlow
// ledgers byte for byte, except the settlement bytes: a result is proposed,
// can be challenged for CHALLENGE_SECONDS, then anyone finalizes it. The
// program can also settle a leg from a Pyth price update (register_oracle,
// settle_from_pyth); Ordo's devnet beta doesn't use that path.

/** Offsets in a DFlow ledger that only settlement may change. */
export const RESULT_OFFSET = 561;
export const SETTLED_FLAG_OFFSET = 563;
export const CHALLENGE_SECONDS = 1800;
/** A price update counts if it was published within this many seconds after settle_time. */
export const ORACLE_WINDOW_SECONDS = 900;
export const STRIKE = { greater: 0, between: 1, less: 2 } as const;
export type StrikeType = keyof typeof STRIKE;

const DISC: Record<string, number[]> = Object.fromEntries(idl.instructions.map((i) => [i.name, i.discriminator]));
const enc = (a: Address) => new Writer().address(a);

function ix(name: string, accounts: Instruction["accounts"], data: Writer = new Writer()): Instruction {
  const body = data.done();
  const out = new Uint8Array(8 + body.length);
  out.set(DISC[name]);
  out.set(body, 8);
  return { programAddress: LEDGER_MIRROR_PROGRAM_ID, accounts, data: out } as Instruction;
}

const signerMeta = (s: TransactionSigner, writable: boolean) => ({
  address: s.address,
  role: writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER,
  signer: s,
});

export async function initMirrorConfig(authority: TransactionSigner, relayer: Address): Promise<Instruction> {
  return ix(
    "init_mirror_config",
    [
      signerMeta(authority, true),
      { address: await mirrorConfigAddress(), role: AccountRole.WRITABLE },
      { address: LEDGER_MIRROR_PROGRAM_ID, role: AccountRole.READONLY },
      { address: await programDataAddress(LEDGER_MIRROR_PROGRAM_ID), role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    enc(relayer),
  );
}

export async function createMirror(relayer: TransactionSigner, source: Address): Promise<Instruction> {
  return ix(
    "create_mirror",
    [
      signerMeta(relayer, true),
      { address: await mirrorConfigAddress(), role: AccountRole.READONLY },
      { address: await mirrorLedgerAddress(source), role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    enc(source),
  );
}

export async function writeMirror(relayer: TransactionSigner, source: Address, offset: number, bytes: Uint8Array): Promise<Instruction> {
  return ix(
    "write_mirror",
    [
      signerMeta(relayer, false),
      { address: await mirrorConfigAddress(), role: AccountRole.READONLY },
      { address: await mirrorLedgerAddress(source), role: AccountRole.WRITABLE },
    ],
    enc(source).u16(offset).u32(bytes.length).bytes(bytes),
  );
}

/** Ask to settle a mirror with "Y", "N" or "S" (scalar/void). Opens the challenge window. */
export async function proposeResult(relayer: TransactionSigner, source: Address, result: "Y" | "N" | "S"): Promise<Instruction> {
  return ix(
    "propose_result",
    [
      signerMeta(relayer, true),
      { address: await mirrorConfigAddress(), role: AccountRole.READONLY },
      { address: await mirrorLedgerAddress(source), role: AccountRole.READONLY },
      { address: await proposalAddress(source), role: AccountRole.WRITABLE },
      { address: await oracleAddress(source), role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    enc(source).u8(result.charCodeAt(0)),
  );
}

/** Upgrade authority only: drop a wrong proposal inside the window. */
export async function challengeResult(authority: TransactionSigner, source: Address): Promise<Instruction> {
  return ix(
    "challenge_result",
    [
      signerMeta(authority, true),
      { address: await proposalAddress(source), role: AccountRole.WRITABLE },
      { address: LEDGER_MIRROR_PROGRAM_ID, role: AccountRole.READONLY },
      { address: await programDataAddress(LEDGER_MIRROR_PROGRAM_ID), role: AccountRole.READONLY },
    ],
    enc(source),
  );
}

/**
 * Upgrade authority only: close a leg's oracle spec so its result is proposed
 * from the mainnet ledger like any other leg. Rent goes to the authority.
 */
export async function removeOracle(authority: TransactionSigner, source: Address): Promise<Instruction> {
  return ix(
    "remove_oracle",
    [
      signerMeta(authority, true),
      { address: LEDGER_MIRROR_PROGRAM_ID, role: AccountRole.READONLY },
      { address: await programDataAddress(LEDGER_MIRROR_PROGRAM_ID), role: AccountRole.READONLY },
      { address: await mirrorLedgerAddress(source), role: AccountRole.READONLY },
      { address: await oracleAddress(source), role: AccountRole.WRITABLE },
    ],
    enc(source),
  );
}

/** Anyone, once the window has passed: writes the result; rent goes back to the proposer. */
export async function finalizeResult(source: Address, proposer: Address): Promise<Instruction> {
  return ix(
    "finalize_result",
    [
      { address: proposer, role: AccountRole.WRITABLE },
      { address: await proposalAddress(source), role: AccountRole.WRITABLE },
      { address: await mirrorLedgerAddress(source), role: AccountRole.WRITABLE },
      { address: await oracleAddress(source), role: AccountRole.READONLY },
    ],
    enc(source),
  );
}

export interface OracleArgs {
  /** Pyth price feed id, 32 bytes (not the account address). */
  feedId: Uint8Array;
  strikeType: StrikeType;
  /** Strike bounds scaled by 10^-expo, e.g. 99.99 with expo -2 is 9999n. */
  floor?: bigint;
  cap?: bigint;
  expo: number;
  /** Unix seconds when the market is decided. */
  settleTime: bigint;
}

/** Relayer only: settle this mirror from a Pyth feed instead of a proposal. */
export async function registerOracle(relayer: TransactionSigner, source: Address, a: OracleArgs): Promise<Instruction> {
  if (a.feedId.length !== 32) throw new Error("feed id must be 32 bytes");
  const w = enc(source).bytes(a.feedId).u8(STRIKE[a.strikeType]);
  for (const v of [a.floor, a.cap]) {
    if (v === undefined) w.u8(0);
    else w.u8(1).i64(v);
  }
  w.i32(a.expo).i64(a.settleTime);
  return ix(
    "register_oracle",
    [
      signerMeta(relayer, true),
      { address: await mirrorConfigAddress(), role: AccountRole.READONLY },
      { address: await mirrorLedgerAddress(source), role: AccountRole.READONLY },
      { address: await oracleAddress(source), role: AccountRole.WRITABLE },
      { address: await proposalAddress(source), role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    w,
  );
}

/** Anyone: settle a crypto leg from a verified Pyth PriceUpdateV2 account. */
export async function settleFromPyth(source: Address, priceUpdate: Address): Promise<Instruction> {
  return ix(
    "settle_from_pyth",
    [
      { address: await oracleAddress(source), role: AccountRole.READONLY },
      { address: await mirrorLedgerAddress(source), role: AccountRole.WRITABLE },
      { address: priceUpdate, role: AccountRole.READONLY },
    ],
    enc(source),
  );
}

const ACCOUNT_DISC: Record<string, number[]> = Object.fromEntries((idl.accounts ?? []).map((a) => [a.name, a.discriminator]));

export interface Proposal {
  source: Address;
  proposer: Address;
  result: "Y" | "N" | "S";
  proposedAt: bigint;
}

export function decodeProposal(data: Uint8Array): Proposal {
  // source 32, proposer 32, result 1, proposed_at 8, bump 1
  if (data.length < 8 + 74 || !eq(data.subarray(0, 8), ACCOUNT_DISC.Proposal)) throw new Error("not a Proposal account");
  const r = new Reader(data).at(8);
  return { source: r.address(), proposer: r.address(), result: String.fromCharCode(r.u8()) as Proposal["result"], proposedAt: r.i64() };
}

export interface OracleSpec {
  source: Address;
  feedId: Uint8Array;
  strikeType: StrikeType;
  floor: bigint;
  cap: bigint;
  expo: number;
  settleTime: bigint;
}

export function decodeOracleSpec(data: Uint8Array): OracleSpec {
  // source 32, feed 32, kind 1, floor 8, cap 8, expo 4, settle_time 8, bump 1
  if (data.length < 8 + 94 || !eq(data.subarray(0, 8), ACCOUNT_DISC.OracleSpec)) throw new Error("not an OracleSpec account");
  const r = new Reader(data).at(8);
  const source = r.address();
  const feedId = r.bytes(32);
  const kind = r.u8();
  const strikeType = (Object.keys(STRIKE) as StrikeType[]).find((k) => STRIKE[k] === kind);
  if (!strikeType) throw new Error(`unknown strike type ${kind}`);
  return { source, feedId, strikeType, floor: r.i64(), cap: r.i64(), expo: r.i32(), settleTime: r.i64() };
}

/** Byte ranges where two ledger snapshots differ, merged when gaps are small. */
export function diffRanges(a: Uint8Array | null, b: Uint8Array, maxGap = 16, maxChunk = 512): { offset: number; bytes: Uint8Array }[] {
  const out: { offset: number; bytes: Uint8Array }[] = [];
  let start = -1;
  let last = -1;
  for (let i = 0; i < b.length; i++) {
    const differs = !a || a[i] !== b[i];
    if (!differs) continue;
    if (start >= 0 && (i - last > maxGap || i - start >= maxChunk)) {
      out.push({ offset: start, bytes: b.slice(start, last + 1) });
      start = -1;
    }
    if (start < 0) start = i;
    last = i;
  }
  if (start >= 0) out.push({ offset: start, bytes: b.slice(start, last + 1) });
  return out;
}

const EVENT_DISC: Record<string, number[]> = Object.fromEntries((idl.events ?? []).map((e) => [e.name, e.discriminator]));

/** What the mirror program logs about a ledger's settlement. Writes and exchange events are left out. */
export type MirrorEvent =
  | { name: "MirrorCreated"; source: Address; mirror: Address }
  | { name: "ResultProposed"; source: Address; result: "Y" | "N" | "S"; finalizesAt: number }
  | { name: "ResultChallenged"; source: Address; result: "Y" | "N" | "S" }
  | { name: "ResultFinalized"; source: Address; result: "Y" | "N" | "S"; byOracle: boolean }
  | { name: "OracleRegistered"; source: Address; settleTime: number }
  | { name: "OracleRemoved"; source: Address };

export function decodeMirrorEvent(bytes: Uint8Array): MirrorEvent | null {
  if (bytes.length < 8) return null;
  const head = bytes.subarray(0, 8);
  const name = Object.keys(EVENT_DISC).find((n) => eq(head, Uint8Array.from(EVENT_DISC[n])));
  if (!name) return null;
  const r = new Reader(bytes).at(8);
  const result = () => String.fromCharCode(r.u8()) as "Y" | "N" | "S";
  try {
    switch (name) {
      case "MirrorCreated":
        return { name, source: r.address(), mirror: r.address() };
      case "ResultProposed":
        return { name, source: r.address(), result: result(), finalizesAt: Number(r.i64()) };
      case "ResultChallenged":
        return { name, source: r.address(), result: result() };
      case "ResultFinalized":
        return { name, source: r.address(), result: result(), byOracle: r.bool() };
      case "OracleRegistered": {
        const source = r.address();
        r.bytes(32);
        return { name, source, settleTime: Number(r.i64()) };
      }
      case "OracleRemoved":
        return { name, source: r.address() };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Mirror events from a transaction's log lines (the program uses emit!, so they sit in "Program data:" lines). */
export function mirrorEventsFromLogs(logs: readonly string[]): MirrorEvent[] {
  const out: MirrorEvent[] = [];
  for (const line of logs) {
    const m = /^Program data: (.+)$/.exec(line);
    if (!m) continue;
    const ev = decodeMirrorEvent(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
    if (ev) out.push(ev);
  }
  return out;
}
