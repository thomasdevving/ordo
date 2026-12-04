/**
 * Onchain actions for the app: build, simulate, sign, send and confirm real
 * transactions against the combo-amm program, and read back the wallet's state.
 *
 * Everything here is plain @solana/kit plus the SDK's instruction builders, so it
 * runs in the browser with a Wallet Standard signer and in tests with a keypair.
 */
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signAndSendTransactionMessageWithSigners,
  type Address,
  type Blockhash,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import {
  applyQuote,
  associatedTokenAddress,
  createSolanaRpc,
  fetchCluster,
  fetchConfig,
  fetchLiveMarket,
  fetchLpPositions,
  fetchPositions,
  ix,
  quoteTrade,
  type Cluster,
  type Config,
  type LiveMarket,
  type LpPosition,
  type OutcomeSet,
  type Position,
  type Quote,
} from "@predictorial/sdk";

export type Rpc = ReturnType<typeof createSolanaRpc>;
export type Lifetime = { blockhash: Blockhash; lastValidBlockHeight: bigint };

/** A 256-state trade measured 162k CU; leave headroom. */
export const TRADE_CU = 250_000;
export const DEFAULT_SLIPPAGE_BPS = 100;

// ---- cluster / network ---------------------------------------------------------

export type SolanaChain = "solana:devnet" | "solana:testnet" | "solana:localnet" | "solana:mainnet";

/** Wallet Standard chain for an RPC URL. */
export function chainFor(rpcUrl: string): SolanaChain {
  const u = rpcUrl.toLowerCase();
  if (u.includes("localhost") || u.includes("127.0.0.1") || u.includes("0.0.0.0")) return "solana:localnet";
  if (u.includes("testnet")) return "solana:testnet";
  if (u.includes("mainnet")) return "solana:mainnet";
  return "solana:devnet";
}

/** The program is not deployed to mainnet; the app refuses to send there. */
export function canSendOn(chain: SolanaChain): boolean {
  return chain !== "solana:mainnet";
}

export function explorerTx(rpcUrl: string, signature: string): string {
  const chain = chainFor(rpcUrl);
  const q =
    chain === "solana:devnet"
      ? "?cluster=devnet"
      : chain === "solana:testnet"
        ? "?cluster=testnet"
        : `?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
  return `https://explorer.solana.com/tx/${signature}${q}`;
}

// ---- transaction building --------------------------------------------------------

/** A v0 message paid for and signed by `signer`, carrying `instructions`. */
export function buildMessage(signer: TransactionSigner, lifetime: Lifetime, instructions: Instruction[]) {
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
}

export type Message = ReturnType<typeof buildMessage>;

export interface PlannedTx {
  /** What the user is asked to approve. */
  summary: string[];
  instructions: Instruction[];
  quote?: Quote;
}

interface Ctx {
  signer: TransactionSigner;
  clusterAddress: Address;
  cluster: Cluster;
  /** In-play account, when the pool went live. */
  live: LiveMarket | null;
  config: Config;
  now: number;
}

const tokenAccount = (owner: Address, mint: Address) => associatedTokenAddress(owner, mint);
const money = (v: bigint) => `$${(Number(v) / 1e6).toFixed(2)}`;
const qty = (v: bigint) => (Number(v) / 1e6).toFixed(2);

/**
 * Buy `stake` USDC (pre-fee) of an outcome set, capped at quote + slippage.
 * `integratorToken` is the USDC account of the bettor whose slip this copies:
 * they get part of the protocol fee, the price stays the same.
 */
export async function planBuy(c: Ctx, set: OutcomeSet, stake: bigint, label: string, slippageBps = DEFAULT_SLIPPAGE_BPS, integratorToken?: Address): Promise<PlannedTx> {
  const quote = quoteTrade(c.cluster, {
    set,
    side: "buy",
    quantity: stake,
    byAmount: true,
    now: c.now,
    vaultFeeBps: c.config.vaultFeeBps,
    integratorShareBps: c.config.integratorShareBps,
    hasIntegrator: !!integratorToken,
    live: c.live,
  });
  if (!quote.ok) throw new Error(quote.reason ?? "cannot quote this trade");
  const limit = (quote.total * BigInt(10_000 + slippageBps)) / 10_000n;
  const trade = await ix.trade({
    trader: c.signer,
    cluster: c.clusterAddress,
    set,
    side: "buy",
    // Buy the quoted shares, not the stake: then the limit caps what the
    // shares cost, so a price move can't quietly hand back fewer of them.
    byAmount: false,
    quantity: quote.shares,
    limit,
    traderToken: await tokenAccount(c.signer.address, c.cluster.mint),
    treasury: c.config.treasury,
    mint: c.cluster.mint,
    integratorToken,
    live: c.cluster.live,
  });
  return {
    quote,
    instructions: [ix.setComputeUnitLimit(TRADE_CU), trade],
    summary: [
      `Buy ${label}`,
      `${qty(quote.shares)} shares, pays ${money(quote.shares)} if it lands`,
      `You pay at most ${money(limit)} USDC (quote ${money(quote.total)} + ${slippageBps / 100}% slippage)`,
    ],
  };
}

