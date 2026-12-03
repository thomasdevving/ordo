import { describe, expect, it } from "vitest";
import { address, getBase64Encoder, getTransactionDecoder, getCompiledTransactionMessageDecoder, type Blockhash } from "@solana/kit";
import { decodeCluster, OutcomeSet, PROGRAM_ID, type Config } from "@predictorial/sdk";
import fixture from "../../../sdk/test/fixtures/cluster.json";
import { buildBuy, describeAction } from "../src/action";

const cluster = decodeCluster(Uint8Array.from(Buffer.from(fixture.clusterData, "base64")));
const link = { cluster: address(fixture.cluster), set: OutcomeSet.fromHex(fixture.trade.set), amount: 10 };
const config: Config = {
  admin: address(fixture.creator),
  treasury: address(fixture.creator),
  usdcMint: cluster.mint,
  ledgerProgram: PROGRAM_ID,
  vaultFeeBps: 8000,
  integratorShareBps: 5000,
};

describe("combo blink", () => {
  it("describes the combo with stake buttons and a custom amount", () => {
    const a = describeAction("https://combos.example", link, cluster, ["Arsenal win", "Over 2.5"], fixture.now);
    expect(a.type).toBe("action");
    expect(a.title).toBe("Arsenal win");
    expect(a.links.actions).toHaveLength(4);
    expect(a.links.actions[3].href).toContain("amount={amount}");
    expect(a.links.actions[0].href).toContain("amount=5");
    expect("disabled" in a).toBe(false);
    const late = describeAction("https://combos.example", link, cluster, ["A", "B"], cluster.closeTime);
    expect("disabled" in late && late.disabled).toBe(true);
  });

  it("builds an unsigned trade the wallet pays for", async () => {
    const out = await buildBuy({
      link,
      account: address(fixture.owner),
      cluster,
      clusterAddress: address(fixture.cluster),
      config,
      blockhash: { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 1n },
      now: fixture.now,
    });
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(out.transaction));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    expect(msg.staticAccounts[0]).toBe(fixture.owner);
    expect(msg.staticAccounts).toContain(PROGRAM_ID);
    expect(out.message).toMatch(/shares for up to \$10\.\d\d/);
  });
});
