// Onchain side of the lister: devnet ledgers for Kalshi games, legs, pools.
import { createHash } from "node:crypto";
import { getAddressDecoder, getAddressEncoder, type Address, type KeyPairSigner } from "@solana/kit";
import {
  applyFloor,
  associatedTokenAddress,
  clusterAddress,
  fetchCluster,
  fetchConfig,
  fetchLeg,
  fetchLpPositions,
  fetchRaw,
  ix,
  LEDGER,
  mirror,
  mirrorLedgerAddress,
  parseLedger,
  toBaseVector,
} from "@predictorial/sdk";
import { log, send, type Connection } from "@predictorial/service-common";
import type { PoolPlan } from "./plan";

const addrDec = getAddressDecoder();
const addrEnc = getAddressEncoder();
const sha = (s: string) => createHash("sha256").update(s).digest();

/**
 * The made-up "source" a Kalshi game market is mirrored under. Games have no
 * DFlow ledger, so the relayer key writes a DFlow-shaped ledger at the mirror
 * PDA of this address and fills in Kalshi's result when the game is decided.
 */
export function syntheticSource(ticker: string): Address {
  return addrDec.decode(sha(`predictorial:kalshi:${ticker}`));
}

/** Pool id from its plan key, so re-running the lister never makes a second pool for the same game. */
export function poolId(key: string): bigint {
  return sha(`predictorial:pool:${key}`).readBigUInt64BE(0);
}

/** Bytes for an open ledger: the DFlow tag and the YES mint field (set to the source). */
export function openLedgerWrites(source: Address): { offset: number; bytes: Uint8Array }[] {
  const tag = new Uint8Array(8);
  new DataView(tag.buffer).setBigUint64(0, LEDGER.tag, true);
  return [
    { offset: 0, bytes: tag },
    { offset: LEDGER.yesMintOffset, bytes: Uint8Array.from(addrEnc.encode(source)) },
  ];
}

/** Bytes from the result field on: result, settled flag, YES payout (1/10,000 of $1). */
export function resultWrite(result: string): { offset: number; bytes: Uint8Array } {
  const code = result === "yes" ? "Y" : result === "no" ? "N" : "S";
  const bytes = new Uint8Array(LEDGER.len - LEDGER.resultOffset);
  bytes[0] = code.charCodeAt(0);
  bytes[LEDGER.settledFlagOffset - LEDGER.resultOffset] = 1;
  new DataView(bytes.buffer).setUint32(LEDGER.payoutOffset - LEDGER.resultOffset, code === "Y" ? 10_000 : 0, true);
  return { offset: LEDGER.resultOffset, bytes };
}

export interface Ctx {
  conn: Connection;
  /** The services key: mirror relayer, combo-amm admin, pool creator and keeper. */
  operator: KeyPairSigner;
}

/** Make sure a ledger exists for this leg; returns the ledger address the leg is registered on. */
export async function ensureLedger(ctx: Ctx, leg: PoolPlan["legs"][number]): Promise<{ ledger: Address; yesMint: Address }> {
  const { conn, operator } = ctx;
  if (leg.dflow) {
    // Futures: mirror the real DFlow ledger; the relayer keeps it in sync.
    const source = leg.dflow.ledger as Address;
    const ledger = await mirrorLedgerAddress(source);
    if (!(await fetchRaw(conn.rpc, ledger))) throw new Error(`no devnet mirror for DFlow ledger ${source}; add it to the relayer's sources first`);
    return { ledger, yesMint: leg.dflow.yesMint as Address };
  }
  const source = syntheticSource(leg.ticker);
  const ledger = await mirrorLedgerAddress(source);
  if (!(await fetchRaw(conn.rpc, ledger))) {
    const writes = await Promise.all(openLedgerWrites(source).map((w) => mirror.writeMirror(operator, source, w.offset, w.bytes)));
    await send(conn, operator, [await mirror.createMirror(operator, source), ...writes]);
    log("lister", "ledger created", { ticker: leg.ticker, ledger });
  }
  return { ledger, yesMint: source };
}

