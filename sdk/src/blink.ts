import { isAddress, type Address } from "@solana/kit";
import { OutcomeSet } from "./outcome";

/** A shareable combo: which cluster, which outcome set, and a suggested stake. */
export interface ComboLink {
  cluster: Address;
  set: OutcomeSet;
  /** Suggested stake in whole USDC. */
  amount?: number;
  /** Who shared it; routed trades pay this integrator. */
  ref?: Address;
}

/** URL of the Solana Action that buys this combo. */
export function actionUrl(base: string, link: ComboLink): string {
  // Keep any path on the base, e.g. https://host/app -> https://host/app/api/actions/combo.
  const u = new URL("api/actions/combo", base.endsWith("/") ? base : base + "/");
  u.searchParams.set("cluster", link.cluster);
  u.searchParams.set("set", link.set.toHex());
  if (link.amount) u.searchParams.set("amount", String(link.amount));
  if (link.ref) u.searchParams.set("ref", link.ref);
  return u.toString();
}

/** dial.to style interstitial that renders the Blink on X and elsewhere. */
export function blinkUrl(base: string, link: ComboLink, cluster: "devnet" | "mainnet" = "devnet"): string {
  return `https://dial.to/?action=${encodeURIComponent("solana-action:" + actionUrl(base, link))}&cluster=${cluster}`;
}

/** Preview image of a combo, served next to the action: a square PNG, or the 1200×630 link preview. */
export function comboCardUrl(base: string, link: Pick<ComboLink, "cluster" | "set">, kind: "card" | "og" = "card"): string {
  const u = new URL(`api/actions/combo/${kind}.png`, base.endsWith("/") ? base : base + "/");
  u.searchParams.set("cluster", link.cluster);
  u.searchParams.set("set", link.set.toHex());
  return u.toString();
}

/**
 * The link people share: a page on the Actions server that Blink-aware wallets
 * unfurl into the Blink (via its actions.json), that X and chat apps preview
 * with the combo card, and that sends everyone else to the app.
 */
export function sharePageUrl(base: string, link: ComboLink): string {
  const u = new URL("combo", base.endsWith("/") ? base : base + "/");
  u.searchParams.set("cluster", link.cluster);
  u.searchParams.set("set", link.set.toHex());
  if (link.amount) u.searchParams.set("amount", String(link.amount));
  if (link.ref) u.searchParams.set("ref", link.ref);
  return u.toString();
}

/** Reads an action URL, a `solana-action:` link, a dial.to link or a share page link. */
export function parseActionUrl(url: string): ComboLink {
  let u = new URL(url.replace(/^solana-action:/, ""));
  const inner = u.searchParams.get("action");
  // dial.to links carry the action in ?action= (and their own ?cluster=devnet).
  if (inner && !u.searchParams.get("set")) u = new URL(inner.replace(/^solana-action:/, ""));
  const cluster = u.searchParams.get("cluster");
  const set = u.searchParams.get("set");
  if (!cluster || !isAddress(cluster) || !set || !/^[0-9a-f]{64}$/i.test(set)) throw new Error("not a combo action url");
  const amount = u.searchParams.get("amount");
  // A referrer that isn't a real address is dropped, never echoed into a page or URL.
  const raw = u.searchParams.get("ref");
  const ref = raw && isAddress(raw) ? raw : null;
  return {
    cluster: cluster as Address,
    set: OutcomeSet.fromHex(set),
    ...(amount ? { amount: Number(amount) } : {}),
    ...(ref ? { ref: ref as Address } : {}),
  };
}
