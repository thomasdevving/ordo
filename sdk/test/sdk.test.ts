import { describe, expect, it } from "vitest";
import { getBase58Decoder, getProgramDerivedAddress, type TransactionSigner } from "@solana/kit";
import fixture from "./fixtures/cluster.json";
import {
  applyFloor,
  clampBaseMove,
  clusterAddress,
  decodeCluster,
  decodePosition,
  eventsFromLogs,
  eventLinesFromTransaction,
  EVENT_AUTHORITY,
  EVENT_IX_TAG,
  mirror,
  oracleAddress,
  PROGRAM_ID,
  footballJoint,
  fitRates,
  gaussianCopulaJoint,
  independentJoint,
  legPrices,
  marketProbs,
  OutcomeSet,
  Writer,
  parseActionUrl,
  actionUrl,
  blinkUrl,
  sharePageUrl,
  parseLedger,
  PRICE_ONE,
  quoteTrade,
  setPrice,
  statePrices,
  toBaseVector,
  toHex,
  tradeCost,
  priceAfter,
  sharesForCost,
  splitFee,
  USDC,
} from "../src";
import type { Address } from "@solana/kit";

const b64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));

describe("outcome sets", () => {
  it("hash matches the program", () => {
    // Same vector as programs/combo-amm/src/state.rs.
    expect(toHex(OutcomeSet.fromStates([3]).hash())).toBe("067dc6a810183e9069f63c2020b692c122c8d58263ed7f5c0e531504dc3b6e06");
  });

  it("builds combos from leg conditions", () => {
    const s = OutcomeSet.combo(2, { 0: true, 1: false });
    expect(s.states(4)).toEqual([1]);
    expect(OutcomeSet.fromHex(s.toHex()).equals(s)).toBe(true);
    expect(OutcomeSet.fromBytes(s.toBytes()).equals(s)).toBe(true);
    expect(OutcomeSet.fromStates([1, 3]).describe(["Arsenal win", "Over 2.5"])).toBe("Arsenal win");
    expect(OutcomeSet.fromStates([3]).describe(["Arsenal win", "Over 2.5"])).toBe("Arsenal win AND Over 2.5");
  });

  it("reads picks back out of a combo", () => {
    expect(OutcomeSet.combo(3, { 0: true, 2: false }).picks(3)).toEqual([true, null, false]);
    // Legs 0 and 1 can't both be YES, so leg 0 YES already implies leg 1 NO.
    const valid = OutcomeSet.fromStates([0, 1, 2, 4, 5, 6]);
    expect(OutcomeSet.combo(3, { 0: true }, valid).picks(3, valid)).toEqual([true, null, null]);
    expect(OutcomeSet.combo(3, { 0: true, 1: false, 2: true }, valid).picks(3, valid)).toEqual([true, null, true]);
    // A YES the others imply stays: without state 5, legs 0 and 2 YES already mean leg 1 YES.
    const v2 = OutcomeSet.fromStates([0, 1, 2, 3, 4, 6, 7]);
    expect(OutcomeSet.combo(3, { 0: true, 1: true, 2: true }, v2).picks(3, v2)).toEqual([true, true, true]);
    expect(OutcomeSet.fromStates([1, 2]).picks(2)).toBeNull();
    expect(OutcomeSet.full(4).picks(2)).toBeNull();
  });
});

describe("pricing", () => {
  it("reproduces the worked example", () => {
    const prior = [0.3, 0.2, 0.15, 0.35];
    const p = 0.35;
    const cost = tradeCost(p, 20, 50);
    expect(cost).toBeCloseTo(7.94, 2);
    expect(priceAfter(p, 20, 50)).toBeCloseTo(0.445, 3);
    // As a lean update: 20 shares at b = 50 adds 0.4 to state 3.
    const valid = OutcomeSet.full(4);
    const base = toBaseVector(prior, valid);
    const lean = [0n, 0n, 0n, BigInt(Math.round(0.4 * 2 ** 40))];
    const prices = statePrices(base, lean, valid);
    expect(prices.map((x) => +x.toFixed(3))).toEqual([0.256, 0.171, 0.128, 0.445]);
    const [a, b] = legPrices(prices, 2);
    expect(a).toBeCloseTo(0.616, 3);
    expect(b).toBeCloseTo(0.573, 3);
  });

  it("amount inverts cost", () => {
    const x = sharesForCost(0.3, 40, 900)!;
    expect(tradeCost(0.3, x, 900)).toBeCloseTo(40, 9);
    expect(sharesForCost(0.1, -5, 1)).toBeNull();
  });

  it("splits fees like the program", () => {
    expect(splitFee(1000n, 8000, 5000, true)).toEqual({ total: 1000n, vault: 800n, protocol: 100n, integrator: 100n });
  });
});

