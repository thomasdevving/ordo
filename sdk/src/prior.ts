/**
 * Prior builder: turns Kalshi leg prices into a joint distribution over a
 * cluster's states. Two correlation models, mirroring reference/correlation.py:
 *  - football: Poisson goals per side (optional Dixon-Coles), fitted to 1X2
 *    and over/under 2.5, mapped onto legs; impossible combinations are invalid;
 *  - generic: Gaussian copula over binary legs with a correlation matrix.
 * Both end with the p_min floor on valid states and an exact 2^63 base vector.
 */
import { PRICE_ONE } from "./constants";
import { OutcomeSet } from "./outcome";

const MAX_GOALS = 10;

export const FOOTBALL_PREDICATES: Record<string, (h: number, a: number) => boolean> = {
  HOME: (h, a) => h > a,
  DRAW: (h, a) => h === a,
  AWAY: (h, a) => h < a,
  OVER15: (h, a) => h + a >= 2,
  OVER25: (h, a) => h + a >= 3,
  OVER35: (h, a) => h + a >= 4,
  BTTS: (h, a) => h >= 1 && a >= 1,
  HOME_CS: (_h, a) => a === 0,
  AWAY_CS: (h) => h === 0,
};

function lgamma(n: number): number {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
}

function poisson(lam: number): number[] {
  return Array.from({ length: MAX_GOALS + 1 }, (_, g) => Math.exp(-lam + g * Math.log(lam) - lgamma(g)));
}

export function scoreGrid(lh: number, la: number, rho = 0): number[][] {
  const ph = poisson(lh);
  const pa = poisson(la);
  const g = ph.map((x) => pa.map((y) => x * y));
  if (rho !== 0) {
    g[0][0] *= 1 - lh * la * rho;
    g[0][1] *= 1 + lh * rho;
    g[1][0] *= 1 + la * rho;
    g[1][1] *= 1 - rho;
  }
  const total = g.flat().reduce((a, b) => a + b, 0);
  return g.map((row) => row.map((v) => v / total));
}

/** [P(home), P(draw), P(away), P(over 2.5)] under the score model. */
export function marketProbs(lh: number, la: number, rho = 0): [number, number, number, number] {
  const g = scoreGrid(lh, la, rho);
  let home = 0,
    draw = 0,
    away = 0,
    over = 0;
  for (let h = 0; h <= MAX_GOALS; h++)
    for (let a = 0; a <= MAX_GOALS; a++) {
      const p = g[h][a];
      if (h > a) home += p;
      else if (h === a) draw += p;
      else away += p;
      if (h + a >= 3) over += p;
    }
  return [home, draw, away, over];
}

/** Remove the bookmaker margin proportionally from a complete market. */
export function impliedProbs(...odds: number[]): number[] {
  const inv = odds.map((o) => 1 / o);
  const s = inv.reduce((a, b) => a + b, 0);
  return inv.map((x) => x / s);
}

/** Fit Poisson rates to 1X2 (and over 2.5 if given) by Gauss-Newton in log space. */
export function fitRates(pHome: number, pDraw: number, pAway: number, pOver?: number, rho = 0): { lh: number; la: number } {
  const target = [pHome, pDraw, pAway, pOver ?? NaN];
  const wts = target.map((t) => (Number.isNaN(t) ? 0 : 1));
  const sup = Math.max(-0.9, Math.min(0.9, pHome - pAway));
  let th = [Math.log(1.45) + 0.9 * sup, Math.log(1.15) - 0.9 * sup];
  const eps = 1e-6;
  for (let it = 0; it < 20; it++) {
    const f0 = marketProbs(Math.exp(th[0]), Math.exp(th[1]), rho);
    const f1 = marketProbs(Math.exp(th[0] + eps), Math.exp(th[1]), rho);
    const f2 = marketProbs(Math.exp(th[0]), Math.exp(th[1] + eps), rho);
    let a = 1e-9,
      b = 0,
      d = 1e-9,
      g0 = 0,
      g1 = 0;
    for (let i = 0; i < 4; i++) {
      if (!wts[i]) continue;
      const j0 = (f1[i] - f0[i]) / eps;
      const j1 = (f2[i] - f0[i]) / eps;
      const r = f0[i] - target[i];
      a += j0 * j0;
      b += j0 * j1;
      d += j1 * j1;
      g0 += j0 * r;
      g1 += j1 * r;
    }
    const det = a * d - b * b;
    const s0 = Math.max(-0.5, Math.min(0.5, (d * g0 - b * g1) / det));
    const s1 = Math.max(-0.5, Math.min(0.5, (a * g1 - b * g0) / det));
    th = [th[0] - s0, th[1] - s1].map((t) => Math.max(Math.log(0.05), Math.min(Math.log(6), t)));
  }
  return { lh: Math.exp(th[0]), la: Math.exp(th[1]) };
}