/** Sell a whole position back to the pool (cash-out), with a floor on proceeds. */
export async function planCashOut(c: Ctx, position: Position, label: string, slippageBps = DEFAULT_SLIPPAGE_BPS): Promise<PlannedTx> {
  const quote = quoteTrade(c.cluster, {
    set: position.outcomeSet,
    side: "sell",
    quantity: position.shares,
    byAmount: false,
    now: c.now,
    vaultFeeBps: c.config.vaultFeeBps,
    integratorShareBps: c.config.integratorShareBps,
    held: position.shares,
    live: c.live,
  });
  if (!quote.ok) throw new Error(quote.reason ?? "cannot quote this cash-out");
  const limit = (quote.total * BigInt(10_000 - slippageBps)) / 10_000n;
  const trade = await ix.trade({
    trader: c.signer,
    cluster: c.clusterAddress,
    set: position.outcomeSet,
    side: "sell",
    byAmount: false,
    quantity: position.shares,
    limit,
    traderToken: await tokenAccount(c.signer.address, c.cluster.mint),
    treasury: c.config.treasury,
    mint: c.cluster.mint,
    live: c.cluster.live,
  });
  return {
    quote,
    instructions: [ix.setComputeUnitLimit(TRADE_CU), trade],
    summary: [`Cash out ${label}`, `Sell ${qty(position.shares)} shares`, `You receive at least ${money(limit)} USDC (quote ${money(quote.total)})`],
  };
}

/** Two trades in one transaction need room for both. */
export const EDIT_CU = 2 * TRADE_CU;

/**
 * The largest buy of `set` whose total (fees included) stays within `budget`.
 * The fee grows with size, so the stake is scaled down until it fits.
 */
export function buyWithin(cluster: Cluster, set: OutcomeSet, budget: bigint, now: number, live: LiveMarket | null, config: Config): { stake: bigint; quote: Quote } {
  const quoteFor = (stake: bigint) =>
    quoteTrade(cluster, { set, side: "buy", quantity: stake, byAmount: true, now, vaultFeeBps: config.vaultFeeBps, integratorShareBps: config.integratorShareBps, live });
  let stake = budget;
  let quote = quoteFor(stake);
  for (let i = 0; i < 6 && quote.ok && quote.total > budget; i++) {
    stake = (stake * budget) / quote.total - 1n;
    quote = quoteFor(stake);
  }
  if (quote.ok && quote.total > budget) throw new Error("couldn't fit the new bet inside the cash-out value");
  return { stake, quote };
}

/**
 * Swap a bet for new picks in the same game in one transaction: sell the whole
 * position, then put what it fetches into the new outcome set. Both halves have
 * a slippage guard, so the wallet never pays more than the slippage on top.
 */
