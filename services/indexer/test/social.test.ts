import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateKeyPair, getAddressFromPublicKey, signBytes } from "@solana/kit";
import { OutcomeSet } from "@predictorial/sdk";
import { bettorRecord, signedText, Social } from "../src/social";
import { Store, type PositionBook } from "../src/store";

const T0 = 1_800_000_000;

async function wallet() {
  const keys = await generateKeyPair();
  const address = await getAddressFromPublicKey(keys.publicKey);
  const sign = async (text: string) => Buffer.from(await signBytes(keys.privateKey, new TextEncoder().encode(text))).toString("base64");
  return { address: address as string, sign };
}

describe("usernames", () => {
  it("stores a name the wallet signed, once per name", async () => {
    const s = new Social(undefined, () => T0);
    const a = await wallet();
    const b = await wallet();
    await s.setName(a.address, "Sharp_Sam", T0, await a.sign(signedText.name(a.address, "Sharp_Sam", T0)));
    expect(s.nameOf(a.address)).toBe("Sharp_Sam");
    expect(s.addressOf("sharp_sam")).toBe(a.address);
    // Someone else can't take it, in any case.
    await expect(s.setName(b.address, "SHARP_SAM", T0, await b.sign(signedText.name(b.address, "SHARP_SAM", T0)))).rejects.toThrow(/taken/);
    // The owner can rename.
    await s.setName(a.address, "Sam2", T0, await a.sign(signedText.name(a.address, "Sam2", T0)));
    expect(s.nameOf(a.address)).toBe("Sam2");
    expect(s.addressOf("Sharp_Sam")).toBeNull();
  });

  it("refuses bad names, old or forged signatures", async () => {
    const s = new Social(undefined, () => T0);
    const a = await wallet();
    const b = await wallet();
    await expect(s.setName(a.address, "x", T0, await a.sign(signedText.name(a.address, "x", T0)))).rejects.toThrow(/3 to 20/);
    await expect(s.setName(a.address, "has space", T0, "")).rejects.toThrow(/3 to 20/);
    const old = T0 - 3600;
    await expect(s.setName(a.address, "Late", old, await a.sign(signedText.name(a.address, "Late", old)))).rejects.toThrow(/expired/);
    // b signs a claim on a's address.
    await expect(s.setName(a.address, "Thief", T0, await b.sign(signedText.name(a.address, "Thief", T0)))).rejects.toThrow(/doesn't match/);
    // A signature for one name can't be replayed for another.
    const sig = await a.sign(signedText.name(a.address, "One", T0));
    await expect(s.setName(a.address, "Two", T0, sig)).rejects.toThrow(/doesn't match/);
    expect(s.nameOf(a.address)).toBeNull();
  });

  it("takes each signed message once", async () => {
    const s = new Social(undefined, () => T0);
    const a = await wallet();
    const first = await a.sign(signedText.name(a.address, "First", T0));
    await s.setName(a.address, "First", T0, first);
    await s.setName(a.address, "Second", T0, await a.sign(signedText.name(a.address, "Second", T0)));
    // Replaying the first message can't roll the rename back.
    await expect(s.setName(a.address, "First", T0, first)).rejects.toThrow(/already used/);
    expect(s.nameOf(a.address)).toBe("Second");
  });
});

describe("groups", () => {
  it("creates, joins and leaves with signed requests, and survives a restart", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "ordo-social-")), "social.json");
    const s = new Social(file, () => T0);
    const a = await wallet();
    const b = await wallet();
    const g = await s.createGroup(a.address, "Sunday crew", T0, await a.sign(signedText.createGroup(a.address, "Sunday crew", T0)));
    expect(g.members).toEqual([a.address]);
    const signedJoin = await b.sign(signedText.joinGroup(b.address, g.id, T0));
    await s.joinGroup(b.address, g.id, T0, signedJoin);
    // Joining twice is harmless; the same signed request can't be sent twice.
    await s.joinGroup(b.address, g.id, T0 + 1, await b.sign(signedText.joinGroup(b.address, g.id, T0 + 1)));
    await expect(s.joinGroup(b.address, g.id, T0, signedJoin)).rejects.toThrow(/already used/);
    expect(s.group(g.id)!.members).toEqual([a.address, b.address]);
    // A join signed for another group doesn't work here.
    await expect(s.joinGroup(b.address, g.id, T0, await b.sign(signedText.joinGroup(b.address, "other", T0)))).rejects.toThrow(/doesn't match/);
    await expect(s.joinGroup(b.address, "nope", T0, "")).rejects.toThrow(/No group/);

    const again = new Social(file, () => T0);
    expect(again.group(g.id)!.name).toBe("Sunday crew");
    await again.leaveGroup(b.address, g.id, T0, await b.sign(signedText.leaveGroup(b.address, g.id, T0)));
    expect(again.group(g.id)!.members).toEqual([a.address]);
    expect(again.groupsOf(a.address).map((x) => x.id)).toEqual([g.id]);
  });
});