/** Joint distribution and valid mask for football legs such as ["HOME", "OVER25"]. */
export function footballJoint(legs: string[], lh: number, la: number, rho = 0): { probs: number[]; valid: OutcomeSet } {
  const n = 1 << legs.length;
  const probs = new Array<number>(n).fill(0);
  const reachable = new Set<number>();
  const g = scoreGrid(lh, la, rho);
  for (let h = 0; h <= MAX_GOALS; h++)
    for (let a = 0; a <= MAX_GOALS; a++) {
      let w = 0;
      legs.forEach((leg, i) => {
        const pred = FOOTBALL_PREDICATES[leg];
        if (!pred) throw new Error(`unknown football leg ${leg}`);
        if (pred(h, a)) w |= 1 << i;
      });
      probs[w] += g[h][a];
      reachable.add(w);
    }
  return { probs, valid: OutcomeSet.fromStates(reachable) };
}

/** Raise every valid state to at least pMin, rescale the rest, zero the invalid ones. */
export function applyFloor(probs: number[], valid: OutcomeSet, pMin = 0.001): number[] {
  let p = probs.map((x, w) => (valid.contains(w) ? Math.max(0, x) : 0));
  const nv = p.filter((_, w) => valid.contains(w)).length;
  if (nv * pMin > 1) throw new Error("too many valid states for this floor");
  let s = p.reduce((a, b) => a + b, 0);
  if (s <= 0) p = p.map((_, w) => (valid.contains(w) ? 1 : 0));
  s = p.reduce((a, b) => a + b, 0);
  p = p.map((x) => x / s);
  const fixed = new Set<number>();
  for (let iter = 0; iter <= nv; iter++) {
    const low = p.map((x, w) => (valid.contains(w) && !fixed.has(w) && x < pMin ? w : -1)).filter((w) => w >= 0);
    if (!low.length) break;
    low.forEach((w) => fixed.add(w));
    const rest = 1 - pMin * fixed.size;
    const freeSum = p.reduce((acc, x, w) => (valid.contains(w) && !fixed.has(w) ? acc + x : acc), 0);
    p = p.map((x, w) => (fixed.has(w) ? pMin : valid.contains(w) && freeSum > 0 ? (x * rest) / freeSum : x));
  }
  return p;
}

// ---- Gaussian copula -------------------------------------------------------

function normInv(p: number): number {
  // Acklam's rational approximation, refined with one Halley step.
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  let x: number;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= 1 - pl) {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  return x;
}

function cholesky(m: number[][]): number[][] {
  const n = m.length;
  const l = m.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let s = m[i][j];
      for (let k = 0; k < j; k++) s -= l[i][k] * l[j][k];
      l[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / l[j][j];
    }
  return l;
}

/**
 * Joint distribution of binary legs whose latent normals have correlation
 * `corr`; leg i is YES when its latent value falls below Phi^-1(marginal_i).
 * Estimated with a fixed-seed Monte Carlo, so results are reproducible.
 */
