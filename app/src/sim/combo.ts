import { actionUrl, OutcomeSet, parseActionUrl, sharePageUrl, type ComboLink } from "@predictorial/sdk";
import { BLINKS_URL } from "../config";
import type { Address, LegInfo } from "./engine";

export type Pick = "yes" | "no" | null;

export interface Selection {
  picks: Pick[];
  /** A set that is not a plain AND of legs, e.g. imported from a link. */
  custom?: OutcomeSet;
}

export const SHARE_BASE = BLINKS_URL;

export function emptySelection(numLegs: number): Selection {
  return { picks: new Array<Pick>(numLegs).fill(null) };
}

export function selectionSet(sel: Selection, numLegs: number, valid: OutcomeSet): OutcomeSet {
  if (sel.custom) return sel.custom.and(valid);
  const conds: Record<number, boolean> = {};
  sel.picks.forEach((p, i) => {
    if (p) conds[i] = p === "yes";
  });
  return OutcomeSet.combo(numLegs, conds, valid);
}

export function hasPicks(sel: Selection): boolean {
  return !!sel.custom || sel.picks.some((p) => p !== null);
}

/** Recover leg picks from a set; falls back to a custom set when it is not a plain AND. */
export function selectionFromSet(set: OutcomeSet, numLegs: number, valid: OutcomeSet): Selection {
  const states = set.and(valid).states(1 << numLegs);
  const picks: Pick[] = Array.from({ length: numLegs }, (_, i) => {
    if (!states.length) return null;
    const bits = new Set(states.map((w) => (w >> i) & 1));
    return bits.size === 1 ? (bits.has(1) ? "yes" : "no") : null;
  });
  const sel: Selection = { picks };
  if (selectionSet(sel, numLegs, valid).equals(set.and(valid))) return sel;
  return { picks: new Array<Pick>(numLegs).fill(null), custom: set.and(valid) };
}

export function selectionForState(state: number, numLegs: number): Selection {
  return { picks: Array.from({ length: numLegs }, (_, i) => (((state >> i) & 1) === 1 ? "yes" : "no")) };
}

/** Naive price if the legs were independent: product of the picked marginals. */
export function naivePrice(sel: Selection, marginals: number[]): number | null {
  if (sel.custom || !hasPicks(sel)) return null;
  return sel.picks.reduce((acc, p, i) => (p === null ? acc : acc * (p === "yes" ? marginals[i] : 1 - marginals[i])), 1);
}

export function stateLabel(w: number, legs: LegInfo[]): string {
  return legs.map((l, i) => (((w >> i) & 1) === 1 ? l.yesLabel : l.noLabel)).join(" · ");
}

export function selectionLabel(sel: Selection, legs: LegInfo[], set: OutcomeSet, valid: OutcomeSet): string {
  if (!hasPicks(sel)) return "Pick at least one leg";
  if (sel.custom) {
    const d = set.describe(
      legs.map((l) => l.name),
      valid,
    );
    return d;
  }
  return sel.picks
    .map((p, i) => (p === null ? null : p === "yes" ? legs[i].yesLabel : legs[i].noLabel))
    .filter(Boolean)
    .join(" + ");
}

export function shareLinks(cluster: Address, set: OutcomeSet, amount?: number, ref?: Address) {
  const link: ComboLink = { cluster, set, ...(amount && amount > 0 ? { amount: Math.round(amount) } : {}), ...(ref ? { ref } : {}) };
  return { action: actionUrl(SHARE_BASE, link), blink: sharePageUrl(SHARE_BASE, link) };
}

/** Parse a pasted link: an action URL, a solana-action: URI or a dial.to link. */
export function parseComboLink(text: string): ComboLink {
  return parseActionUrl(text.trim());
}