export async function planEdit(c: Ctx, position: Position, newSet: OutcomeSet, oldLabel: string, newLabel: string, slippageBps = DEFAULT_SLIPPAGE_BPS): Promise<PlannedTx> {
  if (newSet.equals(position.outcomeSet)) throw new Error("these are the picks you already have");
  const common = { now: c.now, vaultFeeBps: c.config.vaultFeeBps, integratorShareBps: c.config.integratorShareBps, live: c.live };
  const sell = quoteTrade(c.cluster, { ...common, set: position.outcomeSet, side: "sell", quantity: position.shares, byAmount: false, held: position.shares });
  if (!sell.ok) throw new Error(sell.reason ?? "this bet can't be cashed out right now");
  if (sell.shares !== -position.shares) throw new Error("the pool can only take part of this bet back right now, so it can't be swapped in one go");
  const floor = (sell.total * BigInt(10_000 - slippageBps)) / 10_000n;
  const after = applyQuote(c.cluster, position.outcomeSet, sell);
  const { quote } = buyWithin(after, newSet, sell.total, c.now, c.live, c.config);
  if (!quote.ok) throw new Error(quote.reason ?? "the new picks can't be bet right now");
  const limit = (quote.total * BigInt(10_000 + slippageBps)) / 10_000n;
  const base = { trader: c.signer, cluster: c.clusterAddress, traderToken: await tokenAccount(c.signer.address, c.cluster.mint), treasury: c.config.treasury, mint: c.cluster.mint, live: c.cluster.live };
  const out = await ix.trade({ ...base, set: position.outcomeSet, side: "sell", byAmount: false, quantity: position.shares, limit: floor });
  const into = await ix.trade({ ...base, set: newSet, side: "buy", byAmount: false, quantity: quote.shares, limit });
  return {
    quote,
    instructions: [ix.setComputeUnitLimit(EDIT_CU), out, into],
    summary: [
      `Swap ${oldLabel}`,
      `for ${newLabel}`,
      `Cash out ${money(sell.total)} and put ${money(quote.total)} into the new picks`,
      `New bet: ${qty(quote.shares)} shares, pays ${money(quote.shares)} if it lands`,
      `Your wallet covers at most ${money(limit > floor ? limit - floor : 0n)} of price movement (${slippageBps / 100}% each way)`,
    ],
  };
}

/** Where a roll puts the winnings. */
export interface RollTarget {
  address: Address;
  cluster: Cluster;
  live: LiveMarket | null;
  set: OutcomeSet;
  label: string;
}

/**
 * Claim a winning bet and put the winnings straight into a bet on another game,
 * in one transaction. The new bet's total stays within the payout.
 */
export async function planRoll(c: Ctx, position: Position, label: string, to: RollTarget, slippageBps = DEFAULT_SLIPPAGE_BPS): Promise<PlannedTx> {
  if (c.cluster.statusName !== "settled" || !position.outcomeSet.contains(c.cluster.realizedState)) throw new Error("only a winning bet can be rolled");
  const payout = position.shares;
  const { quote } = buyWithin(to.cluster, to.set, payout, c.now, to.live, c.config);
  if (!quote.ok) throw new Error(quote.reason ?? "that bet can't be placed right now");
  const limit = (quote.total * BigInt(10_000 + slippageBps)) / 10_000n;
  const claim = await ix.claim({ owner: c.signer, cluster: c.clusterAddress, set: position.outcomeSet, ownerToken: await tokenAccount(c.signer.address, c.cluster.mint), mint: c.cluster.mint });
  const buy = await ix.trade({
    trader: c.signer,
    cluster: to.address,
    set: to.set,
    side: "buy",
    byAmount: false,
    quantity: quote.shares,
    limit,
    traderToken: await tokenAccount(c.signer.address, to.cluster.mint),
    treasury: c.config.treasury,
    mint: to.cluster.mint,
    live: to.cluster.live,
  });
  return {
    quote,
    instructions: [ix.setComputeUnitLimit(TRADE_CU), claim, buy],
    summary: [
      `Claim ${money(payout)} from ${label}`,
      `Roll ${money(quote.total)} into ${to.label}`,
      `New bet: ${qty(quote.shares)} shares, pays ${money(quote.shares)} if it lands`,
      ...(payout > quote.total ? [`${money(payout - quote.total)} stays in your wallet`] : []),
      `If the price moves, you pay at most ${money(limit)} (${slippageBps / 100}% slippage)`,
    ],
  };
}

/** Claim a winning position (or its refund after a void). */
export async function planClaim(c: Ctx, position: Position, label: string): Promise<PlannedTx> {
  if (c.cluster.statusName !== "settled" && c.cluster.statusName !== "voided") throw new Error("this cluster has not settled yet");
  const claim = await ix.claim({
    owner: c.signer,
    cluster: c.clusterAddress,
    set: position.outcomeSet,
    ownerToken: await tokenAccount(c.signer.address, c.cluster.mint),
    mint: c.cluster.mint,
  });
  return { instructions: [claim], summary: [`Claim ${label}`, `${qty(position.shares)} shares`] };
}

