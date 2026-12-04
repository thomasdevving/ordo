// Public bettor records, usernames and friend groups.
//
// Records come straight from the program's own events (every bet links to its
// transactions), so nobody can edit their history. Usernames and group
// membership are claimed by signing a short message with the wallet; the
// indexer checks the signature before storing anything.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { getPublicKeyFromAddress, isAddress, verifySignature, type Address, type SignatureBytes } from "@solana/kit";
import { OutcomeSet } from "@predictorial/sdk";
import type { PositionBook, Store } from "./store";

export type BetResult = "open" | "pending" | "won" | "lost" | "cashed" | "void";

export interface BetRecord {
  position: string;
  cluster: string;
  set: string;
  result: BetResult;
  /** Net USDC put in (buys and fees, minus anything sold back). */
  staked: bigint;
  /** Paid out or owed (settled), refunded (void), or worth now (open). */
  value: bigint;
  pnl: bigint;
  shares: bigint;
  firstAt: number;
  lastAt: number;
  /** Every transaction that touched this bet, oldest first. */
  sigs: string[];
}

export interface RecordTotals {
  bets: number;
  open: number;
  won: number;
  lost: number;
  /** Staked on bets that have a result. */
  settledStake: bigint;
  /** P&L on bets that have a result. */
  settledPnl: bigint;
  /** P&L including open bets at their cash-out value. */
  pnl: bigint;
  /** Settled P&L over settled stake, in basis points. */
  roiBps: number | null;
  winRate: number | null;
}

/** A bettor's bets and totals, from the indexer's event store. */
export function bettorRecord(store: Store, owner: string, mark: (p: PositionBook) => bigint) {
  const tradesBy = new Map<string, { sig: string; time: number }[]>();
  for (const t of store.trades) {
    if (t.owner !== owner) continue;
    const list = tradesBy.get(t.position) ?? [];
    if (!list.some((x) => x.sig === t.sig)) list.push({ sig: t.sig, time: t.time });
    tradesBy.set(t.position, list);
  }
  const bets: BetRecord[] = [];
  for (const p of store.positions.values()) {
    if (p.owner !== owner) continue;
    const c = store.clusters.get(p.cluster);
    const trades = tradesBy.get(p.position) ?? [];
    const staked = p.spent;
    let result: BetResult;
    let value: bigint;
    if (p.shares === 0n) {
      // Sold back before the result: what came back is already netted out of `spent`.
      result = "cashed";
      value = 0n;
    } else if (!c || c.status === "open" || c.status === "funding") {
      result = "open";
      value = mark(p);
    } else if (c.status === "closed") {
      // Waiting for the result: count it at cost until it lands.
      result = "pending";
      value = staked > 0n ? staked : 0n;
    } else if (c.status === "voided") {
      result = "void";
      value = p.claimed > 0n ? p.claimed : staked > 0n ? staked : 0n;
    } else {
      const hit = c.realizedState !== null && OutcomeSet.fromHex(p.set).contains(c.realizedState);
      result = hit ? "won" : "lost";
      value = p.claimed > 0n ? p.claimed : hit ? p.shares : 0n;
    }
    bets.push({
      position: p.position,
      cluster: p.cluster,
      set: p.set,
      result,
      staked,
      value,
      pnl: value - staked,
      shares: p.shares,
      firstAt: trades[0]?.time ?? 0,
      lastAt: trades.at(-1)?.time ?? 0,
      sigs: trades.map((t) => t.sig),
    });
  }
  bets.sort((a, b) => b.lastAt - a.lastAt);
  return { owner, bets, totals: totalsOf(bets), copies: copiesOf(store, owner) };
}

/** Bets other wallets placed from this bettor's shared slips, and the fees that earned them. */
export function copiesOf(store: Store, owner: string): { trades: number; copiers: number; earned: bigint } {
  let trades = 0;
  let earned = 0n;
  const copiers = new Set<string>();
  for (const t of store.trades) {
    if (t.integrator !== owner || t.owner === owner) continue;
    trades++;
    copiers.add(t.owner);
    earned += BigInt(t.feeIntegrator ?? "0");
  }
  return { trades, copiers: copiers.size, earned };
}