export function gaussianCopulaJoint(marginals: number[], corr: number[][], samples = 200_000, seed = 7): number[] {
  const k = marginals.length;
  const n = 1 << k;
  const thresholds = marginals.map(normInv);
  const L = cholesky(corr);
  let s = seed >>> 0 || 1;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) + 0.5) / 4294967296;
  };
  const counts = new Array<number>(n).fill(0);
  const z = new Array<number>(k);
  for (let t = 0; t < samples; t++) {
    for (let i = 0; i < k; i += 2) {
      const u1 = rand();
      const u2 = rand();
      const r = Math.sqrt(-2 * Math.log(u1));
      z[i] = r * Math.cos(2 * Math.PI * u2);
      if (i + 1 < k) z[i + 1] = r * Math.sin(2 * Math.PI * u2);
    }
    let w = 0;
    for (let i = 0; i < k; i++) {
      let x = 0;
      for (let j = 0; j <= i; j++) x += L[i][j] * z[j];
      if (x < thresholds[i]) w |= 1 << i;
    }
    counts[w]++;
  }
  return counts.map((c) => c / samples);
}

/** Independent legs: the baseline that combo pricing should beat. */
export function independentJoint(marginals: number[]): number[] {
  const k = marginals.length;
  return Array.from({ length: 1 << k }, (_, w) =>
    marginals.reduce((acc, m, i) => acc * (((w >> i) & 1) === 1 ? m : 1 - m), 1),
  );
}

/** Probabilities to an onchain base vector summing to exactly 2^63. */
export function toBaseVector(probs: number[], valid: OutcomeSet): bigint[] {
  const total = probs.reduce((acc, p, w) => (valid.contains(w) ? acc + p : acc), 0);
  const out = probs.map((p, w) => (valid.contains(w) ? BigInt(Math.floor((p / total) * Number(PRICE_ONE))) : 0n));
  const sum = out.reduce((a, b) => a + b, 0n);
  let best = 0;
  out.forEach((v, i) => {
    if (v > out[best]) best = i;
  });
  out[best] += PRICE_ONE - sum;
  return out;
}

/**
 * Clip a target base vector so no state moves more than `maxMoveBps` from the
 * current one, which is what update_base accepts per call.
 */
export function clampBaseMove(current: bigint[], target: bigint[], maxMoveBps: number): bigint[] {
  const r = BigInt(maxMoveBps);
  return target.map((t, i) => {
    const old = current[i];
    if (old === 0n) return 0n;
    const hi = (old * (10_000n + r)) / 10_000n;
    const lo = (old * 10_000n + (10_000n + r) - 1n) / (10_000n + r);
    return t > hi ? hi : t < lo ? lo : t;
  });
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26, |error| < 1.5e-7). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

export interface Normal {
  mean: number;
  sd: number;
}

/**
 * Fits X ~ Normal(mean, sd) to a ladder of "X > line" prices, the shape of
 * Kalshi's spread and total markets. Probit regression, weighted towards the
 * liquid middle of the ladder; `fallbackSd` is used when the ladder is too
 * short to pin the spread.
 */
export function fitLadder(points: { line: number; p: number }[], fallbackSd: number): Normal {
  const pts = points.filter((x) => x.p > 0.03 && x.p < 0.97).map((x) => ({ line: x.line, z: normInv(x.p), w: x.p * (1 - x.p) }));
  if (pts.length === 0) throw new Error("ladder has no usable prices");
  if (pts.length === 1 || new Set(pts.map((x) => x.line)).size === 1) {
    const { line, z } = pts[0];
    return { mean: line + z * fallbackSd, sd: fallbackSd };
  }
  // z = (mean - line) / sd  =>  z = a + b*line with b = -1/sd, a = mean/sd.
  const sw = pts.reduce((s, x) => s + x.w, 0);
  const mx = pts.reduce((s, x) => s + x.w * x.line, 0) / sw;
  const mz = pts.reduce((s, x) => s + x.w * x.z, 0) / sw;
  const sxx = pts.reduce((s, x) => s + x.w * (x.line - mx) ** 2, 0);
  const sxz = pts.reduce((s, x) => s + x.w * (x.line - mx) * (x.z - mz), 0);
  const b = sxz / sxx;
  if (!(b < 0)) {
    // Prices do not fall as the line rises: keep the fallback spread.
    return { mean: mx + mz * fallbackSd, sd: fallbackSd };
  }
  const sd = -1 / b;
  return { mean: (mz - b * mx) * sd, sd };
}

