import type { Address } from "@solana/kit";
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
  const u = new URL("/api/actions/combo", base);
  u.searchParams.set("cluster", link.cluster);
  u.searchParams.set("set", link.set.toHex());
  if (link.amount) u.searchParams.set("amount", String(link.amount));
  if (link.ref) u.searchParams.set("ref", link.ref);
  return u.toString();
}

/** dial.to style interstitial that renders the Blink on X and elsewhere. */
export function blinkUrl(base: string, link: ComboLink): string {
  return `https://dial.to/?action=${encodeURIComponent("solana-action:" + actionUrl(base, link))}`;
}

export function parseActionUrl(url: string): ComboLink {
  const u = new URL(url.replace(/^solana-action:/, ""));
  const cluster = u.searchParams.get("cluster");
  const set = u.searchParams.get("set");
  if (!cluster || !set || set.length !== 64) throw new Error("not a combo action url");
  const amount = u.searchParams.get("amount");
  const ref = u.searchParams.get("ref");
  return {
    cluster: cluster as Address,
    set: OutcomeSet.fromHex(set),
    ...(amount ? { amount: Number(amount) } : {}),
    ...(ref ? { ref: ref as Address } : {}),
  };
}