/** Create, seed and open the pool for a plan. Safe to call again: finished steps are skipped. */
export async function createPool(ctx: Ctx, plan: PoolPlan, deposit: bigint): Promise<Address> {
  const { conn, operator } = ctx;
  const id = poolId(plan.key);
  const cluster = await clusterAddress(operator.address, id);
  let state = await fetchCluster(conn.rpc, cluster);
  const config = await fetchConfig(conn.rpc);
  if (!config) throw new Error("program config not initialised");

  if (!state) {
    const ledgers = [];
    for (const leg of plan.legs) {
      const { ledger, yesMint } = await ensureLedger(ctx, leg);
      if (!(await fetchLeg(conn.rpc, ledger))) {
        await send(conn, operator, [await ix.registerLeg({ admin: operator, ledger, yesMint, ticker: leg.ticker, kickoff: plan.kickoff })]);
      }
      ledgers.push(ledger);
    }
    const base = toBaseVector(applyFloor(plan.probs, plan.valid, 0.001), plan.valid);
    // Each leg adds an account to the create transaction; leave room by sending less of the table up front.
    const first = plan.legs.length > 5 ? 16 : 64;
    const create = await ix.createCluster({
      creator: operator,
      id,
      legLedgers: ledgers,
      valid: plan.valid,
      keeper: operator.address,
      mint: config.usdcMint,
      prior: base.slice(0, first),
    });
    await send(conn, operator, [create], 400_000);
    for (const chunk of ix.updateBaseChunks({ authority: operator, cluster, values: base, from: first })) await send(conn, operator, [chunk], 400_000);
    log("lister", "pool created", { name: plan.name, cluster, legs: plan.legs.length, states: plan.valid.count() });
    state = await fetchCluster(conn.rpc, cluster);
  }
  if (state?.statusName === "funding") {
    const ownerToken = await associatedTokenAddress(operator.address, config.usdcMint);
    await send(conn, operator, [
      await ix.depositLiquidity({ owner: operator, cluster, ownerToken, mint: config.usdcMint, amount: deposit }),
      ix.openCluster({ creator: operator, cluster }),
    ]);
    log("lister", "pool opened", { name: plan.name, cluster, deposit: Number(deposit) / 1e6 });
  }
  return cluster;
}

/** Write a decided Kalshi result into a game ledger. Returns true if anything was written. */
export async function postResult(ctx: Ctx, ticker: string, ledger: Address, result: string): Promise<boolean> {
  const source = syntheticSource(ticker);
  if ((await mirrorLedgerAddress(source)) !== ledger) return false;
  const data = await fetchRaw(ctx.conn.rpc, ledger);
  const view = data && parseLedger(data);
  if (!view || view.settled) return false;
  const w = resultWrite(result);
  await send(ctx.conn, ctx.operator, [await mirror.writeMirror(ctx.operator, source, w.offset, w.bytes)]);
  log("lister", "result posted", { ticker, result, ledger });
  return true;
}

/** Take the operator's liquidity back out of pools that have settled or voided, so the stash keeps funding new games. */
export async function reclaimLiquidity(ctx: Ctx): Promise<number> {
  const { conn, operator } = ctx;
  let done = 0;
  for (const { lp } of await fetchLpPositions(conn.rpc, operator.address)) {
    const c = await fetchCluster(conn.rpc, lp.cluster);
    if (!c || (c.statusName !== "settled" && c.statusName !== "voided") || lp.shares === 0n) continue;
    const ownerToken = await associatedTokenAddress(operator.address, c.mint);
    await send(conn, operator, [await ix.withdrawLp({ owner: operator, cluster: lp.cluster, ownerToken, mint: c.mint })]);
    log("lister", "liquidity reclaimed", { cluster: lp.cluster, status: c.statusName });
    done++;
  }
  return done;
}