describe("bettor records", () => {
  const owner = "Owner11111111111111111111111111111111111111";
  function book(store: Store, position: string, cluster: string, states: number[], shares: bigint, spent: bigint, claimed = 0n) {
    const p: PositionBook = { cluster, owner, position, set: OutcomeSet.fromStates(states).toHex(), shares, spent, claimed };
    store.positions.set(position, p);
    store.trades.push({ sig: `sig-${position}`, slot: 1, time: T0, cluster, owner, position, set: p.set, shares: String(shares), cost: String(spent), fee: "0", integrator: null, priceBefore: 0.5, b: "1" });
  }
  function cluster(store: Store, addr: string, status: "open" | "closed" | "settled" | "voided", realized: number | null = null) {
    store.clusters.set(addr, { trades: 1, volume: 0n, fees: 0n, protocolFees: 0n, integratorFees: 0n, traders: new Set([owner]), lpDeposits: new Map(), lpWithdrawn: new Map(), status, realizedState: realized, hedges: { count: 0, spent: 0n, redeemed: 0n, held: new Map() } });
  }

  it("scores each bet from the pool's result and links its transactions", () => {
    const store = new Store();
    cluster(store, "S", "settled", 1);
    cluster(store, "O", "open");
    cluster(store, "V", "voided");
    cluster(store, "C", "closed");
    book(store, "won", "S", [1, 3], 10_000_000n, 4_000_000n); // owed, not yet claimed
    book(store, "claimed", "S", [1], 5_000_000n, 2_000_000n, 5_000_000n);
    book(store, "lost", "S", [0], 8_000_000n, 3_000_000n);
    book(store, "cashed", "S", [2], 0n, -500_000n); // sold back for a profit
    book(store, "open", "O", [0], 6_000_000n, 3_000_000n);
    book(store, "void", "V", [0], 6_000_000n, 3_000_000n, 3_000_000n);
    book(store, "wait", "C", [0], 6_000_000n, 3_000_000n);
    const r = bettorRecord(store, owner, (p) => (p.position === "open" ? 3_500_000n : 0n));
    const by = Object.fromEntries(r.bets.map((b) => [b.position, b]));
    expect(by.won).toMatchObject({ result: "won", value: 10_000_000n, pnl: 6_000_000n, sigs: ["sig-won"] });
    expect(by.claimed).toMatchObject({ result: "won", value: 5_000_000n, pnl: 3_000_000n });
    expect(by.lost).toMatchObject({ result: "lost", value: 0n, pnl: -3_000_000n });
    expect(by.cashed).toMatchObject({ result: "cashed", pnl: 500_000n });
    expect(by.open).toMatchObject({ result: "open", value: 3_500_000n });
    expect(by.void).toMatchObject({ result: "void", pnl: 0n });
    expect(by.wait).toMatchObject({ result: "pending", pnl: 0n });
    expect(r.totals).toMatchObject({ bets: 7, open: 2, won: 2, lost: 1 });
    // Settled stake: 4 + 2 + 3 (the cash-out netted below zero adds nothing); P&L 6 + 3 - 3 + 0.5.
    expect(r.totals.settledStake).toBe(9_000_000n);
    expect(r.totals.settledPnl).toBe(6_500_000n);
    expect(r.totals.roiBps).toBe(7222);
    expect(r.totals.winRate).toBeCloseTo(2 / 3);
  });

  it("counts bets copied from this bettor's slips and what they earned", () => {
    const store = new Store();
    cluster(store, "S", "open");
    book(store, "mine", "S", [1], 1_000_000n, 500_000n);
    const copy = (sig: string, by: string, fee: string | undefined) =>
      store.trades.push({ sig, slot: 1, time: T0, cluster: "S", owner: by, position: sig, set: "00", shares: "1", cost: "1", fee: "1", integrator: owner, feeIntegrator: fee, priceBefore: 0.5, b: "1" });
    copy("c1", "Fan1", "1200");
    copy("c2", "Fan1", "800");
    copy("c3", "Fan2", undefined); // from a snapshot written before fees were kept per trade
    const r = bettorRecord(store, owner, () => 0n);
    expect(r.copies).toEqual({ trades: 3, copiers: 2, earned: 2000n });
    expect(r.bets).toHaveLength(1);
  });
});

describe("game names for records", () => {
  it("keeps a pool's name and labels after it leaves the market list", () => {
    const file = join(mkdtempSync(join(tmpdir(), "ordo-games-")), "social.json");
    const s = new Social(file);
    s.rememberGames([{ address: "P1", name: "Philadelphia vs Atlanta", category: "NBA", legs: [{ label: "Philadelphia win" }, { label: "Over 226.5 points" }] }]);
    s.rememberGames([]);
    const again = new Social(file);
    expect(again.gamesFor(["P1", "P2"])).toEqual({ P1: { name: "Philadelphia vs Atlanta", category: "NBA", legs: ["Philadelphia win", "Over 226.5 points"] } });
  });
});