describe("against the program", () => {
  const cluster = decodeCluster(b64(fixture.clusterData));

  it("decodes the cluster account", async () => {
    expect(cluster.numLegs).toBe(2);
    expect(cluster.statusName).toBe("open");
    expect(cluster.base.reduce((a, b) => a + b, 0n)).toBe(PRICE_ONE);
    expect(cluster.liability[3]).toBe(120n * USDC);
    expect(cluster.lean[3]).toBeGreaterThan(0n);
    expect(cluster.params.exposureLimitBps).toBe(3500);
    expect(await clusterAddress(cluster.creator, cluster.id)).toBe(fixture.cluster);
  });

  it("quotes what the program charged", () => {
    const set = OutcomeSet.fromHex(fixture.trade.set);
    const q = quoteTrade(cluster, { set, side: "buy", quantity: BigInt(fixture.trade.shares), byAmount: false, now: fixture.now });
    expect(q.ok).toBe(true);
    const cost = BigInt(fixture.trade.cost);
    const paid = BigInt(fixture.trade.paid);
    // Within a few base units (millionths of a dollar) of the onchain result.
    expect(Number(q.cost - cost)).toBeLessThanOrEqual(5);
    expect(Number(q.cost - cost)).toBeGreaterThanOrEqual(-5);
    expect(Number(q.total - paid)).toBeLessThanOrEqual(5);
    expect(Number(q.total - paid)).toBeGreaterThanOrEqual(-5);
  });

  it("decodes positions and events", () => {
    const pos = decodePosition(b64(fixture.positionData));
    expect(pos.owner).toBe(fixture.owner);
    expect(pos.shares).toBe(BigInt(fixture.trade.shares));
    const events = eventsFromLogs(fixture.logs);
    const trades = events.filter((e) => e.name === "Traded");
    expect(trades).toHaveLength(2);
    if (trades[1].name === "Traded") expect(trades[1].cost).toBe(BigInt(fixture.trade.cost));
  });

  it("reports state prices that sum to one", () => {
    const prices = statePrices(cluster.base, cluster.lean, cluster.valid);
    expect(prices.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(setPrice(prices, OutcomeSet.fromStates([3]))).toBeGreaterThan(0.35);
  });
});

describe("prior builder", () => {
  it("fits Poisson rates to market prices", () => {
    const { lh, la } = fitRates(0.45, 0.27, 0.28, 0.52);
    const [h, d, a, o] = marketProbs(lh, la);
    // Two rates cannot hit four prices exactly; a least-squares fit lands within a point.
    expect(Math.abs(h - 0.45)).toBeLessThan(0.01);
    expect(Math.abs(d + a - 0.55)).toBeLessThan(0.01);
    expect(Math.abs(o - 0.52)).toBeLessThan(0.01);
  });

  it("marks impossible football states invalid", () => {
    const { probs, valid } = footballJoint(["HOME", "AWAY", "OVER25"], 1.5, 1.1);
    expect(valid.contains(0b011)).toBe(false);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    const floored = applyFloor(probs, valid);
    for (const w of valid.states(8)) expect(floored[w]).toBeGreaterThanOrEqual(0.001 - 1e-15);
    const base = toBaseVector(floored, valid);
    expect(base.reduce((a, b) => a + b, 0n)).toBe(PRICE_ONE);
    expect(base[0b011]).toBe(0n);
  });

  it("copula with zero correlation is independent", () => {
    const j = gaussianCopulaJoint([0.3, 0.6], [[1, 0], [0, 1]], 100_000);
    const ind = independentJoint([0.3, 0.6]);
    j.forEach((p, w) => expect(p).toBeCloseTo(ind[w], 2));
    const pos = gaussianCopulaJoint([0.3, 0.6], [[1, 0.6], [0.6, 1]], 100_000);
    expect(pos[3]).toBeGreaterThan(ind[3]);
  });

  it("clamps base moves to what update_base accepts", () => {
    const cur = [1000n, 1000n, 0n];
    const out = clampBaseMove(cur, [5000n, 10n, 0n], 2000);
    expect(out).toEqual([1200n, 834n, 0n]);
  });
});

describe("ledger and blinks", () => {
  it("parses a DFlow ledger", () => {
    const d = new Uint8Array(568);
    new DataView(d.buffer).setBigUint64(0, 16n, true);
    d[561] = "Y".charCodeAt(0);
    d[563] = 1;
    new DataView(d.buffer).setUint32(564, 10_000, true);
    const v = parseLedger(d)!;
    expect(v.outcome).toBe("yes");
    expect(v.yesPayout).toBe(10_000);
    d[561] = "S".charCodeAt(0);
    expect(parseLedger(d)!.outcome).toBe("unexpected");
    expect(parseLedger(d.subarray(0, 560))).toBeNull();
  });

  it("round-trips combo links", () => {
    const link = { cluster: fixture.cluster as Address, set: OutcomeSet.fromStates([3]), amount: 25 };
    const back = parseActionUrl(actionUrl("https://combos.example", link));
    expect(back.cluster).toBe(link.cluster);
    expect(back.set.equals(link.set)).toBe(true);
    expect(back.amount).toBe(25);
    expect(parseActionUrl(sharePageUrl("https://combos.example", link)).set.equals(link.set)).toBe(true);
    const wrapped = parseActionUrl(blinkUrl("https://combos.example/app", link));
    expect(wrapped.set.equals(link.set)).toBe(true);
    expect(actionUrl("https://combos.example/app", link)).toMatch(/^https:\/\/combos\.example\/app\/api\/actions\/combo\?/);
  });
});

describe("emit_cpi events and the settlement mirror", () => {
  it("derives the event authority PDA", async () => {
    const [a] = await getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds: [new TextEncoder().encode("__event_authority")] });
    expect(a).toBe(EVENT_AUTHORITY);
  });

  it("reads events carried in the self-CPI", () => {
    const line = fixture.logs.find((l) => l.startsWith("Program data: "))!;
    const event = Uint8Array.from(atob(line.slice(14)), (c) => c.charCodeAt(0));
    const data = new Uint8Array(8 + event.length);
    data.set(EVENT_IX_TAG);
    data.set(event, 8);
    const tx = {
      meta: { logMessages: [], innerInstructions: [{ instructions: [{ programIdIndex: 1, data: getBase58Decoder().decode(data) }] }] },
      transaction: { message: { accountKeys: ["11111111111111111111111111111111", PROGRAM_ID] } },
    };
    const lines = eventLinesFromTransaction(tx, PROGRAM_ID);
    expect(lines).toEqual([line]);
    expect(eventLinesFromTransaction(tx, "11111111111111111111111111111111")).toEqual([]);
  });

  it("encodes register_oracle like the program's OracleArgs", async () => {
    const relayer = { address: "GFsQKMzbuiL6qkm7JdsYCpe74cfNyZE7HJp75cQagEro" } as unknown as TransactionSigner;
    const source = "6KeRLn9DaHHacAxzy7VMwJeMMRhwQkKaSwf3aeXeYWMx" as Address;
    const feedId = new Uint8Array(32).fill(7);
    const out = await mirror.registerOracle(relayer, source, { feedId, strikeType: "between", floor: 6_000_000n, cap: 6_499_999n, expo: -2, settleTime: 1798779600n });
    // disc 8 + source 32 + feed 32 + kind 1 + (1+8) + (1+8) + expo 4 + time 8
    expect(out.data!.length).toBe(103);
    expect(out.data![72]).toBe(1);
    expect(out.accounts![3].address).toBe(await oracleAddress(source));
    const none = await mirror.registerOracle(relayer, source, { feedId, strikeType: "greater", floor: 9999n, expo: -2, settleTime: 1n });
    expect(none.data!.length).toBe(95);
  });

  it("decodes OracleSpec and Proposal accounts at their onchain size", async () => {
    const idl = (await import("../src/idl/ledger_mirror.json")).default;
    const disc = (n: string) => idl.accounts.find((a) => a.name === n)!.discriminator;
    const source = "6KeRLn9DaHHacAxzy7VMwJeMMRhwQkKaSwf3aeXeYWMx" as Address;
    const spec = new Writer().bytes(disc("OracleSpec")).address(source).bytes(new Uint8Array(32).fill(9)).u8(1).i64(6_000_000n).i64(6_499_999n).i32(-2).i64(1798779600n).u8(254).done();
    expect(spec.length).toBe(8 + 94);
    expect(mirror.decodeOracleSpec(spec)).toMatchObject({ source, strikeType: "between", floor: 6_000_000n, cap: 6_499_999n, expo: -2, settleTime: 1798779600n });
    const prop = new Writer().bytes(disc("Proposal")).address(source).address(source).u8(78).i64(1_800_000_000n).u8(255).done();
    expect(prop.length).toBe(8 + 74);
    expect(mirror.decodeProposal(prop)).toMatchObject({ result: "N", proposedAt: 1_800_000_000n });
  });
});
