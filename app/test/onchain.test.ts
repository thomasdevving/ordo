import { describe, expect, it, vi } from "vitest";
import {
  AccountRole,
  address,
  compileTransaction,
  generateKeyPairSigner,
  getBase58Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Blockhash,
  type TransactionSendingSigner,
} from "@solana/kit";
import { applyQuote, OutcomeSet, PROGRAM_ID, positionAddress, quoteTrade, type Config, type Position } from "@predictorial/sdk";
import {
  buildMessage,
  buyWithin,
  canSendOn,
  EDIT_CU,
  chainFor,
  confirm,
  explorerTx,
  planBuy,
  planCashOut,
  planClaim,
  planDeposit,
  planEdit,
  planRoll,
  send,
  simulate,
  TRADE_CU,
  type Rpc,
} from "../src/chain/onchain";
import { createDemoSim } from "../src/sim/demo";

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const lifetime = { blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k" as Blockhash, lastValidBlockHeight: 1_000n };
const config: Config = {
  admin: address("11111111111111111111111111111112"),
  treasury: address("Sysvar1111111111111111111111111111111111111"),
  usdcMint: address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  ledgerProgram: address("pReDicTmksnPfkfiz33ndSdbe2dY43KYPg4U2dbvHvb"),
  vaultFeeBps: 8000,
  integratorShareBps: 5000,
};

async function ctx() {
  // The demo cluster's id is a display placeholder; onchain code needs a real address.
  const sim = { ...createDemoSim(), address: (await generateKeyPairSigner()).address };
  const signer = await generateKeyPairSigner();
  return { sim, signer, c: { signer, clusterAddress: sim.address, cluster: sim.cluster, live: null, config, now: sim.now } };
}

/** A Wallet Standard-style signer: signs and sends in one call, as wallets do. */
function walletSigner(addr: string, onSend: (count: number) => void): TransactionSendingSigner {
  return {
    address: addr as never,
    signAndSendTransactions: async (txs) => {
      onSend(txs.length);
      return txs.map(() => new Uint8Array(64).fill(7) as never);
    },
  };
}

describe("network", () => {
  it("maps RPC URLs to Wallet Standard chains", () => {
    expect(chainFor("https://api.devnet.solana.com")).toBe("solana:devnet");
    expect(chainFor("http://127.0.0.1:8899")).toBe("solana:localnet");
    expect(chainFor("https://api.mainnet-beta.solana.com")).toBe("solana:mainnet");
  });

  it("refuses to send on mainnet", () => {
    expect(canSendOn("solana:mainnet")).toBe(false);
    expect(canSendOn("solana:devnet")).toBe(true);
  });

  it("links the explorer to the right cluster", () => {
    expect(explorerTx("https://api.devnet.solana.com", "sig")).toContain("cluster=devnet");
    expect(explorerTx("http://127.0.0.1:8899", "sig")).toContain("customUrl=http%3A%2F%2F127.0.0.1%3A8899");
  });
});

describe("planning transactions", () => {
  it("buys with a compute budget, the trade, and a slippage-capped limit", async () => {
    const { c, signer, sim } = await ctx();
    const set = OutcomeSet.fromStates([0]);
    const plan = await planBuy(c, set, 10_000_000n, "combo", 100);
    expect(plan.quote?.ok).toBe(true);
    const [budget, trade] = plan.instructions;
    expect(budget.programAddress).toBe(COMPUTE_BUDGET);
    expect(trade.programAddress).toBe(PROGRAM_ID);
    // The trader signs and pays from its own account.
    expect(trade.accounts?.[0]).toMatchObject({ address: signer.address, role: AccountRole.WRITABLE_SIGNER });
    expect(trade.accounts?.[3]?.address).toBe(await positionAddress(sim.address, signer.address, set));
    // Data tail: side (0 = buy), by-amount flag, quantity, limit. It buys the
    // quoted shares, so the limit caps what they cost.
    const data = trade.data!;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const tail = data.length - 18;
    expect(data[tail]).toBe(0);
    expect(data[tail + 1]).toBe(0);
    expect(view.getBigUint64(tail + 2, true)).toBe(plan.quote!.shares);
    expect(view.getBigUint64(tail + 10, true)).toBe((plan.quote!.total * 10_100n) / 10_000n);
  });

  it("cashes out a whole position with a floor on proceeds", async () => {
    const { c, signer, sim } = await ctx();
    const set = OutcomeSet.fromStates([0]);
    const bought = await planBuy(c, set, 10_000_000n, "combo");
    const position: Position = { cluster: sim.address, owner: signer.address, outcomeSet: set, shares: bought.quote!.shares, netCost: 0n, feesPaid: 0n };
    // Sells need the shares on the books first; mirror the buy into the cluster.
    const cluster = { ...sim.cluster, liability: sim.cluster.liability.map((l, w) => (set.contains(w) ? l + position.shares : l)) };
    const plan = await planCashOut({ ...c, cluster }, position, "combo", 200);
    const data = plan.instructions[1].data!;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const tail = data.length - 18;
    expect(data[tail]).toBe(1);
    expect(data[tail + 1]).toBe(0);
    expect(view.getBigUint64(tail + 2, true)).toBe(position.shares);
    expect(view.getBigUint64(tail + 10, true)).toBe((plan.quote!.total * 9_800n) / 10_000n);
  });

  it("only claims after settlement and only deposits while funding", async () => {
    const { c, signer, sim } = await ctx();
    const position: Position = { cluster: sim.address, owner: signer.address, outcomeSet: OutcomeSet.fromStates([0]), shares: 1n, netCost: 0n, feesPaid: 0n };
    expect(c.cluster.statusName).toBe("open");
    await expect(planClaim(c, position, "combo")).rejects.toThrow(/not settled/);
    await expect(planDeposit(c, 1_000_000n)).rejects.toThrow(/funding/);
    const settled = { ...c, cluster: { ...c.cluster, statusName: "settled" as const } };
    const claim = await planClaim(settled, position, "combo");
    expect(claim.instructions[0].accounts?.[0]).toMatchObject({ address: signer.address, role: AccountRole.WRITABLE_SIGNER });
  });
});

/** The trade's side, by-amount flag, quantity and limit, from the end of its data. */
function tail(data: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const t = data.length - 18;
  return { side: data[t], byAmount: data[t + 1], quantity: view.getBigUint64(t + 2, true), limit: view.getBigUint64(t + 10, true) };
}

/** A context where the signer already holds `shares` of `set`, booked into the cluster. */
async function holding(set: OutcomeSet, stake = 20_000_000n) {
  const { c, signer, sim } = await ctx();
  const buy = quoteTrade(c.cluster, { set, side: "buy", quantity: stake, byAmount: true, now: c.now, live: null });
  const cluster = applyQuote(c.cluster, set, buy);
  const position: Position = { cluster: sim.address, owner: signer.address, outcomeSet: set, shares: buy.shares, netCost: buy.cost, feesPaid: buy.fee.total };
  return { c: { ...c, cluster }, signer, sim, position };
}

describe("editing and rolling bets", () => {
  it("fits a buy inside a budget, fees included", async () => {
    const { c } = await ctx();
    const { quote } = buyWithin(c.cluster, OutcomeSet.fromStates([1, 3]), 7_500_000n, c.now, null, config);
    expect(quote.ok).toBe(true);
    expect(quote.total).toBeLessThanOrEqual(7_500_000n);
    expect(Number(quote.total)).toBeGreaterThan(7_500_000 * 0.97);
  });

  it("swaps picks in one transaction: sell everything, buy the new set with the proceeds", async () => {
    const old = OutcomeSet.fromStates([0]);
    const { c, position } = await holding(old);
    const next = OutcomeSet.fromStates([0, 1]);
    const plan = await planEdit(c, position, next, "old", "new", 100);
    expect(plan.instructions).toHaveLength(3);
    const [budget, sell, buy] = plan.instructions;
    expect(budget.programAddress).toBe(COMPUTE_BUDGET);
    const cu = budget.data!;
    expect(new DataView(cu.buffer, cu.byteOffset).getUint32(1, true)).toBe(EDIT_CU);
    const s = tail(sell.data!);
    const b = tail(buy.data!);
    const sold = quoteTrade(c.cluster, { set: old, side: "sell", quantity: position.shares, byAmount: false, held: position.shares, now: c.now, live: null });
    expect(s).toMatchObject({ side: 1, byAmount: 0, quantity: position.shares, limit: (sold.total * 9_900n) / 10_000n });
    expect(b.side).toBe(0);
    // Buys the quoted shares, so the limit caps their price.
    expect(b).toMatchObject({ byAmount: 0, quantity: plan.quote!.shares });
    // The new bet spends what the cash-out fetched, never more.
    expect(plan.quote!.total).toBeLessThanOrEqual(sold.total);
    expect(Number(plan.quote!.total)).toBeGreaterThan(Number(sold.total) * 0.97);
    expect(b.limit).toBe((plan.quote!.total * 10_100n) / 10_000n);
    // The buy is quoted on the pool as the sale leaves it.
    const naive = quoteTrade(c.cluster, { set: next, side: "buy", quantity: b.quantity, byAmount: false, now: c.now, live: null });
    expect(plan.quote!.priceBefore).not.toBe(naive.priceBefore);
  });

  it("refuses an edit that changes nothing or can't sell the whole bet", async () => {
    const old = OutcomeSet.fromStates([0]);
    const { c, position } = await holding(old);
    await expect(planEdit(c, position, old, "a", "a")).rejects.toThrow(/already have/);
    const closed = { ...c, cluster: { ...c.cluster, status: 2 as const, statusName: "closed" as const } };
    await expect(planEdit(closed, position, OutcomeSet.fromStates([1]), "a", "b")).rejects.toThrow(/closed/);
  });

  it("rolls a winning bet into another game: claim, then a buy that fits the payout", async () => {
    const won = OutcomeSet.fromStates([0, 1]);
    const { c, position, signer } = await holding(won);
    const settled = { ...c, cluster: { ...c.cluster, status: 3 as const, statusName: "settled" as const, realizedState: 1 } };
    const other = await ctx();
    const to = { address: other.sim.address, cluster: other.sim.cluster, live: null, set: OutcomeSet.fromStates([2]), label: "next game" };
    const plan = await planRoll(settled, position, "won combo", to);
    const [, claim, buy] = plan.instructions;
    expect(claim.accounts?.[0]).toMatchObject({ address: signer.address, role: AccountRole.WRITABLE_SIGNER });
    expect(buy.accounts?.[2]?.address).toBe(other.sim.address);
    expect(plan.quote!.total).toBeLessThanOrEqual(position.shares);
    expect(tail(buy.data!).limit).toBe((plan.quote!.total * 10_100n) / 10_000n);

    const lost = { ...settled, cluster: { ...settled.cluster, realizedState: 2 } };
    await expect(planRoll(lost, position, "lost combo", to)).rejects.toThrow(/winning/);
    await expect(planRoll(c, position, "open combo", to)).rejects.toThrow(/winning/);
  });
});

describe("copied bets", () => {
  it("credits the copied bettor's USDC account without changing the price", async () => {
    const { c } = await ctx();
    const set = OutcomeSet.fromStates([0]);
    const referral = address("Sysvar1nstructions1111111111111111111111111");
    const plain = await planBuy(c, set, 5_000_000n, "combo");
    const copied = await planBuy(c, set, 5_000_000n, "combo", undefined, referral);
    expect(copied.quote!.total).toBe(plain.quote!.total);
    expect(copied.quote!.shares).toBe(plain.quote!.shares);
    // The fee split moves part of the protocol's cut to the referrer.
    expect(copied.quote!.fee.integrator).toBeGreaterThan(0n);
    expect(plain.quote!.fee.integrator).toBe(0n);
    const accounts = copied.instructions[1].accounts!;
    expect(accounts[7].address).toBe(referral);
    expect(accounts[7].role).toBe(AccountRole.WRITABLE);
    expect(plain.instructions[1].accounts![7].address).toBe(PROGRAM_ID);
  });
});

describe("message, simulation and sending", () => {
  it("builds a v0 message the wallet pays for", async () => {
    const { c } = await ctx();
    const plan = await planBuy(c, OutcomeSet.fromStates([0]), 5_000_000n, "combo");
    const msg = buildMessage(c.signer, lifetime, plan.instructions);
    expect(msg.version).toBe(0);
    expect(msg.feePayer.address).toBe(c.signer.address);
    expect(msg.lifetimeConstraint.blockhash).toBe(lifetime.blockhash);
    const compiled = getCompiledTransactionMessageDecoder().decode(compileTransaction(msg).messageBytes);
    expect(compiled.staticAccounts[0]).toBe(c.signer.address);
    expect(compiled.instructions).toHaveLength(2);
  });

  it("simulates without signatures and reports program errors", async () => {
    const { c } = await ctx();
    const plan = await planBuy(c, OutcomeSet.fromStates([0]), 5_000_000n, "combo");
    const msg = buildMessage(c.signer, lifetime, plan.instructions);
    const call = vi.fn((_tx: string, _opts: Record<string, unknown>) => ({
      send: async () => ({ value: { err: { InstructionError: [1, { Custom: 6012 }] }, logs: ["Program log: ExposureLimit"], unitsConsumed: 161_234n } }),
    }));
    const sim = await simulate({ simulateTransaction: call } as unknown as Rpc, msg);
    const [wire, opts] = call.mock.calls[0];
    expect(opts).toMatchObject({ encoding: "base64", sigVerify: false, replaceRecentBlockhash: true });
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
    expect(Object.keys(tx.signatures)).toContain(c.signer.address);
    expect(sim).toEqual({ ok: false, error: '{"InstructionError":[1,{"Custom":6012}]}', logs: ["Program log: ExposureLimit"], unitsConsumed: 161_234n });
    expect(TRADE_CU).toBeGreaterThan(Number(sim.unitsConsumed));
  });

  it("signs and sends through a Wallet Standard sending signer", async () => {
    const { c } = await ctx();
    let sent = 0;
    const wallet = walletSigner(c.signer.address, (n) => (sent += n));
    const plan = await planBuy({ ...c, signer: wallet }, OutcomeSet.fromStates([0]), 5_000_000n, "combo");
    const sig = await send(buildMessage(wallet, lifetime, plan.instructions));
    expect(sent).toBe(1);
    expect(sig).toBe(getBase58Decoder().decode(new Uint8Array(64).fill(7)));
  });
});

describe("confirmation", () => {
  const rpcWith = (statuses: unknown[], height = 10n) => {
    let i = 0;
    return {
      getSignatureStatuses: () => ({ send: async () => ({ value: [statuses[Math.min(i++, statuses.length - 1)]] }) }),
      getBlockHeight: () => ({ send: async () => height }),
    } as unknown as Rpc;
  };

  it("waits for confirmed", async () => {
    const res = await confirm(rpcWith([null, { confirmationStatus: "processed", err: null }, { confirmationStatus: "confirmed", err: null }]), "s", 100n, 0);
    expect(res).toEqual({ ok: true });
  });

  it("reports a failed transaction", async () => {
    const res = await confirm(rpcWith([{ confirmationStatus: "confirmed", err: { InstructionError: [1, "Custom"] } }]), "s", 100n, 0);
    expect(res.ok).toBe(false);
  });

  it("gives up when the blockhash expires", async () => {
    const res = await confirm(rpcWith([null], 101n), "s", 100n, 0);
    expect(res).toEqual({ ok: false, error: "blockhash expired before confirmation" });
  });
});

describe("in-play bets", () => {
  async function liveCtx(over: Partial<import("@predictorial/sdk").LiveMarket> = {}) {
    const { c, signer, sim } = await ctx();
    const kickoff = c.now - 600;
    const cluster = { ...c.cluster, live: true, closeTime: kickoff };
    const live = { cluster: sim.address, liveUntil: kickoff + 3 * 3600, freshAt: c.now - 2, maxStale: 20, liveFeeBps: 100, suspended: false, bump: 255, ...over };
    return { c: { ...c, cluster, live }, signer, sim };
  }

  it("sends the live account with the trade and charges the in-play fee", async () => {
    const { c } = await liveCtx();
    const plan = await planBuy(c, OutcomeSet.fromStates([0]), 10_000_000n, "combo", 100);
    const trade = plan.instructions[1];
    const { liveAddress } = await import("@predictorial/sdk");
    expect(trade.accounts?.at(-1)?.address).toBe(await liveAddress(c.clusterAddress));
    const free = await planBuy({ ...c, live: { ...c.live, liveFeeBps: 0 } }, OutcomeSet.fromStates([0]), 10_000_000n, "combo", 100);
    expect(plan.quote!.fee.total).toBeGreaterThan(free.quote!.fee.total);
  });

  it("refuses to plan a bet while paused, stale, or without the live account", async () => {
    const set = OutcomeSet.fromStates([0]);
    await expect(planBuy((await liveCtx({ suspended: true })).c, set, 10_000_000n, "x")).rejects.toThrow(/paused/);
    const stale = await liveCtx();
    await expect(planBuy({ ...stale.c, live: { ...stale.c.live, freshAt: stale.c.now - 21 } }, set, 10_000_000n, "x")).rejects.toThrow(/fresh/);
    await expect(planBuy({ ...stale.c, live: null }, set, 10_000_000n, "x")).rejects.toThrow(/live state/);
    await expect(planBuy({ ...stale.c, now: stale.c.live.liveUntil }, set, 10_000_000n, "x")).rejects.toThrow(/closed/);
  });

  it("explains live failures in words", async () => {
    const { explainFailure } = await import("../src/chain/useTx");
    expect(explainFailure('{"InstructionError":[1,{"Custom":6024}]}')).toMatch(/paused/);
    expect(explainFailure('{"InstructionError":[1,{"Custom":6025}]}')).toMatch(/stale/);
    expect(explainFailure('{"InstructionError":[1,{"Custom":1}]}')).toMatch(/failed/);
  });
});
