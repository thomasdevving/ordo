/**
 * Public bettor records, usernames and groups, read from the indexer.
 *
 * Records are built from onchain trades, so nobody can edit them. Names and
 * groups are the only things a wallet writes, and only with a signed message
 * the indexer checks; the texts below must match the indexer's exactly.
 */
import { useCallback, useEffect, useState } from "react";
import { INDEXER_URL } from "../config";

export type BetResult = "open" | "pending" | "won" | "lost" | "cashed" | "void";

export interface BetRecord {
  position: string;
  cluster: string;
  set: string;
  result: BetResult;
  staked: bigint;
  value: bigint;
  pnl: bigint;
  shares: bigint;
  firstAt: number;
  lastAt: number;
  sigs: string[];
}

export interface RecordTotals {
  bets: number;
  open: number;
  won: number;
  lost: number;
  settledStake: bigint;
  settledPnl: bigint;
  pnl: bigint;
  roiBps: number | null;
  winRate: number | null;
}

/** A game's name and leg labels, as the indexer remembers them after the game leaves the board. */
export interface GameInfo {
  name: string;
  category: string;
  legs: string[];
}

export interface Bettor {
  games: Record<string, GameInfo>;
  owner: string;
  name: string | null;
  bets: BetRecord[];
  totals: RecordTotals;
  copies: { trades: number; copiers: number; earned: bigint };
  groups: { id: string; name: string }[];
}

export interface BettorSummary {
  owner: string;
  name: string | null;
  totals: RecordTotals;
}

export interface GroupView {
  id: string;
  name: string;
  owner: string;
  createdAt: number;
  members: BettorSummary[];
}

export const NAME_RULE = /^[A-Za-z0-9_]{3,20}$/;

/** The exact text a wallet signs for each action. */
export const signedText = {
  name: (address: string, name: string, at: number) => `Ordo username\nName: ${name}\nWallet: ${address}\nTime: ${at}`,
  createGroup: (address: string, name: string, at: number) => `Ordo group: create\nName: ${name}\nWallet: ${address}\nTime: ${at}`,
  joinGroup: (address: string, id: string, at: number) => `Ordo group: join\nGroup: ${id}\nWallet: ${address}\nTime: ${at}`,
  leaveGroup: (address: string, id: string, at: number) => `Ordo group: leave\nGroup: ${id}\nWallet: ${address}\nTime: ${at}`,
};

const big = (v: unknown) => BigInt((v as string | number | undefined) ?? 0);

function totals(t: Record<string, unknown>): RecordTotals {
  return {
    bets: Number(t.bets ?? 0),
    open: Number(t.open ?? 0),
    won: Number(t.won ?? 0),
    lost: Number(t.lost ?? 0),
    settledStake: big(t.settledStake),
    settledPnl: big(t.settledPnl),
    pnl: big(t.pnl),
    roiBps: t.roiBps === null || t.roiBps === undefined ? null : Number(t.roiBps),
    winRate: t.winRate === null || t.winRate === undefined ? null : Number(t.winRate),
  };
}

function summary(r: Record<string, unknown>): BettorSummary {
  return { owner: String(r.owner), name: (r.name as string | null) ?? null, totals: totals((r.totals ?? {}) as Record<string, unknown>) };
}

export function parseBettor(r: Record<string, unknown>): Bettor {
  const copies = (r.copies ?? {}) as Record<string, unknown>;
  return {
    ...summary(r),
    bets: ((r.bets ?? []) as Record<string, unknown>[]).map((b) => ({
      position: String(b.position),
      cluster: String(b.cluster),
      set: String(b.set),
      result: b.result as BetResult,
      staked: big(b.staked),
      value: big(b.value),
      pnl: big(b.pnl),
      shares: big(b.shares),
      firstAt: Number(b.firstAt ?? 0),
      lastAt: Number(b.lastAt ?? 0),
      sigs: (b.sigs ?? []) as string[],
    })),
    copies: { trades: Number(copies.trades ?? 0), copiers: Number(copies.copiers ?? 0), earned: big(copies.earned) },
    groups: (r.groups ?? []) as Bettor["groups"],
    games: (r.games ?? {}) as Bettor["games"],
  };
}