/** A leg on a points game: the favourite's margin or the combined total beats `line`. */
export interface PointsLeg {
  on: "margin" | "total";
  line: number;
}

/**
 * Joint table for points games (basketball, American football, hockey):
 * margin and total are independent normals, and every leg is "beats a line",
 * so impossible combos (covering the spread while losing) get no states.
 */
export function pointsJoint(legs: PointsLeg[], margin: Normal, total: Normal): { probs: number[]; valid: OutcomeSet } {
  const n = 1 << legs.length;
  const probs = new Array<number>(n).fill(0);
  const reachable = new Set<number>();
  const intervals = (on: PointsLeg["on"], d: Normal) => {
    const lines = [...new Set(legs.filter((l) => l.on === on).map((l) => l.line))].sort((a, b) => a - b);
    const edges = [-Infinity, ...lines, Infinity];
    return edges.slice(1).map((hi, i) => {
      const lo = edges[i];
      const cdf = (x: number) => (x === Infinity ? 1 : x === -Infinity ? 0 : normCdf((x - d.mean) / d.sd));
      // Any point strictly inside (lo, hi) decides every "beats line" leg the same way.
      const inside = lo === -Infinity ? hi - 1 : hi === Infinity ? lo + 1 : (lo + hi) / 2;
      return { p: cdf(hi) - cdf(lo), inside };
    });
  };
  for (const m of intervals("margin", margin))
    for (const t of intervals("total", total)) {
      let w = 0;
      legs.forEach((leg, i) => {
        if ((leg.on === "margin" ? m.inside : t.inside) > leg.line) w |= 1 << i;
      });
      probs[w] += m.p * t.p;
      reachable.add(w);
    }
  return { probs, valid: OutcomeSet.fromStates(reachable) };
}

/** Valid states under logical rules: at most one YES per exclusive group, and `a` YES implies `b` YES. */
export function constraintMask(numLegs: number, rules: { exclusive?: number[][]; implies?: [number, number][] }): OutcomeSet {
  const states: number[] = [];
  const bit = (w: number, i: number) => ((w >> i) & 1) === 1;
  for (let w = 0; w < 1 << numLegs; w++) {
    const exclusiveOk = (rules.exclusive ?? []).every((g) => g.filter((i) => bit(w, i)).length <= 1);
    const impliesOk = (rules.implies ?? []).every(([a, b]) => !bit(w, a) || bit(w, b));
    if (exclusiveOk && impliesOk) states.push(w);
  }
  return OutcomeSet.fromStates(states);
}

/**
 * Maximum-entropy joint over `valid` that matches each leg's marginal, by
 * iterative proportional fitting. Used for races (who wins the conference,
 * who wins the final) where structure, not a score model, links the legs.
 */
export function constrainedJoint(marginals: number[], valid: OutcomeSet, iterations = 500): number[] {
  const n = 1 << marginals.length;
  let p: number[] = Array.from({ length: n }, (_, w) => (valid.contains(w) ? 1 : 0));
  const norm = (q: number[]) => {
    const s = q.reduce((a, b) => a + b, 0);
    return q.map((x) => x / s);
  };
  p = norm(p);
  for (let it = 0; it < iterations; it++) {
    let worst = 0;
    marginals.forEach((target, i) => {
      const m = Math.min(1 - 1e-6, Math.max(1e-6, target));
      const cur = p.reduce((s, x, w) => (((w >> i) & 1) === 1 ? s + x : s), 0);
      worst = Math.max(worst, Math.abs(cur - m));
      if (cur <= 0 || cur >= 1) return;
      p = p.map((x, w) => (((w >> i) & 1) === 1 ? (x * m) / cur : (x * (1 - m)) / (1 - cur)));
    });
    p = norm(p);
    if (worst < 1e-9) break;
  }
  return p;
}

