import { describe, expect, it } from "vitest";
import type { Address, Instruction } from "@solana/kit";
import fixture from "./fixtures/live.json";
import {
  decodeCluster,
  decodeLiveMarket,
  eventsFromLogs,
  liveAddress,
  livePhase,
  OutcomeSet,
  quoteTrade,
  tradingEnd,
  type LiveMarket,
} from "../src";
import { closeCluster, resolveCluster, setLive, trade, updateBase } from "../src/instructions";

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const A = (s: string) => s as Address;

/** Same shape as the fixture: [address, writable, signer] per account, base64 data. */
function shape(ix: Instruction) {
  return {
    accounts: (ix.accounts ?? []).map((m) => [m.address, (m.role & 1) === 1, (m.role & 2) === 2]),
    data: btoa(String.fromCharCode(...(ix.data ?? new Uint8Array()))),
  };
}

const cluster = decodeCluster(b64(fixture.clusterData));
const live = decodeLiveMarket(b64(fixture.liveData));
const K = fixture.kickoff;

describe("live accounts from the program", () => {
  it("decodes the live flag and the live account", async () => {
    expect(cluster.live).toBe(true);
    expect(cluster.closeTime).toBe(K);
    expect(live.cluster).toBe(fixture.cluster);
    expect(live.liveUntil).toBe(K + 3 * 3600);
    expect(live.freshAt).toBe(K + 600);
    expect(live.maxStale).toBe(20);
    expect(live.liveFeeBps).toBe(150);
    expect(live.suspended).toBe(false);
    expect(await liveAddress(A(fixture.cluster))).toBeTypeOf("string");
  });

  it("reads LiveUpdated events", () => {
    const ev = eventsFromLogs(fixture.setLiveLogs).find((e) => e.name === "LiveUpdated");
    expect(ev).toBeDefined();
    if (ev?.name === "LiveUpdated") {
      expect(ev.liveUntil).toBe(BigInt(K + 3 * 3600));
      expect(ev.liveFeeBps).toBe(150);
      expect(ev.suspended).toBe(false);
    }
  });

  it("quotes an in-play trade, live fee included, as the program charged it", () => {
    const set = OutcomeSet.fromHex(fixture.trade.set);
    const q = quoteTrade(cluster, { set, side: "buy", quantity: BigInt(fixture.trade.shares), byAmount: false, now: fixture.now, live });
    expect(q.ok).toBe(true);
    const near = (a: bigint, b: bigint) => expect(Number(a - b) ** 2).toBeLessThanOrEqual(25);
    near(q.cost, BigInt(fixture.trade.cost));
    near(q.total, BigInt(fixture.trade.paid));
    // Without the live fee the quote would come in lower.
    const plain = quoteTrade(cluster, { set, side: "buy", quantity: BigInt(fixture.trade.shares), byAmount: false, now: fixture.now, live: { ...live, liveFeeBps: 0 } });
    expect(plain.total).toBeLessThan(q.total);
  });
});

describe("instruction builders match the program's accounts", () => {
  const c = A(fixture.cluster);
  const ix = fixture.ix;

  it("set_live", async () => {
    const built = await setLive({ keeper: A(fixture.keeper), cluster: c, liveUntil: K + 3 * 3600, suspended: false, liveFeeBps: 150, maxStale: 20 });
    expect(shape(built)).toEqual(ix.setLive);
  });

  it("update_base with a writable live account", async () => {
    const built = updateBase({ authority: A(fixture.keeper), cluster: c, offset: 0, values: fixture.base.map(BigInt), live: await liveAddress(c) });
    expect(shape(built)).toEqual(ix.updateBase);
  });

  it("trade", async () => {
    const built = await trade({
      trader: A(fixture.trader),
      cluster: c,
      set: OutcomeSet.fromHex(fixture.trade.set),
      side: "buy",
      byAmount: false,
      quantity: BigInt(fixture.trade.shares),
      limit: 2n ** 64n - 1n,
      traderToken: A(fixture.traderToken),
      treasury: A(fixture.treasury),
      mint: A(fixture.mint),
      live: true,
    });
    expect(shape(built)).toEqual(ix.trade);
  });

  it("close and resolve", async () => {
    expect(shape(closeCluster(c, await liveAddress(c)))).toEqual(ix.close);
    expect(shape(await resolveCluster({ cluster: c, legLedgers: fixture.ledgers.map(A), live: true }))).toEqual(ix.resolve);
  });

  it("leaves the live account off for clusters that never went live", async () => {
    expect(shape(closeCluster(c)).accounts).toHaveLength(ix.close.accounts.length - 1);
    expect((await resolveCluster({ cluster: c, legLedgers: fixture.ledgers.map(A) })).accounts).toHaveLength(ix.resolve.accounts.length - 1);
  });
});

describe("live phases and quotes", () => {
  const base: LiveMarket = { ...live };
  const quote = (now: number, l: LiveMarket | null | undefined) =>
    quoteTrade(cluster, { set: OutcomeSet.fromStates([3]), side: "buy", quantity: 10_000_000n, byAmount: false, now, live: l });

  it("walks pre-match, in play, stale and ended", () => {
    expect(livePhase(cluster, base, K - 60)).toBe("pre-match");
    expect(livePhase(cluster, base, K + 600)).toBe("in-play");
    expect(livePhase(cluster, base, K + 620)).toBe("in-play");
    expect(livePhase(cluster, base, K + 621)).toBe("stale");
    expect(livePhase(cluster, { ...base, suspended: true }, K + 600)).toBe("paused");
    expect(livePhase(cluster, { ...base, suspended: true }, K - 60)).toBe("paused");
    expect(livePhase(cluster, base, K + 3 * 3600)).toBe("ended");
    expect(tradingEnd(cluster, base)).toBe(K + 3 * 3600);
    expect(tradingEnd(cluster, null)).toBe(K);
  });

  it("refuses quotes the program would refuse", () => {
    expect(quote(K + 610, base).ok).toBe(true);
    expect(quote(K + 621, base).reason).toMatch(/fresh/);
    expect(quote(K + 610, { ...base, suspended: true }).reason).toMatch(/paused/);
    expect(quote(K + 3 * 3600, base).reason).toMatch(/closed/);
    // A live cluster can't be quoted without its live account.
    expect(quote(K - 60, undefined).ok).toBe(false);
  });

  it("charges no live fee before kickoff", () => {
    const pre = quote(K - 60, base);
    const zero = quote(K - 60, { ...base, liveFeeBps: 0 });
    expect(pre.ok).toBe(true);
    expect(pre.fee.total).toBe(zero.fee.total);
  });

  it("ignores live state for clusters that never went live", () => {
    const plain = { ...cluster, live: false };
    const q = quoteTrade(plain, { set: OutcomeSet.fromStates([3]), side: "buy", quantity: 10_000_000n, byAmount: false, now: K + 60, live: base });
    expect(q.reason).toMatch(/closed/);
  });
});
