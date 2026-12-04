import { sha256 } from "@noble/hashes/sha2";

/**
 * An outcome set: a 256-bit bitmap over the states of a cluster. State w has
 * bit i set when leg i resolves YES.
 */
export class OutcomeSet {
  constructor(public readonly words: [bigint, bigint, bigint, bigint] = [0n, 0n, 0n, 0n]) {}

  static empty(): OutcomeSet {
    return new OutcomeSet();
  }

  static full(n: number): OutcomeSet {
    return OutcomeSet.fromStates(Array.from({ length: n }, (_, i) => i));
  }

  static fromStates(states: Iterable<number>): OutcomeSet {
    const w: [bigint, bigint, bigint, bigint] = [0n, 0n, 0n, 0n];
    for (const s of states) w[s >> 6] |= 1n << BigInt(s & 63);
    return new OutcomeSet(w);
  }

  /** States where `leg` resolves YES (or NO). */
  static leg(numLegs: number, leg: number, yes: boolean): OutcomeSet {
    const states: number[] = [];
    for (let w = 0; w < 1 << numLegs; w++) if ((((w >> leg) & 1) === 1) === yes) states.push(w);
    return OutcomeSet.fromStates(states);
  }

  /**
   * Build a combo from leg conditions, e.g. {0: true, 2: false} means
   * "leg 0 YES AND leg 2 NO". Legs not mentioned are free.
   */
  static combo(numLegs: number, conditions: Record<number, boolean>, valid?: OutcomeSet): OutcomeSet {
    let s = OutcomeSet.full(1 << numLegs);
    for (const [leg, yes] of Object.entries(conditions)) s = s.and(OutcomeSet.leg(numLegs, Number(leg), yes));
    return valid ? s.and(valid) : s;
  }

  contains(w: number): boolean {
    return ((this.words[w >> 6] >> BigInt(w & 63)) & 1n) === 1n;
  }

  states(n = 256): number[] {
    const out: number[] = [];
    for (let w = 0; w < n; w++) if (this.contains(w)) out.push(w);
    return out;
  }

  and(o: OutcomeSet): OutcomeSet {
    return new OutcomeSet(this.words.map((w, i) => w & o.words[i]) as OutcomeSet["words"]);
  }

  or(o: OutcomeSet): OutcomeSet {
    return new OutcomeSet(this.words.map((w, i) => w | o.words[i]) as OutcomeSet["words"]);
  }

  andNot(o: OutcomeSet): OutcomeSet {
    const mask = (1n << 64n) - 1n;
    return new OutcomeSet(this.words.map((w, i) => w & (~o.words[i] & mask)) as OutcomeSet["words"]);
  }

  isEmpty(): boolean {
    return this.words.every((w) => w === 0n);
  }

  equals(o: OutcomeSet): boolean {
    return this.words.every((w, i) => w === o.words[i]);
  }

  count(): number {
    return this.states().length;
  }

  /** 32 little-endian bytes, the form hashed into position addresses. */
  toBytes(): Uint8Array {
    const out = new Uint8Array(32);
    this.words.forEach((w, i) => {
      let x = w;
      for (let j = 0; j < 8; j++) {
        out[i * 8 + j] = Number(x & 0xffn);
        x >>= 8n;
      }
    });
    return out;
  }

  static fromBytes(b: Uint8Array): OutcomeSet {
    const w: [bigint, bigint, bigint, bigint] = [0n, 0n, 0n, 0n];
    for (let i = 0; i < 4; i++) for (let j = 7; j >= 0; j--) w[i] = (w[i] << 8n) | BigInt(b[i * 8 + j]);
    return new OutcomeSet(w);
  }

  hash(): Uint8Array {
    return sha256(this.toBytes());
  }

  toHex(): string {
    return this.words.map((w) => w.toString(16).padStart(16, "0")).join("");
  }

  static fromHex(h: string): OutcomeSet {
    const w = [0, 1, 2, 3].map((i) => BigInt("0x" + h.slice(i * 16, i * 16 + 16))) as OutcomeSet["words"];
    return new OutcomeSet(w);
  }

  /**
   * The legs this set pins down, as picks: true for YES, false for NO, null when
   * the set allows both or it is a NO that another pick already implies. Null overall when
   * the set is not a plain combo of legs.
   */
  picks(numLegs: number, valid?: OutcomeSet): (boolean | null)[] | null {
    const validSet = (valid ?? OutcomeSet.full(1 << numLegs)).and(OutcomeSet.full(1 << numLegs));
    const mine = this.and(validSet);
    const states = mine.states(1 << numLegs);
    if (states.length === 0) return null;
    const out: (boolean | null)[] = [];
    const conds: Record<number, boolean> = {};
    for (let i = 0; i < numLegs; i++) {
      const vals = new Set(states.map((w) => (w >> i) & 1));
      out.push(vals.size === 1 ? vals.has(1) : null);
      if (vals.size === 1) conds[i] = vals.has(1);
    }
    if (Object.keys(conds).length === 0) return null;
    if (!OutcomeSet.combo(numLegs, conds, validSet).equals(mine)) return null;
    // Drop NO picks the others already imply, e.g. "Liverpool don't win" next to
    // "Chelsea win". YES picks stay: they are what the bettor chose.
    for (let i = 0; i < numLegs; i++) {
      if (out[i] !== false || Object.keys(conds).length === 1) continue;
      const rest = { ...conds };
      delete rest[i];
      if (OutcomeSet.combo(numLegs, rest, validSet).equals(mine)) {
        delete conds[i];
        out[i] = null;
      }
    }
    return out;
  }

  /** Short human description against leg names, e.g. "Arsenal win AND over 2.5". */
  describe(legNames: string[], valid?: OutcomeSet): string {
    const n = legNames.length;
    const validSet = valid ?? OutcomeSet.full(1 << n);
    const states = this.and(validSet).states(1 << n);
    if (states.length === 0) return "nothing";
    const parts: string[] = [];
    for (let i = 0; i < n; i++) {
      const vals = new Set(states.map((w) => (w >> i) & 1));
      if (vals.size === 1) parts.push((vals.has(1) ? "" : "not ") + legNames[i]);
    }
    const implied = OutcomeSet.combo(
      n,
      Object.fromEntries(
        parts.map((p) => {
          const neg = p.startsWith("not ");
          return [legNames.indexOf(neg ? p.slice(4) : p), !neg];
        }),
      ),
      validSet,
    );
    if (implied.equals(this.and(validSet)) && parts.length > 0) return parts.join(" AND ");
    return `${states.length} outcomes`;
  }
}

/** Valid-state mask for legs where at most one of each group can be YES. */
export function exclusiveGroupsMask(numLegs: number, groups: number[][]): OutcomeSet {
  const states: number[] = [];
  for (let w = 0; w < 1 << numLegs; w++) {
    const ok = groups.every((g) => g.filter((leg) => ((w >> leg) & 1) === 1).length <= 1);
    if (ok) states.push(w);
  }
  return OutcomeSet.fromStates(states);
}
