// Posts a historic Pyth price to devnet so a crypto leg can settle.
//
// settle_from_pyth only takes the first Pyth update at or after the leg's
// settle time, fully verified by Wormhole. Hermes serves that update (and
// keeps history, so this can run any time after settle time). Posting it is
// three transactions:
//   1. create an encoded-VAA account and write the first part of the VAA;
//   2. write the rest and have Wormhole verify every guardian signature;
//   3. post the price update, settle the leg from it, then close both
//      accounts so their rent comes back.
// If step 3 fails (the program refuses the price), nothing settles and the
// VAA account is closed separately.
//
// Pyth's own SDK does the same with @solana/web3.js 1.x; these are the same
// instructions built with @solana/kit. Account orders and argument layouts
// come from the receiver and Wormhole IDLs in @pythnetwork/pyth-solana-receiver.

import { createHash } from "node:crypto";
import {
  AccountRole,
  address,
  generateKeyPairSigner,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { mirror } from "@predictorial/sdk";
import { send, type Connection } from "@predictorial/service-common";

export const RECEIVER_PROGRAM = address("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
export const WORMHOLE_PROGRAM = address("HDwcJBJXjL9FpJ7UBsYBtaDjsBUhuLCUYoz3zr8SWWaQ");
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");

/** Must match ORACLE_WINDOW_SECONDS in ledger-mirror. */
export const WINDOW_SECONDS = 900;
/** Header bytes Wormhole keeps in front of the VAA in an encoded-VAA account. */
const ENCODED_VAA_HEADER = 46;
/** Where the VAA is split across the first two transactions (as Pyth's SDK does). */
const VAA_SPLIT = 721;

// ---------------------------------------------------------------- parsing

export interface MerkleUpdate {
  message: Uint8Array;
  proof: Uint8Array[];
}

export interface Accumulator {
  vaa: Uint8Array;
  updates: MerkleUpdate[];
}

/** Pyth's accumulator update format ("PNAU", v1.0): one VAA and the Merkle-proven messages under it. */
export function parseAccumulator(data: Uint8Array): Accumulator {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 8 || Buffer.from(data.subarray(0, 4)).toString("hex") !== "504e4155" || data[4] !== 1 || data[5] !== 0) {
    throw new Error("not a Pyth accumulator update");
  }
  let o = 6;
  o += 1 + data[o]; // trailing header
  if (data[o] !== 0) throw new Error("not a Wormhole Merkle update");
  o += 1;
  const vaaLen = v.getUint16(o);
  o += 2;
  const vaa = data.slice(o, o + vaaLen);
  o += vaaLen;
  const count = data[o++];
  const updates: MerkleUpdate[] = [];
  for (let i = 0; i < count; i++) {
    const len = v.getUint16(o);
    o += 2;
    const message = data.slice(o, o + len);
    o += len;
    const n = data[o++];
    const proof = Array.from({ length: n }, (_, k) => data.slice(o + 20 * k, o + 20 * (k + 1)));
    o += 20 * n;
    updates.push({ message, proof });
  }
  if (o !== data.length || vaa.length !== vaaLen) throw new Error("truncated Pyth accumulator update");
  return { vaa, updates };
}

export interface PriceMessage {
  feedId: string;
  price: bigint;
  conf: bigint;
  expo: number;
  publishTime: number;
  prevPublishTime: number;
}

/** A Pyth price feed message (big-endian, variant 0). */
export function parsePriceMessage(m: Uint8Array): PriceMessage {
  if (m.length < 85 || m[0] !== 0) throw new Error("not a Pyth price message");
  const v = new DataView(m.buffer, m.byteOffset, m.byteLength);
  return {
    feedId: Buffer.from(m.subarray(1, 33)).toString("hex"),
    price: v.getBigInt64(33),
    conf: v.getBigUint64(41),
    expo: v.getInt32(49),
    publishTime: Number(v.getBigInt64(53)),
    prevPublishTime: Number(v.getBigInt64(61)),
  };
}

/** Whether settle_from_pyth will take this price for a leg settling at `settleTime`. */
export function firstAfter(p: Pick<PriceMessage, "publishTime" | "prevPublishTime">, settleTime: number): boolean {
  return p.prevPublishTime < settleTime && p.publishTime >= settleTime && p.publishTime <= settleTime + WINDOW_SECONDS;
}

/** The update for `feedId` (hex, no 0x) among those in `acc`. */
export function updateFor(acc: Accumulator, feedId: string): { update: MerkleUpdate; price: PriceMessage } | null {
  for (const update of acc.updates) {
    const price = parsePriceMessage(update.message);
    if (price.feedId === feedId.toLowerCase().replace(/^0x/, "")) return { update, price };
  }
  return null;
}

// ---------------------------------------------------------------- Hermes

/** The first update at or after `time` for one feed, as raw accumulator bytes. */
export async function fetchUpdateAt(hermes: string, apiKey: string, feedId: string, time: number): Promise<Uint8Array> {
  const url = `${hermes.replace(/\/$/, "")}/v2/updates/price/${time}?ids%5B%5D=${feedId.replace(/^0x/, "")}&encoding=base64`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Hermes answered ${res.status}${res.status === 401 ? " (check PYTH_API_KEY)" : ""}`);
  const body = (await res.json()) as { binary?: { data?: string[] } };
  const data = body.binary?.data?.[0];
  if (!data) throw new Error("Hermes returned no update");
  return Uint8Array.from(Buffer.from(data, "base64"));
}

// ---------------------------------------------------------------- instructions

const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
const bytes = (b: Uint8Array) => Buffer.concat([u32(b.length), b]);

type Meta = Instruction["accounts"] extends readonly (infer M)[] | undefined ? M : never;
const ro = (a: Address): Meta => ({ address: a, role: AccountRole.READONLY });
const rw = (a: Address): Meta => ({ address: a, role: AccountRole.WRITABLE });
const signer = (s: KeyPairSigner, writable: boolean): Meta =>
  ({ address: s.address, role: writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER, signer: s }) as Meta;
const build = (program: Address, accounts: Meta[], data: Uint8Array): Instruction => ({ programAddress: program, accounts, data }) as Instruction;

export function createAccount(payer: KeyPairSigner, account: KeyPairSigner, lamports: bigint, space: number, owner: Address): Instruction {
  const data = Buffer.concat([u32(0), u64(lamports), u64(BigInt(space)), Buffer.from(getAddressEncoder().encode(owner))]);
  return build(SYSTEM_PROGRAM, [signer(payer, true), signer(account, true)], data);
}

export const initEncodedVaa = (authority: KeyPairSigner, vaa: Address) =>
  build(WORMHOLE_PROGRAM, [signer(authority, false), rw(vaa)], disc("init_encoded_vaa"));

export const writeEncodedVaa = (authority: KeyPairSigner, vaa: Address, index: number, data: Uint8Array) =>
  build(WORMHOLE_PROGRAM, [signer(authority, false), rw(vaa)], Buffer.concat([disc("write_encoded_vaa"), u32(index), bytes(data)]));

export const verifyEncodedVaa = (authority: KeyPairSigner, vaa: Address, guardianSet: Address) =>
  build(WORMHOLE_PROGRAM, [signer(authority, false), rw(vaa), ro(guardianSet)], disc("verify_encoded_vaa_v1"));

export const closeEncodedVaa = (authority: KeyPairSigner, vaa: Address) =>
  build(WORMHOLE_PROGRAM, [signer(authority, true), rw(vaa)], disc("close_encoded_vaa"));

export async function postUpdate(payer: KeyPairSigner, vaa: Address, priceUpdate: KeyPairSigner, update: MerkleUpdate, treasuryId: number): Promise<Instruction> {
  const [config] = await getProgramDerivedAddress({ programAddress: RECEIVER_PROGRAM, seeds: ["config"] });
  const [treasury] = await getProgramDerivedAddress({ programAddress: RECEIVER_PROGRAM, seeds: ["treasury", Uint8Array.of(treasuryId)] });
  const data = Buffer.concat([disc("post_update"), bytes(update.message), u32(update.proof.length), ...update.proof, Uint8Array.of(treasuryId)]);
  return build(RECEIVER_PROGRAM, [signer(payer, true), ro(vaa), ro(config), rw(treasury), signer(priceUpdate, true), ro(SYSTEM_PROGRAM), signer(payer, false)], data);
}

export const reclaimRent = (payer: KeyPairSigner, priceUpdate: Address) =>
  build(RECEIVER_PROGRAM, [signer(payer, true), rw(priceUpdate)], disc("reclaim_rent"));

export async function guardianSetAddress(vaa: Uint8Array): Promise<Address> {
  const index = Buffer.alloc(4);
  Buffer.from(vaa).copy(index, 0, 1, 5); // VAA header: version u8, then guardian set index u32 BE
  const [pda] = await getProgramDerivedAddress({ programAddress: WORMHOLE_PROGRAM, seeds: ["GuardianSet", index] });
  return pda;
}

// ---------------------------------------------------------------- flow

export interface PostPlan {
  /** Transactions to send in order; each is a list of instructions and a compute budget. */
  steps: { what: string; instructions: Instruction[]; computeUnits: number }[];
  /** Closes the encoded VAA account; sent on its own if a later step fails. */
  closeVaa: Instruction;
  /** With `keep`: closes the price update account once it has been read. */
  reclaim: Instruction | null;
  priceUpdate: Address;
}

/**
 * Transactions that post `update` (proven under `vaa`) and hand the posted
 * account to `consume`, then close everything. `rent` is the rent-exempt
 * minimum for the encoded-VAA account.
 */
export async function planPost(
  payer: KeyPairSigner,
  vaa: Uint8Array,
  update: MerkleUpdate,
  rent: bigint,
  consume: (priceUpdate: Address) => Promise<Instruction[]>,
  /** Leave the price update account open (for inspection); `reclaim` closes it. */
  keep = false,
): Promise<PostPlan> {
  const encoded = await generateKeyPairSigner();
  const priceUpdate = await generateKeyPairSigner();
  const guardians = await guardianSetAddress(vaa);
  const treasuryId = Math.floor(Math.random() * 256);
  const first = vaa.subarray(0, VAA_SPLIT);
  const rest = vaa.subarray(VAA_SPLIT);
  return {
    priceUpdate: priceUpdate.address,
    steps: [
      {
        what: "write the VAA",
        instructions: [
          createAccount(payer, encoded, rent, vaa.length + ENCODED_VAA_HEADER, WORMHOLE_PROGRAM),
          initEncodedVaa(payer, encoded.address),
          writeEncodedVaa(payer, encoded.address, 0, first),
        ],
        computeUnits: 60_000,
      },
      {
        what: "verify the VAA",
        instructions: [...(rest.length ? [writeEncodedVaa(payer, encoded.address, VAA_SPLIT, rest)] : []), verifyEncodedVaa(payer, encoded.address, guardians)],
        computeUnits: 400_000,
      },
      {
        what: "post the price and settle",
        instructions: [
          await postUpdate(payer, encoded.address, priceUpdate, update, treasuryId),
          ...(await consume(priceUpdate.address)),
          ...(keep ? [] : [reclaimRent(payer, priceUpdate.address)]),
          closeEncodedVaa(payer, encoded.address),
        ],
        computeUnits: 300_000,
      },
    ],
    closeVaa: closeEncodedVaa(payer, encoded.address),
    reclaim: keep ? reclaimRent(payer, priceUpdate.address) : null,
  };
}

/** An RPC error with the program's own error line, when the logs have one. */
function describe(e: unknown): string {
  const err = e as { message?: string; context?: { logs?: string[] }; cause?: { context?: { logs?: string[] } } };
  const logs = err.context?.logs ?? err.cause?.context?.logs ?? [];
  const why = logs.filter((l) => /Error Code|Error Message|failed:/.test(l)).slice(-2);
  return [err.message ?? String(e), ...why].join(" | ");
}

/** Send a plan's transactions in order; if one fails after the VAA account exists, close it and rethrow. */
export async function runPlan(conn: Connection, payer: KeyPairSigner, plan: PostPlan): Promise<string[]> {
  const sigs: string[] = [];
  for (const [i, step] of plan.steps.entries()) {
    try {
      sigs.push(await send(conn, payer, step.instructions, step.computeUnits));
    } catch (e) {
      if (i > 0) await send(conn, payer, [plan.closeVaa]).catch(() => undefined);
      throw new Error(`${step.what}: ${describe(e)}`);
    }
  }
  return sigs;
}

export async function encodedVaaRent(rpc: Rpc<SolanaRpcApi>, vaaLength: number): Promise<bigint> {
  return BigInt(await rpc.getMinimumBalanceForRentExemption(BigInt(vaaLength + ENCODED_VAA_HEADER)).send());
}

/**
 * Settle a crypto leg: fetch the first update at or after its settle time from
 * Hermes, check it is one settle_from_pyth will take, then post it and settle
 * in the same transaction.
 */
export async function settleFromHermes(
  conn: Connection,
  payer: KeyPairSigner,
  a: { source: Address; feedId: string; settleTime: number; hermes: string; apiKey: string },
): Promise<{ sigs: string[]; price: PriceMessage }> {
  const acc = parseAccumulator(await fetchUpdateAt(a.hermes, a.apiKey, a.feedId, a.settleTime));
  const found = updateFor(acc, a.feedId);
  if (!found) throw new Error("Hermes returned no update for this feed");
  if (!firstAfter(found.price, a.settleTime)) {
    throw new Error(`Hermes returned an update published at ${found.price.publishTime} (previous ${found.price.prevPublishTime}), not the first after ${a.settleTime}`);
  }
  const rent = await encodedVaaRent(conn.rpc, acc.vaa.length);
  const plan = await planPost(payer, acc.vaa, found.update, rent, async (priceUpdate) => [await mirror.settleFromPyth(a.source, priceUpdate)]);
  return { sigs: await runPlan(conn, payer, plan), price: found.price };
}