export function totalsOf(bets: BetRecord[]): RecordTotals {
  let settledStake = 0n;
  let settledPnl = 0n;
  let pnl = 0n;
  let won = 0;
  let lost = 0;
  let open = 0;
  for (const b of bets) {
    pnl += b.pnl;
    if (b.result === "open" || b.result === "pending") {
      open++;
      continue;
    }
    if (b.result === "void") continue;
    settledStake += b.staked > 0n ? b.staked : 0n;
    settledPnl += b.pnl;
    if (b.result === "won") won++;
    else if (b.result === "lost") lost++;
  }
  return {
    bets: bets.length,
    open,
    won,
    lost,
    settledStake,
    settledPnl,
    pnl,
    roiBps: settledStake > 0n ? Number((settledPnl * 10_000n) / settledStake) : null,
    winRate: won + lost > 0 ? won / (won + lost) : null,
  };
}

// ---- names and groups -----------------------------------------------------------

export const NAME_RULE = /^[A-Za-z0-9_]{3,20}$/;
const GROUP_NAME_RULE = /^[\p{L}\p{N} _'!&.-]{3,32}$/u;
/** A signed request is only good for this long. */
export const SIGNED_TTL_S = 10 * 60;
/** Ceilings that keep the store (one JSON file) small whatever free wallets do. */
export const MAX_NAMES = 50_000;
export const MAX_GROUPS = 10_000;

export interface Group {
  id: string;
  name: string;
  owner: string;
  members: string[];
  createdAt: number;
}

/** A game's name and leg labels, kept after its pool leaves the market list. */
export interface GameInfo {
  name: string;
  category: string;
  legs: string[];
}

interface Saved {
  names: Record<string, { name: string; at: number }>;
  groups: Record<string, Group>;
  games?: Record<string, GameInfo>;
}

/** The exact text a wallet signs for each action. The app builds the same. */
export const signedText = {
  name: (address: string, name: string, at: number) => `Ordo username\nName: ${name}\nWallet: ${address}\nTime: ${at}`,
  createGroup: (address: string, name: string, at: number) => `Ordo group: create\nName: ${name}\nWallet: ${address}\nTime: ${at}`,
  joinGroup: (address: string, id: string, at: number) => `Ordo group: join\nGroup: ${id}\nWallet: ${address}\nTime: ${at}`,
  leaveGroup: (address: string, id: string, at: number) => `Ordo group: leave\nGroup: ${id}\nWallet: ${address}\nTime: ${at}`,
};

export class SocialError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export class Social {
  private names = new Map<string, { name: string; at: number }>();
  private groups = new Map<string, Group>();
  private games = new Map<string, GameInfo>();
  /** Lower-cased name → wallet, so lookups don't scan every name. */
  private byName = new Map<string, string>();
  /** Signatures already used, until they would have expired anyway: a signed message works once. */
  private used = new Map<string, number>();

  constructor(
    private readonly file?: string,
    private readonly clock: () => number = () => Math.floor(Date.now() / 1000),
  ) {
    if (file && existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
      for (const [a, n] of Object.entries(saved.names ?? {})) this.names.set(a, n);
      for (const [id, g] of Object.entries(saved.groups ?? {})) this.groups.set(id, g);
      for (const [c, g] of Object.entries(saved.games ?? {})) this.games.set(c, g);
    }
    for (const [a, n] of this.names) this.byName.set(n.name.toLowerCase(), a);
  }

  /** Remember each pool's name and labels from a market list; saves only when something changed. */
  rememberGames(list: { address: string; name: string; category: string; legs: { label: string }[] }[]) {
    let changed = false;
    for (const m of list) {
      const info: GameInfo = { name: m.name, category: m.category, legs: m.legs.map((l) => l.label) };
      const had = this.games.get(m.address);
      // Raw tickers mean Kalshi didn't answer this time; keep the good name we have.
      if (had && /\bKX[A-Z0-9]+-/.test(info.name) && !/\bKX[A-Z0-9]+-/.test(had.name)) continue;
      if (had && had.name === info.name && had.legs.join("\u0000") === info.legs.join("\u0000")) continue;
      this.games.set(m.address, info);
      changed = true;
    }
    if (changed) this.save();
  }

  gamesFor(clusters: Iterable<string>): Record<string, GameInfo> {
    const out: Record<string, GameInfo> = {};
    for (const c of clusters) {
      const g = this.games.get(c);
      if (g) out[c] = g;
    }
    return out;
  }

  nameOf(address: string): string | null {
    return this.names.get(address)?.name ?? null;
  }

  addressOf(name: string): string | null {
    return this.byName.get(name.toLowerCase()) ?? null;
  }

  group(id: string): Group | null {
    return this.groups.get(id) ?? null;
  }

  groupsOf(address: string): Group[] {
    return [...this.groups.values()].filter((g) => g.members.includes(address));
  }

  async setName(address: string, name: string, at: number, signature: string) {
    if (!NAME_RULE.test(name)) throw new SocialError("Usernames are 3 to 20 letters, numbers or underscores.");
    await this.verify(address, signedText.name(address, name, at), at, signature);
    const taken = this.addressOf(name);
    if (taken && taken !== address) throw new SocialError("That username is taken.", 409);
    const old = this.names.get(address);
    if (!old && this.names.size >= MAX_NAMES) throw new SocialError("Usernames are full for now.", 503);
    if (old) this.byName.delete(old.name.toLowerCase());
    this.byName.set(name.toLowerCase(), address);
    this.names.set(address, { name, at });
    this.save();
    return { address, name };
  }

  async createGroup(address: string, name: string, at: number, signature: string) {
    const clean = name.trim();
    if (!GROUP_NAME_RULE.test(clean)) throw new SocialError("Group names are 3 to 32 characters.");
    await this.verify(address, signedText.createGroup(address, clean, at), at, signature);
    if (this.groupsOf(address).filter((g) => g.owner === address).length >= 20) throw new SocialError("You've started 20 groups already.", 429);
    if (this.groups.size >= MAX_GROUPS) throw new SocialError("Groups are full for now.", 503);
    let id = "";
    do id = randomBytes(6).toString("base64url");
    while (this.groups.has(id));
    const g: Group = { id, name: clean, owner: address, members: [address], createdAt: this.clock() };
    this.groups.set(id, g);
    this.save();
    return g;
  }

  async joinGroup(address: string, id: string, at: number, signature: string) {
    const g = this.groups.get(id);
    if (!g) throw new SocialError("No group with that link.", 404);
    await this.verify(address, signedText.joinGroup(address, id, at), at, signature);
    if (!g.members.includes(address)) {
      if (g.members.length >= 200) throw new SocialError("This group is full.", 409);
      g.members.push(address);
      this.save();
    }
    return g;
  }

  async leaveGroup(address: string, id: string, at: number, signature: string) {
    const g = this.groups.get(id);
    if (!g) throw new SocialError("No group with that link.", 404);
    await this.verify(address, signedText.leaveGroup(address, id, at), at, signature);
    g.members = g.members.filter((m) => m !== address);
    if (!g.members.length) this.groups.delete(id);
    this.save();
    return g;
  }

  /** The wallet must have signed exactly this text, recently. */
  private async verify(address: string, text: string, at: number, signature: string) {
    if (!isAddress(address)) throw new SocialError("That isn't a Solana address.");
    const now = this.clock();
    if (!Number.isInteger(at) || Math.abs(now - at) > SIGNED_TTL_S) throw new SocialError("That signature has expired. Try again.", 401);
    let sig: Uint8Array;
    try {
      sig = Uint8Array.from(Buffer.from(signature, "base64"));
    } catch {
      throw new SocialError("Unreadable signature.", 401);
    }
    if (sig.length !== 64) throw new SocialError("Unreadable signature.", 401);
    const key = await getPublicKeyFromAddress(address as Address);
    const ok = await verifySignature(key, sig as SignatureBytes, new TextEncoder().encode(text));
    if (!ok) throw new SocialError("The wallet signature doesn't match.", 401);
    for (const [k, until] of this.used) if (until < now) this.used.delete(k);
    if (this.used.has(signature)) throw new SocialError("That signature was already used. Try again.", 401);
    this.used.set(signature, at + SIGNED_TTL_S);
  }

  private save() {
    if (!this.file) return;
    const saved: Saved = { names: Object.fromEntries(this.names), groups: Object.fromEntries(this.groups), games: Object.fromEntries(this.games) };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(saved));
    renameSync(tmp, this.file);
  }
}