async function get<T>(path: string): Promise<T> {
  const r = await fetch(INDEXER_URL + path);
  if (r.status === 404) throw new Error("Not found");
  if (!r.ok) throw new Error(`The record server answered ${r.status}. Try again in a moment.`);
  return (await r.json()) as T;
}

export const fetchBettor = async (address: string) => parseBettor(await get<Record<string, unknown>>(`/bettors/${address}`));
export const fetchLeaderboard = async () => (await get<Record<string, unknown>[]>("/leaderboard")).map(summary);
export async function fetchGroup(id: string): Promise<GroupView | null> {
  const g = await get<Record<string, unknown> | null>(`/groups/${id}`);
  if (!g) return null;
  return { id: String(g.id), name: String(g.name), owner: String(g.owner), createdAt: Number(g.createdAt), members: ((g.members ?? []) as Record<string, unknown>[]).map(summary) };
}

/** A wallet's signMessage, as the app's components hand it over. */
export type SignText = (text: string) => Promise<Uint8Array>;

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** Sign one of the texts above and send it; returns the indexer's answer or throws its message. */
export async function signedPost<T>(path: string, body: Record<string, unknown>, text: string, at: number, sign: SignText): Promise<T> {
  const signature = toBase64(await sign(text));
  const r = await fetch(INDEXER_URL + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, at, signature }),
  });
  const out = (await r.json().catch(() => ({}))) as { error?: string } & T;
  if (!r.ok) throw new Error(out.error ?? `The record server answered ${r.status}.`);
  return out;
}

export const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function saveName(address: string, name: string, sign: SignText) {
  const at = nowSeconds();
  return signedPost<{ address: string; name: string }>("/names", { address, name }, signedText.name(address, name, at), at, sign);
}

export async function createGroup(address: string, name: string, sign: SignText) {
  const at = nowSeconds();
  return signedPost<{ id: string; name: string }>("/groups", { address, name }, signedText.createGroup(address, name, at), at, sign);
}

export async function joinGroup(address: string, id: string, sign: SignText) {
  const at = nowSeconds();
  return signedPost<unknown>(`/groups/${id}/join`, { address }, signedText.joinGroup(address, id, at), at, sign);
}

export async function leaveGroup(address: string, id: string, sign: SignText) {
  const at = nowSeconds();
  return signedPost<unknown>(`/groups/${id}/leave`, { address }, signedText.leaveGroup(address, id, at), at, sign);
}

// ---- usernames, shared across the app ---------------------------------------------

const names = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();
const nameListeners = new Set<() => void>();

export function rememberName(address: string, name: string | null) {
  names.set(address, name);
  nameListeners.forEach((fn) => fn());
}

function loadName(address: string): Promise<string | null> {
  let p = pending.get(address);
  if (!p) {
    p = get<{ name: string | null }>(`/names/${address}`)
      .then((r) => {
        rememberName(address, r.name ?? null);
        return r.name ?? null;
      })
      .catch(() => {
        pending.delete(address);
        return null;
      });
    pending.set(address, p);
  }
  return p;
}

/** A wallet's username: undefined while loading, null when it has none. */
export function useName(address: string | null | undefined): string | null | undefined {
  const read = useCallback(() => (address ? names.get(address) : null), [address]);
  const [name, setName] = useState(read);
  useEffect(() => {
    setName(read());
    const on = () => setName(read());
    nameListeners.add(on);
    if (address && !names.has(address)) void loadName(address);
    return () => void nameListeners.delete(on);
  }, [address, read]);
  return name;
}

// ---- the optional first-connect prompt ------------------------------------------

const SKIP_KEY = (address: string) => `ordo.name-prompt.${address}`;

/** Whether this wallet already saw (and closed) the username prompt on this device. */
export function promptSeen(address: string): boolean {
  try {
    return window.localStorage.getItem(SKIP_KEY(address)) !== null;
  } catch {
    return false;
  }
}

export function markPromptSeen(address: string) {
  try {
    window.localStorage.setItem(SKIP_KEY(address), "1");
  } catch {
    /* shown again next visit; harmless */
  }
}
