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

describe("live combo blink", async () => {
  const { decodeLiveMarket, liveAddress } = await import("@predictorial/sdk");
  const { closesAt } = await import("../src/action");
  const liveFx = (await import("../../../sdk/test/fixtures/live.json")).default;
  const lc = decodeCluster(Uint8Array.from(Buffer.from(liveFx.clusterData, "base64")));
  const live = decodeLiveMarket(Uint8Array.from(Buffer.from(liveFx.liveData, "base64")));
  const llink = { cluster: address(liveFx.cluster), set: OutcomeSet.fromHex(liveFx.trade.set), amount: 10 };
  const info = { name: "Game", category: "NBA", legs: Array.from({ length: lc.numLegs }, (_, i) => `Leg ${i}`) };
  const K = liveFx.kickoff;
  const disabled = (now: number, l: typeof live | null) => {
    const a = describeAction("https://combos.example", llink, lc, info, now, undefined, l);
    return "disabled" in a ? (a.error?.message ?? "") : null;
  };

  it("stays open in play while the price is fresh, and says why when not", () => {
    expect(disabled(K + 610, live)).toBeNull();
    expect(disabled(K + 610, { ...live, suspended: true })).toMatch(/paused/);
    expect(disabled(K + 640, live)).toMatch(/fresh/);
    expect(disabled(K + 3 * 3600, live)).toMatch(/closed/);
    // Without the live account the trade would fail, so the blink is closed.
    expect(disabled(K - 60, null)).toMatch(/closed/);
    expect(closesAt(K, K + 600, live.liveUntil)).toBe("Live · in play");
    expect(closesAt(K, K + 3 * 3600, live.liveUntil)).toBe("Closed");
  });

  it("builds an in-play trade with the live account", async () => {
    const out = await buildBuy({
      link: llink,
      account: address(fixture.owner),
      cluster: lc,
      live,
      clusterAddress: address(liveFx.cluster),
      config: { ...config, usdcMint: lc.mint },
      blockhash: { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 1n },
      now: K + 610,
    });
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(out.transaction));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    expect(msg.staticAccounts).toContain(await liveAddress(address(liveFx.cluster)));
    await expect(buildBuy({ link: llink, account: address(fixture.owner), cluster: lc, live: { ...live, suspended: true }, clusterAddress: address(liveFx.cluster), config, blockhash: { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 1n }, now: K + 610 })).rejects.toThrow(/paused/);
  });
});

describe("share page safety", () => {
  it("keeps a hostile ref out of the page", async () => {
    const { parseActionUrl } = await import("@predictorial/sdk");
    const link = parseActionUrl(`https://x.test/combo?cluster=${"1".repeat(32)}&set=${"0".repeat(63)}1&ref=%3C/script%3E%3Cscript%3Ealert(1)%3C/script%3E`);
    expect(link.ref).toBeUndefined();
    expect(() => parseActionUrl(`https://x.test/combo?cluster=%3Cx%3E&set=${"0".repeat(64)}`)).toThrow();
  });

  it("escapes anything that could close the script tag", async () => {
    const { scriptString } = await import("../src/action");
    const out = scriptString("https://a.test/#/c/x</script><script>alert(1)</script>\u2028");
    expect(out).not.toMatch(/[<>\u2028]/);
    expect(JSON.parse(out)).toBe("https://a.test/#/c/x</script><script>alert(1)</script>\u2028");
  });
});
