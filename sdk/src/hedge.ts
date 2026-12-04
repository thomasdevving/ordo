import { AccountRole, getAddressEncoder, getProgramDerivedAddress, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { eq, Reader, Writer } from "./bytes";
import { EVENT_AUTHORITY, LEDGER_MIRROR_PROGRAM_ID, MAX_LEGS, PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./constants";
import type { Cluster } from "./accounts";
import ammIdl from "./idl/combo_amm.json";
import mirrorIdl from "./idl/ledger_mirror.json";
import { configAddress, legAddress, mirrorConfigAddress, vaultAddress } from "./pda";

// Hedging. The vault buys single-leg YES/NO tokens to cover the outcomes it is
// most exposed to. On devnet the tokens come from the ledger-mirror program's
// outcome exchange, a stand-in for DFlow: the relayer quotes Kalshi's price,
// buyers pay it plus a spread, and tokens pay $1 once the leg's ledger settles.

export const SIDE = { no: 0, yes: 1 } as const;
export type Side = keyof typeof SIDE;
/** Prices are millionths of $1; one token pays at most this. */
export const TOKEN_ONE = 1_000_000n;
export const MIN_ASK = 10_000n;
export const MAX_ASK = 990_000n;

const enc = getAddressEncoder();
const text = (s: string) => new TextEncoder().encode(s);
const seed = (a: Address) => enc.encode(a) as Uint8Array;
async function pda(seeds: Uint8Array[], program: Address): Promise<Address> {
  const [a] = await getProgramDerivedAddress({ programAddress: program, seeds });
  return a;
}

export const exchangeAddress = (ledger: Address) => pda([text("exchange"), seed(ledger)], LEDGER_MIRROR_PROGRAM_ID);
export const exchangeMintAddress = (market: Address, side: Side) => pda([text(side === "yes" ? "x-yes" : "x-no"), seed(market)], LEDGER_MIRROR_PROGRAM_ID);
export const exchangeReserveAddress = (market: Address) => pda([text("x-reserve"), seed(market)], LEDGER_MIRROR_PROGRAM_ID);
export const hedgeBookAddress = (cluster: Address) => pda([text("hedge"), seed(cluster)], PROGRAM_ID);
export const hedgeTokenAddress = (cluster: Address, outcomeMint: Address) => pda([text("hedge-tok"), seed(cluster), seed(outcomeMint)], PROGRAM_ID);

// ---------------------------------------------------------------- accounts

const ACCOUNT_DISC: Record<string, number[]> = Object.fromEntries([...ammIdl.accounts, ...mirrorIdl.accounts].map((a) => [a.name, a.discriminator]));
export const EXCHANGE_DISCRIMINATOR = Uint8Array.from(ACCOUNT_DISC.ExchangeMarket);

export interface ExchangeMarket {
  ledger: Address;
  usdcMint: Address;
  yesMint: Address;
  noMint: Address;
  reserve: Address;
  /** YES mid, millionths. */
  yesPrice: number;
  spread: number;
  quotedAt: number;
  maxStale: number;
  soldYes: bigint;
  soldNo: bigint;
}

export function decodeExchangeMarket(data: Uint8Array): ExchangeMarket {
  if (!eq(data.subarray(0, 8), ACCOUNT_DISC.ExchangeMarket)) throw new Error("not an ExchangeMarket account");
  const r = new Reader(data, 8);
  return {
    ledger: r.address(),
    usdcMint: r.address(),
    yesMint: r.address(),
    noMint: r.address(),
    reserve: r.address(),
    yesPrice: r.u32(),
    spread: r.u32(),
    quotedAt: Number(r.i64()),
    maxStale: r.u32(),
    soldYes: r.u64(),
    soldNo: r.u64(),
  };
}

/** Price of one token of `side`, spread included, as the program computes it. */
export function exchangeAsk(m: Pick<ExchangeMarket, "yesPrice" | "spread">, side: Side): bigint {
  const mid = side === "yes" ? BigInt(m.yesPrice) : TOKEN_ONE - BigInt(m.yesPrice);
  const p = mid + BigInt(m.spread);
  return p < MIN_ASK ? MIN_ASK : p > MAX_ASK ? MAX_ASK : p;
}

export const tokensFor = (usdcIn: bigint, ask: bigint) => (usdcIn * TOKEN_ONE) / ask;

/** USDC the reserve must hold: the larger side's full payout. */
export const exchangeObligation = (m: Pick<ExchangeMarket, "soldYes" | "soldNo">) => (m.soldYes > m.soldNo ? m.soldYes : m.soldNo);

export interface HedgeBook {
  cluster: Address;
  yes: bigint[];
  no: bigint[];
  spent: bigint;
  redeemed: bigint;
}

export function decodeHedgeBook(data: Uint8Array): HedgeBook {
  if (!eq(data.subarray(0, 8), ACCOUNT_DISC.HedgeBook)) throw new Error("not a HedgeBook account");
  const r = new Reader(data, 8);
  return {
    cluster: r.address(),
    yes: Array.from({ length: MAX_LEGS }, () => r.u64()),
    no: Array.from({ length: MAX_LEGS }, () => r.u64()),
    spent: r.u64(),
    redeemed: r.u64(),
  };
}

// ---------------------------------------------------------------- sizing

const covers = (w: number, leg: number, side: Side) => ((w >> leg) & 1) === SIDE[side];

/** Largest liability over valid states minus cash, as the program computes it. Negative is money over in every outcome. */
export function worstCase(c: Pick<Cluster, "liability" | "valid" | "numStates" | "cash">): bigint {
  let m: bigint | null = null;
  for (let w = 0; w < c.numStates; w++) if (c.valid.contains(w) && (m === null || c.liability[w] > m)) m = c.liability[w];
  return (m ?? 0n) - c.cash;
}

export interface HedgePlan {
  leg: number;
  side: Side;
  usdcIn: bigint;
  tokens: bigint;
  ask: bigint;
  worstBefore: bigint;
  worstAfter: bigint;
}

/**
 * The single hedge that lowers the vault's worst case the most, or null.
 *
 * Covering leg i / side s with T tokens lowers liability by T on the states it
 * covers and cash by T·ask. It only helps up to the gap between the most
 * exposed covered state and the most exposed uncovered one; past that the
 * uncovered state becomes the worst and each extra token just costs its ask.
 * So T = min(gap, budget / ask), and the gain is T·(1 − ask).
 *
 * `asks(leg, side)` gives the exchange's ask in millionths (null: no market).
 * Nothing is hedged until the largest liability reaches `triggerBps` of cash.
 */
export function planHedge(
  c: Pick<Cluster, "liability" | "valid" | "numStates" | "numLegs" | "cash">,
  asks: (leg: number, side: Side) => bigint | null,
  opts: { triggerBps: number; maxSpend: bigint; minSpend?: bigint },
): HedgePlan | null {
  const worstBefore = worstCase(c);
  const maxL = worstBefore + c.cash;
  if (maxL <= 0n || maxL * 10_000n < c.cash * BigInt(opts.triggerBps)) return null;
  let best: HedgePlan | null = null;
  for (let leg = 0; leg < c.numLegs; leg++) {
    for (const side of ["yes", "no"] as Side[]) {
      const ask = asks(leg, side);
      if (ask === null || ask >= TOKEN_ONE) continue;
      let covered: bigint | null = null;
      let uncovered: bigint | null = null;
      for (let w = 0; w < c.numStates; w++) {
        if (!c.valid.contains(w)) continue;
        const l = c.liability[w];
        if (covers(w, leg, side)) covered = covered === null || l > covered ? l : covered;
        else uncovered = uncovered === null || l > uncovered ? l : uncovered;
      }
      // Hedging is only worth it where the worst state is covered and stands above the rest.
      if (covered === null || covered < maxL) continue;
      const floor = uncovered === null ? 0n : uncovered > 0n ? uncovered : 0n;
      const gap = covered - floor;
      const spendCap = opts.maxSpend < c.cash ? opts.maxSpend : c.cash;
      let tokens = gap < tokensFor(spendCap, ask) ? gap : tokensFor(spendCap, ask);
      // Buy whole cents of USDC; the program floors tokens the same way.
      const usdcIn = (tokens * ask) / TOKEN_ONE;
      if (usdcIn <= 0n || usdcIn < (opts.minSpend ?? 1n)) continue;
      tokens = tokensFor(usdcIn, ask);
      const after = { ...c, cash: c.cash - usdcIn, liability: c.liability.map((l, w) => (covers(w, leg, side) ? l - tokens : l)) };
      const worstAfter = worstCase(after);
      if (worstAfter >= worstBefore) continue;
      if (!best || worstAfter < best.worstAfter) best = { leg, side, usdcIn, tokens, ask, worstBefore, worstAfter };
    }
  }
  return best;
}

// ---------------------------------------------------------------- instructions

const AMM_DISC: Record<string, number[]> = Object.fromEntries(ammIdl.instructions.map((i) => [i.name, i.discriminator]));
const MIRROR_DISC: Record<string, number[]> = Object.fromEntries(mirrorIdl.instructions.map((i) => [i.name, i.discriminator]));

type Meta = { address: Address; role: AccountRole; signer?: TransactionSigner };
const w = (a: Address): Meta => ({ address: a, role: AccountRole.WRITABLE });
const r = (a: Address): Meta => ({ address: a, role: AccountRole.READONLY });
const s = (t: TransactionSigner, writable = false): Meta => ({ address: t.address, role: writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER, signer: t });

function build(program: Address, disc: number[], accounts: Meta[], body: (wr: Writer) => void = () => {}): Instruction {
  const wr = new Writer().bytes(disc);
  body(wr);
  return { programAddress: program, accounts, data: wr.done() } as Instruction;
}
const mirrorIx = (name: string, accounts: Meta[], body?: (wr: Writer) => void) => build(LEDGER_MIRROR_PROGRAM_ID, MIRROR_DISC[name], accounts, body);
const ammIx = (name: string, accounts: Meta[], body?: (wr: Writer) => void) => build(PROGRAM_ID, AMM_DISC[name], accounts, body);

/** Relayer: open an outcome exchange on a mirror ledger. */
export async function openExchange(a: { relayer: TransactionSigner; ledger: Address; usdcMint: Address; spread: number; maxStale: number; tokenProgram?: Address }): Promise<Instruction> {
  const market = await exchangeAddress(a.ledger);
  return mirrorIx(
    "open_exchange",
    [
      s(a.relayer, true),
      r(await mirrorConfigAddress()),
      r(a.ledger),
      w(market),
      r(a.usdcMint),
      w(await exchangeMintAddress(market, "yes")),
      w(await exchangeMintAddress(market, "no")),
      w(await exchangeReserveAddress(market)),
      r(a.tokenProgram ?? TOKEN_PROGRAM_ID),
      r(SYSTEM_PROGRAM_ID),
    ],
    (wr) => wr.u32(a.spread).u32(a.maxStale),
  );
}

/** Relayer: set the YES mid (millionths) and spread. */
export async function quoteExchange(a: { relayer: TransactionSigner; ledger: Address; yesPrice: number; spread: number }): Promise<Instruction> {
  return mirrorIx("quote_exchange", [s(a.relayer), r(await mirrorConfigAddress()), w(await exchangeAddress(a.ledger))], (wr) => wr.u32(a.yesPrice).u32(a.spread));
}

export async function fundExchange(a: { funder: TransactionSigner; ledger: Address; from: Address; usdcMint: Address; amount: bigint; tokenProgram?: Address }): Promise<Instruction> {
  const market = await exchangeAddress(a.ledger);
  return mirrorIx(
    "fund_exchange",
    [s(a.funder), r(market), w(await exchangeReserveAddress(market)), w(a.from), r(a.usdcMint), r(a.tokenProgram ?? TOKEN_PROGRAM_ID)],
    (wr) => wr.u64(a.amount),
  );
}

export async function withdrawExchange(a: { relayer: TransactionSigner; ledger: Address; to: Address; usdcMint: Address; amount: bigint; tokenProgram?: Address }): Promise<Instruction> {
  const market = await exchangeAddress(a.ledger);
  return mirrorIx(
    "withdraw_exchange",
    [s(a.relayer), r(await mirrorConfigAddress()), r(market), w(await exchangeReserveAddress(market)), w(a.to), r(a.usdcMint), r(a.tokenProgram ?? TOKEN_PROGRAM_ID)],
    (wr) => wr.u64(a.amount),
  );
}

async function hedgeAccounts(cluster: Address, ledger: Address, side: Side, mint: Address, tokenProgram: Address) {
  const market = await exchangeAddress(ledger);
  const outcomeMint = await exchangeMintAddress(market, side);
  return {
    head: [r(await configAddress()), w(cluster), w(await hedgeBookAddress(cluster)), w(await vaultAddress(cluster)), r(await legAddress(ledger)), r(ledger), r(LEDGER_MIRROR_PROGRAM_ID), w(market), w(await exchangeReserveAddress(market)), w(outcomeMint), w(await hedgeTokenAddress(cluster, outcomeMint)), r(mint), r(tokenProgram)],
  };
}

/** Keeper: buy `usdcIn` of leg `leg`'s `side` with vault cash. Fails unless it lowers the vault's worst case. */
export async function hedge(a: {
  keeper: TransactionSigner;
  cluster: Address;
  ledger: Address;
  leg: number;
  side: Side;
  usdcIn: bigint;
  minTokens: bigint;
  mint: Address;
  tokenProgram?: Address;
}): Promise<Instruction> {
  const { head } = await hedgeAccounts(a.cluster, a.ledger, a.side, a.mint, a.tokenProgram ?? TOKEN_PROGRAM_ID);
  return ammIx("hedge", [s(a.keeper, true), ...head, r(SYSTEM_PROGRAM_ID), r(EVENT_AUTHORITY), r(PROGRAM_ID)], (wr) => wr.u8(a.leg).u8(SIDE[a.side]).u64(a.usdcIn).u64(a.minTokens));
}

/** Anyone: redeem a hedge once its leg's ledger has settled. */
export async function redeemHedge(a: { payer: TransactionSigner; cluster: Address; ledger: Address; leg: number; side: Side; mint: Address; tokenProgram?: Address }): Promise<Instruction> {
  const { head } = await hedgeAccounts(a.cluster, a.ledger, a.side, a.mint, a.tokenProgram ?? TOKEN_PROGRAM_ID);
  return ammIx("redeem_hedge", [s(a.payer), ...head, r(EVENT_AUTHORITY), r(PROGRAM_ID)], (wr) => wr.u8(a.leg).u8(SIDE[a.side]));
}

export const _test = { covers };
