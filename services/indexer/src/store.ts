import { OutcomeSet, type ProgramEvent } from "@predictorial/sdk";

type Traded = Extract<ProgramEvent, { name: "Traded" }>;

export interface TradeRow {
  sig: string;
  slot: number;
  time: number;
  cluster: string;
  owner: string;
  position: string;
  set: string;
  shares: string;
  cost: string;
  fee: string;
  integrator: string | null;
  /** What the integrator earned on this trade (missing in older snapshots). */
  feeIntegrator?: string;
  priceBefore: number;
  b: string;
}

export interface PositionBook {
  cluster: string;
  owner: string;
  position: string;
  set: string;
  shares: bigint;
  /** Net USDC put in: buys plus fees, minus sale proceeds. */
  spent: bigint;
  claimed: bigint;
}

export interface ClusterStats {
  trades: number;
  volume: bigint;
  fees: bigint;
  protocolFees: bigint;
  integratorFees: bigint;
  traders: Set<string>;
  lpDeposits: Map<string, bigint>;
  lpWithdrawn: Map<string, bigint>;
  status: "funding" | "open" | "closed" | "settled" | "voided";
  realizedState: number | null;
  /** The transaction that settled or voided the pool. */
  resolvedSig?: string;
  resolvedTime?: number;
  /** The vault's single-leg hedges: what they cost, what they paid back, and the cover still held per leg and side. */
  hedges: HedgeStats;
}

export interface HedgeStats {
  count: number;
  spent: bigint;
  redeemed: bigint;
  /** "leg:side" -> tokens still held (side 1 = YES, 0 = NO). */
  held: Map<string, bigint>;
}

/**
 * Folds program events into what the app and the beta dashboard need:
 * trade history, per-position cash flows, per-cluster volume and fees, LP
 * flows and a trader leaderboard. Events are applied once per signature.
 */
export class Store {
  trades: TradeRow[] = [];
  positions = new Map<string, PositionBook>();
  clusters = new Map<string, ClusterStats>();
  seen = new Set<string>();
  lastSignature: string | null = null;

  private cluster(addr: string): ClusterStats {
    let c = this.clusters.get(addr);
    if (!c) {
      c = {
        trades: 0,
        volume: 0n,
        fees: 0n,
        protocolFees: 0n,
        integratorFees: 0n,
        traders: new Set(),
        lpDeposits: new Map(),
        lpWithdrawn: new Map(),
        status: "funding",
        realizedState: null,
        hedges: { count: 0, spent: 0n, redeemed: 0n, held: new Map() },
      };
      this.clusters.set(addr, c);
    }
    return c;
  }

  applyTransaction(sig: string, slot: number, time: number, events: ProgramEvent[]) {
    if (this.seen.has(sig)) return;
    this.seen.add(sig);
    for (const e of events) this.apply(sig, slot, time, e);
  }

  private apply(sig: string, slot: number, time: number, e: ProgramEvent) {
    switch (e.name) {
      case "ClusterCreated":
        this.cluster(e.cluster);
        break;
      case "LiquidityDeposited": {
        const c = this.cluster(e.cluster);
        c.lpDeposits.set(e.owner, (c.lpDeposits.get(e.owner) ?? 0n) + e.amount);
        break;
      }
      case "ClusterOpened":
        this.cluster(e.cluster).status = "open";
        break;
      case "ClusterClosed":
        this.cluster(e.cluster).status = "closed";
        break;
      case "ClusterSettled": {
        const c = this.cluster(e.cluster);
        c.status = "settled";
        c.realizedState = e.realizedState;
        c.resolvedSig = sig;
        c.resolvedTime = time;
        break;
      }
      case "ClusterVoided": {
        const c = this.cluster(e.cluster);
        c.status = "voided";
        c.resolvedSig = sig;
        c.resolvedTime = time;
        break;
      }
      case "Traded":
        this.trade(sig, slot, time, e);
        break;
      case "Claimed": {
        const p = this.positions.get(e.position);
        if (p) p.claimed += e.amount;
        break;
      }
      case "LiquidityWithdrawn": {
        const c = this.cluster(e.cluster);
        c.lpWithdrawn.set(e.owner, (c.lpWithdrawn.get(e.owner) ?? 0n) + e.amount);
        break;
      }
      case "HedgePlaced": {
        const h = this.cluster(e.cluster).hedges;
        const key = `${e.leg}:${e.side}`;
        h.count++;
        h.spent += e.usdcIn;
        h.held.set(key, (h.held.get(key) ?? 0n) + e.tokens);
        break;
      }
      case "HedgeRedeemed": {
        const h = this.cluster(e.cluster).hedges;
        h.redeemed += e.paid;
        h.held.delete(`${e.leg}:${e.side}`);
        break;
      }
    }
  }

  private trade(sig: string, slot: number, time: number, e: Traded) {
    const c = this.cluster(e.cluster);
    c.trades++;
    c.volume += e.cost < 0n ? -e.cost : e.cost;
    c.fees += e.fee;
    c.protocolFees += e.feeProtocol;
    c.integratorFees += e.feeIntegrator;
    c.traders.add(e.owner);
    if (c.status === "funding") c.status = "open";
    const set = e.outcomeSet.toHex();
    let p = this.positions.get(e.position);
    if (!p) {
      p = { cluster: e.cluster, owner: e.owner, position: e.position, set, shares: 0n, spent: 0n, claimed: 0n };
      this.positions.set(e.position, p);
    }
    p.shares += e.shares;
    // Buys pay cost + fee; sells receive -cost - fee.
    p.spent += e.cost + e.fee;
    this.trades.push({
      sig,
      slot,
      time,
      cluster: e.cluster,
      owner: e.owner,
      position: e.position,
      set,
      shares: e.shares.toString(),
      cost: e.cost.toString(),
      fee: e.fee.toString(),
      integrator: e.integrator,
      feeIntegrator: e.feeIntegrator.toString(),
      priceBefore: e.priceBefore,
      b: e.b.toString(),
    });
  }

