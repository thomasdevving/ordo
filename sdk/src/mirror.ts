import { AccountRole, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { Writer } from "./bytes";
import { LEDGER_MIRROR_PROGRAM_ID, SYSTEM_PROGRAM_ID } from "./constants";
import idl from "./idl/ledger_mirror.json";
import { mirrorConfigAddress, mirrorLedgerAddress, programDataAddress } from "./pda";

// Instructions for the devnet ledger mirror. The relayer copies mainnet DFlow
// ledgers byte for byte so the beta settles off the same data.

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
