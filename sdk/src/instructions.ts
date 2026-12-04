import { AccountRole, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { tickerBytes, Writer } from "./bytes";
import { DEFAULT_PARAMS, EVENT_AUTHORITY, PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, type ClusterParams } from "./constants";
import idl from "./idl/combo_amm.json";
import { OutcomeSet } from "./outcome";
import { clusterAddress, configAddress, hedgeBookPda, legAddress, liveAddress, lpAddress, positionAddress, programDataAddress, vaultAddress } from "./pda";

const DISC: Record<string, number[]> = Object.fromEntries(idl.instructions.map((i) => [i.name, i.discriminator]));

type SignerLike = Address | TransactionSigner;
type Meta = { address: Address; role: AccountRole; signer?: TransactionSigner };

const addr = (s: SignerLike): Address => (typeof s === "string" ? s : s.address);
const signer = (s: SignerLike, writable = true): Meta => ({
  address: addr(s),
  role: writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER,
  ...(typeof s === "string" ? {} : { signer: s }),
});
const w = (a: Address): Meta => ({ address: a, role: AccountRole.WRITABLE });
const r = (a: Address): Meta => ({ address: a, role: AccountRole.READONLY });
/** Instructions that emit events end with Anchor's event authority and the program (emit_cpi). */
const ev: Meta[] = [r(EVENT_AUTHORITY), r(PROGRAM_ID)];

function ix(name: string, accounts: Meta[], body: (wr: Writer) => void = () => {}): Instruction {
  const wr = new Writer().bytes(DISC[name]);
  body(wr);
  return { programAddress: PROGRAM_ID, accounts, data: wr.done() } as Instruction;
}

function params(wr: Writer, p: ClusterParams) {
  wr.u16(p.baseFeeBps)
    .u16(p.sizeFeeBps)
    .u16(p.feeCapBps)
    .u16(p.surchargeMaxBps)
    .u16(p.surchargeStartBps)
    .u16(p.exposureLimitBps)
    .u16(p.maxTradeBBps)
    .u16(p.betaMinBps)
    .u16(p.depthMult)
    .u16(p.maxBaseMoveBps)
    .u32(p.pMinPpm)
    .u64(p.minTrade);
}

export async function initConfig(a: {
  authority: SignerLike;
  usdcMint: Address;
  treasury: Address;
  admin: Address;
  ledgerProgram: Address;
  vaultFeeBps?: number;
  integratorShareBps?: number;
}): Promise<Instruction> {
  return ix(
    "init_config",
    [
      signer(a.authority),
      w(await configAddress()),
      r(a.usdcMint),
      r(a.treasury),
      r(PROGRAM_ID),
      r(await programDataAddress()),
      r(SYSTEM_PROGRAM_ID),
    ],
    (wr) => wr.address(a.admin).address(a.ledgerProgram).u16(a.vaultFeeBps ?? 8000).u16(a.integratorShareBps ?? 5000),
  );
}

export async function registerLeg(a: {
  admin: SignerLike;
  ledger: Address;
  yesMint: Address;
  ticker: string;
  kickoff: number;
}): Promise<Instruction> {
  return ix(
    "register_leg",
    [signer(a.admin), r(await configAddress()), w(await legAddress(a.ledger)), r(a.ledger), r(SYSTEM_PROGRAM_ID)],
    (wr) => wr.address(a.yesMint).bytes(tickerBytes(a.ticker)).i64(a.kickoff),
  );
}

/** Hands the admin role (leg registration) to another key; signed by the current admin. */
export async function setAdmin(a: { admin: SignerLike; newAdmin: Address }): Promise<Instruction> {
  return ix("set_admin", [signer(a.admin, false), w(await configAddress()), ...ev], (wr) => wr.address(a.newAdmin));
}

export async function createCluster(a: {
  creator: SignerLike;
  id: bigint;
  legLedgers: Address[];
  valid: OutcomeSet;
  keeper: Address;
  mint: Address;
  /** First chunk of the prior (at most 64 entries; send the rest with updateBase). */
  prior: bigint[];
  params?: ClusterParams;
  tokenProgram?: Address;
}): Promise<Instruction> {
  const creator = addr(a.creator);
  const cluster = await clusterAddress(creator, a.id);
  const legs = await Promise.all(a.legLedgers.map(legAddress));
  return ix(
    "create_cluster",
    [
      signer(a.creator),
      r(await configAddress()),
      w(cluster),
      w(await vaultAddress(cluster)),
      r(a.mint),
      r(a.tokenProgram ?? TOKEN_PROGRAM_ID),
      r(SYSTEM_PROGRAM_ID),
      ...ev,
      ...legs.map(r),
    ],
    (wr) => {
      wr.u64(a.id);
      a.valid.words.forEach((x) => wr.u64(x));
      wr.address(a.keeper);
      params(wr, a.params ?? DEFAULT_PARAMS);
      wr.vecU64(a.prior);
    },
  );
}

/**
 * Live clusters take their live account after the named accounts. Pass the
 * address from `liveAddress(cluster)` whenever `cluster.live` is set.
 */
const liveMeta = (live: Address | undefined, writable = false): Meta[] => (live ? [writable ? w(live) : r(live)] : []);

export function updateBase(a: { authority: SignerLike; cluster: Address; offset: number; values: bigint[]; live?: Address }): Instruction {
  return ix("update_base", [signer(a.authority, false), w(a.cluster), ...ev, ...liveMeta(a.live, true)], (wr) => wr.u16(a.offset).vecU64(a.values));
}

/** Split a full base vector into update_base calls of at most `chunk` entries. */
export function updateBaseChunks(a: { authority: SignerLike; cluster: Address; values: bigint[]; from?: number; chunk?: number; live?: Address }): Instruction[] {
  const chunk = a.chunk ?? 64;
  const out: Instruction[] = [];
  for (let off = a.from ?? 0; off < a.values.length; off += chunk)
    out.push(updateBase({ authority: a.authority, cluster: a.cluster, offset: off, values: a.values.slice(off, off + chunk), live: a.live }));
  return out;
}

/**
 * Keeper only: turn in-play trading on (before close), refresh the price
 * stamp, pause or resume, or end the window by setting liveUntil to now.
 */
export async function setLive(a: {
  keeper: SignerLike;
  cluster: Address;
  liveUntil: number;
  suspended: boolean;
  liveFeeBps: number;
  maxStale: number;
}): Promise<Instruction> {
  return ix(
    "set_live",
    [signer(a.keeper), w(a.cluster), w(await liveAddress(a.cluster)), r(SYSTEM_PROGRAM_ID), ...ev],
    (wr) => wr.i64(BigInt(a.liveUntil)).bool(a.suspended).u16(a.liveFeeBps).u32(a.maxStale),
  );
}

export async function depositLiquidity(a: {
  owner: SignerLike;
  cluster: Address;
  ownerToken: Address;
  mint: Address;
  amount: bigint;
  tokenProgram?: Address;
}): Promise<Instruction> {
  const owner = addr(a.owner);
  return ix(
    "deposit_liquidity",
    [
      signer(a.owner),
      w(a.cluster),
      w(await lpAddress(a.cluster, owner)),
      w(await vaultAddress(a.cluster)),
      w(a.ownerToken),
      r(a.mint),
      r(a.tokenProgram ?? TOKEN_PROGRAM_ID),
      r(SYSTEM_PROGRAM_ID),
      ...ev,
    ],
    (wr) => wr.u64(a.amount),
  );
}

export function openCluster(a: { creator: SignerLike; cluster: Address }): Instruction {
  return ix("open_cluster", [signer(a.creator, false), w(a.cluster), ...ev]);
}

export async function trade(a: {
  trader: SignerLike;
  cluster: Address;
  set: OutcomeSet;
  side: "buy" | "sell";
  byAmount: boolean;
  quantity: bigint;
  /** Buys: max total paid incl. fees. Sells: min received. */
  limit: bigint;
  traderToken: Address;
  treasury: Address;
  mint: Address;
  integratorToken?: Address;
  tokenProgram?: Address;
  /** True when the cluster has gone live; appends its live account. */
  live?: boolean;
}): Promise<Instruction> {
  const trader = addr(a.trader);
  const live = a.live ? await liveAddress(a.cluster) : undefined;
  return ix(
    "trade",
    [
      signer(a.trader),
      r(await configAddress()),
      w(a.cluster),
      w(await positionAddress(a.cluster, trader, a.set)),
      w(await vaultAddress(a.cluster)),
      w(a.traderToken),
      w(a.treasury),
      // Anchor marks a missing optional account with the program id.
      a.integratorToken ? w(a.integratorToken) : r(PROGRAM_ID),
      r(a.mint),
      r(a.tokenProgram ?? TOKEN_PROGRAM_ID),
      r(SYSTEM_PROGRAM_ID),
      ...ev,
      ...liveMeta(live),
    ],
    (wr) => {
      a.set.words.forEach((x) => wr.u64(x));
      wr.bytes(a.set.hash()).u8(a.side === "buy" ? 0 : 1).bool(a.byAmount).u64(a.quantity).u64(a.limit);
    },
  );
}

/** `live`: the cluster's live address when it has gone live. */
export function closeCluster(cluster: Address, live?: Address): Instruction {
  return ix("close_cluster", [w(cluster), ...ev, ...liveMeta(live)]);
}

export async function resolveCluster(a: { cluster: Address; legLedgers: Address[]; live?: boolean }): Promise<Instruction> {
  const rest: Meta[] = [];
  for (const ledger of a.legLedgers) rest.push(r(await legAddress(ledger)), r(ledger));
  if (a.live) rest.push(r(await liveAddress(a.cluster)));
  return ix("resolve_cluster", [r(await configAddress()), w(a.cluster), r(await hedgeBookPda(a.cluster)), ...ev, ...rest]);
}

export function voidCluster(cluster: Address): Instruction {
  return ix("void_cluster", [w(cluster), ...ev]);
}

export async function claim(a: {
  owner: SignerLike;
  cluster: Address;
  set: OutcomeSet;
  ownerToken: Address;
  mint: Address;
  tokenProgram?: Address;
}): Promise<Instruction> {
  const owner = addr(a.owner);
  return ix("claim", [
    signer(a.owner),
    w(a.cluster),
    w(await positionAddress(a.cluster, owner, a.set)),
    w(await vaultAddress(a.cluster)),
    w(a.ownerToken),
    r(a.mint),
    r(a.tokenProgram ?? TOKEN_PROGRAM_ID),
    r(await hedgeBookPda(a.cluster)),
    ...ev,
  ]);
}

export async function withdrawLp(a: {
  owner: SignerLike;
  cluster: Address;
  ownerToken: Address;
  mint: Address;
  tokenProgram?: Address;
}): Promise<Instruction> {
  const owner = addr(a.owner);
  return ix("withdraw_lp", [
    signer(a.owner),
    w(a.cluster),
    w(await lpAddress(a.cluster, owner)),
    w(await vaultAddress(a.cluster)),
    w(a.ownerToken),
    r(a.mint),
    r(a.tokenProgram ?? TOKEN_PROGRAM_ID),
    r(await hedgeBookPda(a.cluster)),
    ...ev,
  ]);
}

/** Compute-budget instruction; a 256-state trade needs about 160k CU. */
export function setComputeUnitLimit(units: number): Instruction {
  return {
    programAddress: "ComputeBudget111111111111111111111111111111" as Address,
    accounts: [],
    data: new Writer().u8(2).u32(units).done(),
  } as Instruction;
}