  /**
   * Trader P&L in USDC base units. Open positions are marked with `mark`
   * (value of the position if sold now), so callers can plug in live quotes.
   */
  leaderboard(mark: (p: PositionBook) => bigint = () => 0n) {
    const by = new Map<string, { owner: string; pnl: bigint; spent: bigint; trades: number }>();
    for (const p of this.positions.values()) {
      const row = by.get(p.owner) ?? { owner: p.owner, pnl: 0n, spent: 0n, trades: 0 };
      const open = p.shares > 0n && p.claimed === 0n ? mark(p) : 0n;
      row.pnl += p.claimed + open - p.spent;
      row.spent += p.spent > 0n ? p.spent : 0n;
      by.set(p.owner, row);
    }
    for (const t of this.trades) {
      const row = by.get(t.owner);
      if (row) row.trades++;
    }
    return [...by.values()].sort((a, b) => (b.pnl > a.pnl ? 1 : b.pnl < a.pnl ? -1 : 0));
  }

  /** Apps that routed bets here, by the token account they are paid on. */
  integratorStats() {
    const by = new Map<string, { integrator: string; trades: number; volume: bigint; earned: bigint; bettors: Set<string>; pools: Set<string>; last: number }>();
    for (const t of this.trades) {
      if (!t.integrator) continue;
      const row = by.get(t.integrator) ?? { integrator: t.integrator, trades: 0, volume: 0n, earned: 0n, bettors: new Set<string>(), pools: new Set<string>(), last: 0 };
      by.set(t.integrator, row);
      row.trades++;
      const cost = BigInt(t.cost);
      row.volume += (cost < 0n ? -cost : cost) + BigInt(t.fee);
      row.earned += BigInt(t.feeIntegrator ?? "0");
      row.bettors.add(t.owner);
      row.pools.add(t.cluster);
      row.last = Math.max(row.last, t.time);
    }
    return [...by.values()]
      .map((r) => ({ integrator: r.integrator, trades: r.trades, volume: r.volume, earned: r.earned, bettors: r.bettors.size, pools: r.pools.size, last: r.last }))
      .sort((a, b) => Number(b.volume - a.volume));
  }

  /**
   * How the LPs of each settled pool did, from the event log alone: what
   * bettors paid in, minus what the winning bets are owed, the protocol's and
   * apps' share of fees and the net cost of hedges. Claims and withdrawals
   * don't change it, so it holds before and after people collect.
   */
  lpResults() {
    const owed = new Map<string, bigint>();
    const paid = new Map<string, bigint>();
    const bettors = new Map<string, Set<string>>();
    for (const p of this.positions.values()) {
      const c = this.clusters.get(p.cluster);
      if (c?.status !== "settled" || c.realizedState === null) continue;
      paid.set(p.cluster, (paid.get(p.cluster) ?? 0n) + p.spent);
      if (p.shares > 0n && OutcomeSet.fromHex(p.set).contains(c.realizedState)) owed.set(p.cluster, (owed.get(p.cluster) ?? 0n) + p.shares);
      const b = bettors.get(p.cluster) ?? new Set<string>();
      b.add(p.owner);
      bettors.set(p.cluster, b);
    }
    const rows = [];
    for (const [address, c] of this.clusters) {
      if (c.status !== "settled") continue;
      let deposited = 0n;
      for (const v of c.lpDeposits.values()) deposited += v;
      if (deposited === 0n) continue;
      let withdrawn = 0n;
      for (const v of c.lpWithdrawn.values()) withdrawn += v;
      const lpPnl = (paid.get(address) ?? 0n) - (owed.get(address) ?? 0n) - c.protocolFees - c.integratorFees - c.hedges.spent + c.hedges.redeemed;
      rows.push({
        cluster: address,
        settledAt: c.resolvedTime ?? 0,
        deposited,
        lpPnl,
        returnBps: Number((lpPnl * 10_000n) / deposited),
        volume: c.volume,
        trades: c.trades,
        bettors: bettors.get(address)?.size ?? 0,
        vaultFees: c.fees - c.protocolFees - c.integratorFees,
        hedges: c.hedges.count,
        /** Hedge tokens not yet redeemed are left out of lpPnl; their value is still to come. */
        hedgesOpen: c.hedges.held.size,
        withdrawn,
      });
    }
    rows.sort((a, b) => b.settledAt - a.settledAt);
    let deposited = 0n;
    let pnl = 0n;
    for (const r of rows) {
      deposited += r.deposited;
      pnl += r.lpPnl;
    }
    return {
      pools: rows.length,
      deposited,
      lpPnl: pnl,
      returnBps: deposited > 0n ? Number((pnl * 10_000n) / deposited) : 0,
      winning: rows.filter((r) => r.lpPnl > 0n).length,
      rows,
    };
  }

  totals() {
    let trades = 0;
    let volume = 0n;
    let fees = 0n;
    const traders = new Set<string>();
    const integrators = new Set<string>();
    for (const c of this.clusters.values()) {
      trades += c.trades;
      volume += c.volume;
      fees += c.fees;
      c.traders.forEach((t) => traders.add(t));
    }
    for (const t of this.trades) if (t.integrator) integrators.add(t.integrator);
    return { clusters: this.clusters.size, trades, volume, fees, traders: traders.size, integrators: integrators.size };
  }
}
