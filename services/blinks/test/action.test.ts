import { describe, expect, it } from "vitest";
import { address, getBase64Encoder, getTransactionDecoder, getCompiledTransactionMessageDecoder, type Blockhash } from "@solana/kit";
import { decodeCluster, OutcomeSet, PROGRAM_ID, type Config } from "@predictorial/sdk";
import fixture from "../../../sdk/test/fixtures/cluster.json";
import { buildBuy, describeAction, pickLabels } from "../src/action";
import { clip, comboCard, comboCardWide } from "../src/card";
import { svgToPng } from "../src/png";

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
    const info = { name: "Wolves vs Arsenal", category: "EPL", legs: ["Arsenal win", "Over 2.5 goals", "Both teams score", "Saka scores"].slice(0, cluster.numLegs) };
    const a = describeAction("https://combos.example", link, cluster, info, fixture.now, "https://app.example");
    expect(a.type).toBe("action");
    expect(a.title).toMatch(/\S/);
    expect(a.description).toContain("Wolves vs Arsenal");
    expect(a.icon).toBe(`https://combos.example/api/actions/combo/card.png?cluster=${fixture.cluster}&set=${fixture.trade.set}`);
    expect(a.links.actions).toHaveLength(5);
    expect(a.links.actions[4]).toMatchObject({ type: "external-link", href: `https://app.example/#/c/${fixture.cluster}/${fixture.trade.set}/10` });
    expect(a.links.actions[3].href).toContain("amount={amount}");
    expect(a.links.actions[0].href).toContain("amount=5");
    expect("disabled" in a).toBe(false);
    const late = describeAction("https://combos.example", link, cluster, info, cluster.closeTime);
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

describe("combo card", () => {
  it("names picks in words, negating NO legs", () => {
    const set = OutcomeSet.combo(cluster.numLegs, { 0: true, 1: false }, cluster.valid);
    const legs = ["Nashville win", "Over 5.5 goals", "Over 7.5 goals", "Nashville wins by over 1.5 goals"].slice(0, cluster.numLegs);
    expect(pickLabels(set, cluster, legs)).toEqual(["Nashville win", "Under 5.5 goals"]);
  });

  it("draws a square SVG with escaped text", () => {
    const svg = comboCard({ game: "Chicago <b> vs Nashville", category: "NHL", picks: ["A & B", "C"], odds: 4.123, chance: 0.2425, when: "Closes Sat 5 Dec" });
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 800 800"/);
    expect(svg).toContain("Chicago &lt;b&gt; vs Nashville");
    expect(svg).toContain("A &amp; B");
    expect(svg).toContain("4.12×");
    expect(svg).toContain("24% chance");
    expect(svg).toContain("2-PICK COMBO");
  });

  it("renders the link preview to a 1200x630 PNG", () => {
    const png = svgToPng(comboCardWide({ game: "Chelsea vs Liverpool", category: "Premier League", picks: ["Chelsea win", "Over 2.5 goals"], odds: 5.63, chance: 0.178, when: "Closes Sat 5 Dec" }), 1200);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });

  it("clips long lines on a word", () => {
    expect(clip("Los Angeles Lakers win by over 10.5 points tonight", 30)).toBe("Los Angeles Lakers win by…");
  });
});
