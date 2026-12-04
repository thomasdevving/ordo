import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
} from "@solana/kit";
import {
  actionUrl,
  comboCardUrl,
  ix,
  livePhase,
  noLabel,
  OutcomeSet,
  quoteTrade,
  setPrice,
  statePrices,
  TOKEN_PROGRAM_ID,
  USDC,
  type Cluster,
  type LiveMarket,
  type ComboLink,
  type Config,
} from "@predictorial/sdk";

export const ATA_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const enc = getAddressEncoder();

export async function usdcAccount(owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM_ID): Promise<Address> {
  const [ata] = await getProgramDerivedAddress({
    programAddress: ATA_PROGRAM_ID,
    seeds: [enc.encode(owner), enc.encode(tokenProgram), enc.encode(mint)],
  });
  return ata;
}

export const STAKES = [5, 10, 25];

function hrefFor(base: string, link: ComboLink, amount: string): string {
  const u = new URL(actionUrl(base, { ...link, amount: undefined }));
  // Kept unencoded so wallets can substitute the {amount} parameter.
  return `${u.toString()}&amount=${amount}`;
}

/** What the indexer knows about a pool, in words. */
export interface MarketInfo {
  name: string;
  category: string;
  legs: string[];
}

/** The picks a combo stands for, in words: ["Nashville win", "Under 5.5 goals"]. */
export function pickLabels(set: OutcomeSet, c: Cluster, legs: string[]): string[] {
  const picks = set.picks(c.numLegs, c.valid);
  if (!picks) return [set.describe(legs, c.valid)];
  return picks.flatMap((p, i) => (p === null ? [] : [p ? legs[i] : noLabel(legs[i])]));
}

export function closesAt(closeTime: number, now: number, liveUntil?: number): string {
  if (now >= closeTime && liveUntil !== undefined && now < liveUntil) return "Live · in play";
  if (now >= closeTime) return "Closed";
  const d = new Date(closeTime * 1000);
  return `Closes ${d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
}

/** Price of a combo: decimal odds and implied chance. */
export function comboPrice(c: Cluster, set: OutcomeSet): { p: number; odds: number | null } {
  const p = setPrice(statePrices(c.base, c.lean, c.valid), set);
  return { p, odds: p > 0 ? 1 / p : null };
}

/** A JSON string that is safe inside an inline <script>: no tag can close it early. */
export function scriptString(v: string): string {
  return JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Where the full app opens this combo in its bet slip. */
export function appComboUrl(app: string, link: ComboLink): string {
  // The sharer rides along, so a bet placed in the app credits them like the Blink does.
  const tail = link.ref ? `/${link.amount ?? 0}/${link.ref}` : link.amount ? `/${link.amount}` : "";
  return `${app.replace(/\/$/, "")}/#/c/${link.cluster}/${link.set.toHex()}${tail}`;
}

/** Solana Actions GET body for a combo link. */
export function describeAction(base: string, link: ComboLink, c: Cluster, info: MarketInfo, now: number, app?: string, live: LiveMarket | null = null) {
  const { p, odds } = comboPrice(c, link.set);
  const picks = pickLabels(link.set, c, info.legs);
  // A live pool without its live account can't be traded; treat it as closed.
  const phase = c.live && !live ? "ended" : livePhase(c, live, now);
  const closed =
    phase === "ended"
      ? "Betting on this combo has closed."
      : phase === "paused"
        ? "Live betting is paused for a moment. Try again in a few seconds."
        : phase === "stale"
          ? "Waiting for a fresh live price. Try again in a few seconds."
          : null;
  const kind = picks.length > 1 ? `${picks.length}-pick combo` : "Single";
  return {
    type: "action",
    icon: comboCardUrl(base, link),
    title: picks.join(" + "),
    description: `${info.name} · ${info.category}. ${kind} at ${odds ? odds.toFixed(2) + "×" : "-"} (${(p * 100).toFixed(1)}% chance). One pool prices every combination of these picks, so related picks are priced together instead of multiplied. Devnet beta, test USDC only.`,
    label: "Bet",
    ...(closed ? { disabled: true, error: { message: closed } } : {}),
    links: {
      actions: [
        ...STAKES.map((s) => ({ type: "transaction", label: `$${s}`, href: hrefFor(base, link, String(s)) })),
        {
          type: "transaction",
          label: "Bet",
          href: hrefFor(base, link, "{amount}"),
          parameters: [{ type: "number", name: "amount", label: "Stake in test USDC", required: true, min: 1 }],
        },
        ...(app ? [{ type: "external-link", label: "Open in app", href: appComboUrl(app, link) }] : []),
      ],
    },
  };
}

export interface BuildArgs {
  link: ComboLink;
  account: Address;
  cluster: Cluster;
  /** In-play account, for pools that went live. */
  live?: LiveMarket | null;
  clusterAddress: Address;
  config: Config;
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint };
  now: number;
  /** Integrator token account, only if it exists onchain. */
  integratorToken?: Address;
  slippageBps?: number;
}

/** Unsigned buy-by-amount transaction for the wallet to sign. */
export async function buildBuy(a: BuildArgs): Promise<{ transaction: string; message: string }> {
  const stake = a.link.amount ?? 10;
  if (!(stake >= 1)) throw new Error("stake must be at least 1 USDC");
  const quantity = BigInt(Math.round(stake * Number(USDC)));
  const q = quoteTrade(a.cluster, {
    set: a.link.set,
    side: "buy",
    quantity,
    byAmount: true,
    now: a.now,
    vaultFeeBps: a.config.vaultFeeBps,
    integratorShareBps: a.config.integratorShareBps,
    hasIntegrator: !!a.integratorToken,
    live: a.live ?? null,
  });
  if (!q.ok) throw new Error(q.reason ?? "cannot quote");
  const limit = (q.total * BigInt(10_000 + (a.slippageBps ?? 100))) / 10_000n;
  const trade = await ix.trade({
    trader: a.account,
    cluster: a.clusterAddress,
    set: a.link.set,
    side: "buy",
    // Buy the quoted shares so the limit caps their price.
    byAmount: false,
    quantity: q.shares,
    limit,
    traderToken: await usdcAccount(a.account, a.config.usdcMint),
    treasury: a.config.treasury,
    mint: a.config.usdcMint,
    integratorToken: a.integratorToken,
    live: a.cluster.live,
  });
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(a.account, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(a.blockhash, m),
    (m) => appendTransactionMessageInstructions([ix.setComputeUnitLimit(250_000), trade], m),
  );
  const shares = Number(q.shares) / Number(USDC);
  return {
    transaction: getBase64EncodedWireTransaction(compileTransaction(msg)),
    message: `${shares.toFixed(2)} shares for up to $${(Number(limit) / 1e6).toFixed(2)}; pays $${shares.toFixed(2)} if it lands.`,
  };
}

export function parseSet(hex: string | null): OutcomeSet {
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error("bad outcome set");
  return OutcomeSet.fromHex(hex);
}