/** Deposit LP liquidity while the cluster is funding. */
export async function planDeposit(c: Ctx, amount: bigint): Promise<PlannedTx> {
  if (c.cluster.statusName !== "funding") throw new Error("deposits are only open while the cluster is funding");
  const deposit = await ix.depositLiquidity({
    owner: c.signer,
    cluster: c.clusterAddress,
    ownerToken: await tokenAccount(c.signer.address, c.cluster.mint),
    mint: c.cluster.mint,
    amount,
  });
  return { instructions: [deposit], summary: [`Deposit ${money(amount)} USDC as LP`, "Withdrawable after the cluster settles or voids"] };
}

/** Withdraw LP funds after settlement or void. */
export async function planWithdrawLp(c: Ctx, lp: LpPosition): Promise<PlannedTx> {
  if (c.cluster.statusName !== "settled" && c.cluster.statusName !== "voided") throw new Error("LP funds unlock after the cluster settles or voids");
  const withdraw = await ix.withdrawLp({
    owner: c.signer,
    cluster: c.clusterAddress,
    ownerToken: await tokenAccount(c.signer.address, c.cluster.mint),
    mint: c.cluster.mint,
  });
  return { instructions: [withdraw], summary: [`Withdraw LP share (${qty(lp.shares)} LP shares)`] };
}

// ---- simulate / send / confirm --------------------------------------------------

export interface Simulation {
  ok: boolean;
  error: string | null;
  logs: string[];
  unitsConsumed: bigint | null;
}

/** Simulate before asking the wallet to sign; surfaces program errors and CU. */
export async function simulate(rpc: Rpc, message: Message): Promise<Simulation> {
  const wire = getBase64EncodedWireTransaction(compileTransaction(message));
  const { value } = await rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" })
    .send();
  const err = value.err ? JSON.stringify(value.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) : null;
  return { ok: !value.err, error: err, logs: [...(value.logs ?? [])], unitsConsumed: value.unitsConsumed ?? null };
}

/** Sign and send through the message's signers (a Wallet Standard sending signer in the app). */
export async function send(message: Message): Promise<string> {
  const sig = await signAndSendTransactionMessageWithSigners(message);
  return getBase58Decoder().decode(sig);
}

export type Confirmation = { ok: true } | { ok: false; error: string };

/** Poll until confirmed, failed, or the blockhash expires. */
export async function confirm(rpc: Rpc, signature: string, lastValidBlockHeight: bigint, pollMs = 800): Promise<Confirmation> {
  for (;;) {
    const { value } = await rpc.getSignatureStatuses([signature as never]).send();
    const s = value[0];
    if (s?.err) return { ok: false, error: JSON.stringify(s.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) };
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return { ok: true };
    const height = await rpc.getBlockHeight({ commitment: "confirmed" }).send();
    if (height > lastValidBlockHeight) return { ok: false, error: "blockhash expired before confirmation" };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

// ---- reading the wallet's state ------------------------------------------------

export interface WalletView {
  config: Config;
  cluster: Cluster;
  live: LiveMarket | null;
  usdc: bigint | null;
  positions: { address: Address; position: Position }[];
  lp: { address: Address; lp: LpPosition } | null;
}

/** Fresh cluster, the wallet's USDC balance, positions and LP stake in this cluster. */
export async function loadWalletView(rpc: Rpc, clusterAddress: Address, owner: Address): Promise<WalletView> {
  const [config, cluster] = await Promise.all([fetchConfig(rpc), fetchCluster(rpc, clusterAddress)]);
  if (!config) throw new Error("program config not found on this RPC");
  if (!cluster) throw new Error("cluster account not found on this RPC");
  const live = cluster.live ? await fetchLiveMarket(rpc, clusterAddress) : null;
  const ata = await tokenAccount(owner, cluster.mint);
  const [balance, positions, lps] = await Promise.all([
    rpc
      .getTokenAccountBalance(ata, { commitment: "confirmed" })
      .send()
      .then((r) => BigInt(r.value.amount))
      .catch(() => null),
    fetchPositions(rpc, owner),
    fetchLpPositions(rpc, owner),
  ]);
  return {
    config,
    cluster,
    live,
    usdc: balance,
    positions: positions.filter((p) => p.position.cluster === clusterAddress && p.position.shares > 0n),
    lp: lps.find((l) => l.lp.cluster === clusterAddress) ?? null,
  };
}
