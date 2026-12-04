import { describe, expect, it } from "vitest";
import { AccountRole, generateKeyPairSigner } from "@solana/kit";
import {
  closeEncodedVaa,
  firstAfter,
  guardianSetAddress,
  initEncodedVaa,
  parseAccumulator,
  parsePriceMessage,
  planPost,
  postUpdate,
  RECEIVER_PROGRAM,
  updateFor,
  verifyEncodedVaa,
  WORMHOLE_PROGRAM,
  writeEncodedVaa,
} from "../src/pyth";

const SOL = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

function priceMessage(feed: string, price: bigint, publish: number, prev: number): Uint8Array {
  const m = Buffer.alloc(85);
  m[0] = 0;
  Buffer.from(feed, "hex").copy(m, 1);
  m.writeBigInt64BE(price, 33);
  m.writeBigUInt64BE(1_000n, 41);
  m.writeInt32BE(-8, 49);
  m.writeBigInt64BE(BigInt(publish), 53);
  m.writeBigInt64BE(BigInt(prev), 61);
  return m;
}

function accumulator(vaa: Uint8Array, updates: { message: Uint8Array; proof: Uint8Array[] }[]): Uint8Array {
  const parts: Buffer[] = [Buffer.from("504e4155", "hex"), Buffer.from([1, 0, 0, 0])];
  const len = Buffer.alloc(2);
  len.writeUInt16BE(vaa.length);
  parts.push(len, Buffer.from(vaa), Buffer.from([updates.length]));
  for (const u of updates) {
    const l = Buffer.alloc(2);
    l.writeUInt16BE(u.message.length);
    parts.push(l, Buffer.from(u.message), Buffer.from([u.proof.length]), ...u.proof.map((p) => Buffer.from(p)));
  }
  return Uint8Array.from(Buffer.concat(parts));
}

describe("Pyth updates", () => {
  const vaa = Uint8Array.from({ length: 900 }, (_, i) => i % 251);
  vaa[0] = 1;
  vaa.set([0, 0, 0, 4], 1); // guardian set 4
  const sol = { message: priceMessage(SOL, 12_345_000_000n, 1_798_779_600, 1_798_779_599), proof: [new Uint8Array(20).fill(7), new Uint8Array(20).fill(9)] };
  const btc = { message: priceMessage("e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", 1n, 5, 4), proof: [] };

  it("reads the VAA and every proven message from an accumulator update", () => {
    const acc = parseAccumulator(accumulator(vaa, [btc, sol]));
    expect(acc.vaa).toEqual(vaa);
    expect(acc.updates).toHaveLength(2);
    expect(acc.updates[1].proof).toEqual(sol.proof);
    const found = updateFor(acc, "0x" + SOL.toUpperCase())!;
    expect(found.price).toMatchObject({ feedId: SOL, price: 12_345_000_000n, expo: -8, publishTime: 1_798_779_600, prevPublishTime: 1_798_779_599 });
    expect(updateFor(acc, "00".repeat(32))).toBeNull();
  });

  it("refuses anything that isn't a whole accumulator update", () => {
    const good = accumulator(vaa, [sol]);
    expect(() => parseAccumulator(good.slice(0, good.length - 1))).toThrow();
    expect(() => parseAccumulator(Uint8Array.from([...good, 0]))).toThrow();
    const bad = good.slice();
    bad[0] = 0;
    expect(() => parseAccumulator(bad)).toThrow(/accumulator/);
    expect(() => parsePriceMessage(Uint8Array.of(1, ...new Uint8Array(84)))).toThrow(/price message/);
  });

  it("only takes the first update at or after settle time, within 15 minutes", () => {
    const t = 1_798_779_600;
    expect(firstAfter({ prevPublishTime: t - 1, publishTime: t }, t)).toBe(true);
    expect(firstAfter({ prevPublishTime: t - 3, publishTime: t + 2 }, t)).toBe(true);
    // A later update: its predecessor was already past settle time.
    expect(firstAfter({ prevPublishTime: t, publishTime: t + 1 }, t)).toBe(false);
    expect(firstAfter({ prevPublishTime: t - 2, publishTime: t - 1 }, t)).toBe(false);
    expect(firstAfter({ prevPublishTime: t - 1, publishTime: t + 901 }, t)).toBe(false);
  });
});

describe("Pyth instructions", () => {
  const hex = (b: ArrayLike<number> | undefined) => Buffer.from(Uint8Array.from(b!)).toString("hex");

  it("match the discriminators Pyth's pusher sends on devnet", async () => {
    const s = await generateKeyPairSigner();
    const v = await generateKeyPairSigner();
    expect(hex(initEncodedVaa(s, v.address).data)).toBe("d1c1ad195bcab5da");
    expect(hex(verifyEncodedVaa(s, v.address, v.address).data)).toBe("6738b1e5f0674449");
    expect(hex(closeEncodedVaa(s, v.address).data)).toBe("30ddaec6e7079826");
    expect(hex(writeEncodedVaa(s, v.address, 721, Uint8Array.of(1, 2)).data)).toBe("c7d06eb1964c762a" + "d1020000" + "02000000" + "0102");
  });

  it("posts with the receiver's account order and argument layout", async () => {
    const payer = await generateKeyPairSigner();
    const price = await generateKeyPairSigner();
    const vaa = await generateKeyPairSigner();
    const message = Uint8Array.of(9, 9, 9);
    const proof = [new Uint8Array(20).fill(1)];
    const ix = await postUpdate(payer, vaa.address, price, { message, proof }, 7);
    expect(ix.programAddress).toBe(RECEIVER_PROGRAM);
    expect(hex(ix.data)).toBe("855fcfaf0b4f762c" + "03000000" + "090909" + "01000000" + "01".repeat(20) + "07");
    const roles = ix.accounts!.map((a) => a.role);
    expect(ix.accounts![0].address).toBe(payer.address);
    expect(ix.accounts![1].address).toBe(vaa.address);
    expect(ix.accounts![4]).toMatchObject({ address: price.address, role: AccountRole.WRITABLE_SIGNER });
    expect(ix.accounts![6].address).toBe(payer.address);
    expect(roles).toEqual([AccountRole.WRITABLE_SIGNER, AccountRole.READONLY, AccountRole.READONLY, AccountRole.WRITABLE, AccountRole.WRITABLE_SIGNER, AccountRole.READONLY, AccountRole.READONLY_SIGNER]);
  });

  it("splits the VAA across two transactions and settles in the third", async () => {
    const payer = await generateKeyPairSigner();
    const vaa = new Uint8Array(900);
    vaa[4] = 4;
    const plan = await planPost(payer, vaa, { message: new Uint8Array(85), proof: [] }, 1n, async () => []);
    expect(plan.steps.map((s) => s.instructions.length)).toEqual([3, 2, 3]);
    const [, , first] = plan.steps[0].instructions;
    expect(first.data!.length).toBe(8 + 4 + 4 + 721);
    const [second, verify] = plan.steps[1].instructions;
    expect(second.data!.length).toBe(8 + 4 + 4 + 179);
    expect(verify.accounts![2].address).toBe(await guardianSetAddress(vaa));
    expect(plan.steps.every((s) => s.instructions.every((i) => [WORMHOLE_PROGRAM, RECEIVER_PROGRAM, "11111111111111111111111111111111"].includes(i.programAddress)))).toBe(true);
    expect(plan.reclaim).toBeNull();
  });
});