/** A player prop leg: Kalshi's price, and the player's correlation with the game total and the favourite's margin. */
export interface PropLeg {
  p: number;
  /** Correlation of the player's output with the combined total. */
  total: number;
  /** With the favourite's margin: positive for the favourite's players, negative for the underdog's. */
  margin: number;
}

/**
 * Points-game legs plus player props in one table. The game is the margin and
 * total normals of `pointsJoint`; each player's output is a latent normal tied
 * to them by the given correlations and otherwise independent, so two stars
 * in a high-scoring game tend to land together. Integrated on a grid, then
 * fitted (iterative proportional fitting) so every leg's own price is exactly
 * its target; the correlations only shape the combos. Props come after the
 * game legs in leg order.
 */
export function pointsPropsJoint(legs: PointsLeg[], margin: Normal, total: Normal, props: PropLeg[], grid = 121): { probs: number[]; valid: OutcomeSet } {
  const game = pointsJoint(legs, margin, total);
  const k = legs.length;
  const n = k + props.length;
  const size = 1 << n;
  const gameMarginals = Array.from({ length: k }, (_, i) => game.probs.reduce((s, p, w) => (((w >> i) & 1) === 1 ? s + p : s), 0));
  const cut = props.map((q) => -normInv(Math.min(0.995, Math.max(0.005, q.p))));
  const noise = props.map((q) => Math.sqrt(Math.max(1e-4, 1 - q.total ** 2 - q.margin ** 2)));
  const probs = new Array<number>(size).fill(0);
  const pdf = (z: number) => Math.exp(-z * z / 2);
  const step = 10 / (grid - 1);
  const propP = new Array<number>(props.length);
  for (let a = 0; a < grid; a++) {
    const zm = -5 + a * step;
    const m = margin.mean + margin.sd * zm;
    for (let b = 0; b < grid; b++) {
      const zt = -5 + b * step;
      const t = total.mean + total.sd * zt;
      const wgt = pdf(zm) * pdf(zt);
      let g = 0;
      legs.forEach((leg, i) => {
        if ((leg.on === "margin" ? m : t) > leg.line) g |= 1 << i;
      });
      if (!game.valid.contains(g)) continue;
      props.forEach((q, i) => (propP[i] = normCdf((q.margin * zm + q.total * zt - cut[i]) / noise[i])));
      // Props are independent given the game, so each combination is a product.
      for (let mask = 0; mask < 1 << props.length; mask++) {
        let p = wgt;
        for (let i = 0; i < props.length; i++) p *= ((mask >> i) & 1) === 1 ? propP[i] : 1 - propP[i];
        probs[g | (mask << k)] += p;
      }
    }
  }
  const states: number[] = [];
  for (let w = 0; w < size; w++) if (game.valid.contains(w & ((1 << k) - 1))) states.push(w);
  const valid = OutcomeSet.fromStates(states);
  return { probs: fitMarginals(probs, [...gameMarginals, ...props.map((q) => q.p)], valid), valid };
}

/** Rescale a joint table (zeros stay zero) until each leg's YES probability matches `marginals`. */
export function fitMarginals(start: number[], marginals: number[], valid: OutcomeSet, iterations = 500): number[] {
  let p = start.map((x, w) => (valid.contains(w) ? Math.max(x, 1e-12) : 0));
  const norm = (q: number[]) => {
    const s = q.reduce((a, b) => a + b, 0);
    return q.map((x) => x / s);
  };
  p = norm(p);
  for (let it = 0; it < iterations; it++) {
    let worst = 0;
    marginals.forEach((target, i) => {
      const m = Math.min(1 - 1e-6, Math.max(1e-6, target));
      const cur = p.reduce((s, x, w) => (((w >> i) & 1) === 1 ? s + x : s), 0);
      worst = Math.max(worst, Math.abs(cur - m));
      if (cur <= 0 || cur >= 1) return;
      p = p.map((x, w) => (((w >> i) & 1) === 1 ? (x * m) / cur : (x * (1 - m)) / (1 - cur)));
    });
    p = norm(p);
    if (worst < 1e-10) break;
  }
  return p;
}
