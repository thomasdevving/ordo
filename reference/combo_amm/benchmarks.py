"""Benchmarks from the spec that the reference model can run offchain.

    python3 -m combo_amm.benchmarks --data synthetic --out results/benchmarks_synthetic.md

  1. Solvency fuzz: random buys, sells, base updates and b decay on random
     clusters; the invariant must never break and LP loss must stay in bound.
  2. Capital efficiency: one cluster vault vs backing every position alone.
  3. Joint vs independent pricing: combo prices from the joint model vs the
     product of leg prices, scored against realized results.
  4. Adversarial flow: 10% and 20% of turns from a trader who knows the true
     correlations.
  5. Decay round trip: buy at the open, sell at kickoff, base unchanged
     (lean pricing vs the original L/b(t) rule).

Compute per trade and settlement replay are measured on the Rust program.
"""

from __future__ import annotations

import argparse
import math
import sys
import time

import numpy as np

from .backtest import SCENARIOS, Scenario, prepare, run_many, summarize
from .correlation import FOOTBALL_LEGS, apply_floor, football_joint, football_valid
from .data import load
from .model import Cluster, Params, TradeRefused, array_to_mask, leg_set, mask_to_array, outcome_set

# ---- 1. solvency fuzz -------------------------------------------------------


def _random_cluster(rng, params: Params) -> Cluster:
    k = int(rng.integers(2, 7))
    n = 1 << k
    for _ in range(100):
        valid = rng.random(n) < 0.8
        if valid.sum() >= 2:
            break
    raw = rng.dirichlet(np.full(n, 0.4))
    base = apply_floor(raw, valid, params.p_min)
    deposit = float(np.exp(rng.uniform(np.log(500), np.log(20000))))
    return Cluster(k, base, valid, deposit=deposit, t_open=0.0, t_close=1.0, params=params)


def _random_set(rng, cl: Cluster) -> int:
    vs = np.flatnonzero(cl.valid)
    for _ in range(100):
        pick = vs[rng.random(vs.size) < rng.uniform(0.05, 0.7)]
        if 0 < pick.size < vs.size:
            return array_to_mask(np.isin(np.arange(cl.n), pick))
    return 1 << int(vs[0])


def fuzz_one(rng, params: Params, n_trades: int, base_updates: bool) -> dict:
    cl = _random_cluster(rng, params)
    p0 = cl.base.copy()
    owners = [f"u{i}" for i in range(6)]
    stats = dict(trades=0, refused=0, clipped=0, violations=0, checks=0)
    t = 0.0
    for _ in range(n_trades):
        t = min(1.0, t + rng.exponential(1.0 / n_trades))
        cl.set_time(t)
        if base_updates and rng.random() < 0.05:
            nb = apply_floor(rng.dirichlet(np.full(cl.n, 0.4)), cl.valid, params.p_min)
            cl.update_base(nb)
        r = rng.random()
        try:
            if r < 0.6 or not any(p.shares > 0 for p in cl.positions.values()):
                if rng.random() < 0.35:   # pile into the cheapest state
                    pr = np.where(cl.valid, cl.prices(), np.inf)
                    mask = 1 << int(np.argmin(pr))
                    if mask & cl.valid_mask == cl.valid_mask:
                        mask = _random_set(rng, cl)
                else:
                    mask = _random_set(rng, cl)
                if rng.random() < 0.5:
                    res = cl.buy(owners[rng.integers(6)], mask, amount=float(np.exp(rng.uniform(0, np.log(5000)))))
                else:
                    res = cl.buy(owners[rng.integers(6)], mask, shares=float(np.exp(rng.uniform(0, np.log(20000)))))
            else:
                keys = [k for k, p in cl.positions.items() if p.shares > 0]
                owner, mask = keys[rng.integers(len(keys))]
                frac = 1.0 if rng.random() < 0.3 else rng.uniform(0.05, 1.0)
                res = cl.sell(owner, mask, shares=cl.positions[(owner, mask)].shares * frac)
            stats["trades"] += 1
            stats["clipped"] += int(res.clipped)
        except TradeRefused:
            stats["refused"] += 1
        except AssertionError:
            stats["violations"] += 1
        stats["checks"] += 1
        if cl.cash < cl.max_liability() - 1e-7:
            stats["violations"] += 1
    pnl = cl.lp_pnl_by_state()[cl.valid]
    worst = float(pnl.min())
    # per-state v0.1 bound b0 ln(1/p0(w)) and the global b0 ln(1/p_min)
    per_state = -cl.b0 * np.log(1.0 / p0[cl.valid])
    stats.update(
        deposit=cl.deposit_total, b0=cl.b0, worst_lp_pnl=worst,
        worst_over_deposit=worst / cl.deposit_total,
        worst_over_bound=-worst / cl.lp_max_loss_bound(),
        per_state_breaks=int(np.sum(pnl < per_state - 1e-6)),
        global_breaks=int(worst < -cl.lp_max_loss_bound() - 1e-6),
        deposit_breaks=int(worst < -cl.deposit_total - 1e-6),
    )
    return stats


def solvency_fuzz(n_clusters: int = 300, n_trades: int = 300, seed: int = 1) -> list[dict]:
    configs = [
        ("v0.3 defaults (exposure limit, fees, b decay, base updates)", Params(), True),
        ("v0.3 defaults, fixed base", Params(), False),
        ("v0.1 fixed base, depth 1, no fees, b decay", Params.v01(), False),
        ("v0.1 fixed base, depth 1, no fees, fixed b", Params.v01(decay=False), False),
    ]
    rows = []
    for label, params, upd in configs:
        rng = np.random.default_rng(seed)
        runs = [fuzz_one(rng, params, n_trades, upd) for _ in range(n_clusters)]
        agg = {k: sum(r[k] for r in runs) for k in ("trades", "refused", "clipped", "violations", "checks",
                                                     "per_state_breaks", "global_breaks", "deposit_breaks")}
        agg.update(label=label, clusters=n_clusters,
                   worst_over_deposit=min(r["worst_over_deposit"] for r in runs),
                   worst_over_bound=max(r["worst_over_bound"] for r in runs))
        rows.append(agg)
    return rows


# ---- 2. capital efficiency --------------------------------------------------


def spec_capital_example() -> tuple[float, float]:
    """The spec's three positions on a 2-leg cluster (A = Arsenal win, B = over 2.5)."""
    k = 2
    positions = [(outcome_set(k, "leg0 YES AND leg1 YES"), 100.0),
                 (outcome_set(k, "leg0 NO"), 100.0),
                 (outcome_set(k, "leg0 YES AND leg1 NO"), 50.0)]
    L = np.zeros(4)
    for m, s in positions:
        L[mask_to_array(m, 4)] += s
    return sum(s for _, s in positions), float(L.max())


def capital_rows(results: dict) -> list[dict]:
    out = []
    for name, per_seed in results.items():
        rows = [r for s in per_seed for r in s]
        sep = np.array([r["separate_capital"] for r in rows])
        pooled = np.array([r["pooled_capital"] for r in rows])
        ok = pooled > 0
        out.append(dict(name=name, matches=len(rows), separate=sep.mean(), pooled=pooled.mean(),
                        ratio=sep.sum() / pooled.sum(), median=float(np.median(sep[ok] / pooled[ok])),
                        positions=np.mean([r["positions"] for r in rows])))
    return out


# ---- 3. joint vs independent ------------------------------------------------

COMBOS = [
    "HOME YES AND OVER25 YES",
    "HOME YES AND BTTS YES",
    "HOME YES AND BTTS NO",
    "AWAY YES AND OVER25 YES",
    "AWAY YES AND BTTS YES",
    "DRAW YES AND OVER25 NO",
    "DRAW YES AND BTTS YES",
    "OVER25 YES AND BTTS YES",
    "OVER25 YES AND BTTS NO",
    "OVER15 NO AND DRAW YES",
    "HOME YES AND OVER25 YES AND BTTS YES",
    "AWAY YES AND OVER25 YES AND BTTS YES",
    "HOME YES AND OVER35 YES AND BTTS NO",
    "DRAW YES AND OVER15 YES AND OVER35 NO",
]


def _scores(p: np.ndarray, y: np.ndarray) -> tuple[float, float, float]:
    p = np.clip(p, 1e-6, 1 - 1e-6)
    brier = float(np.mean((p - y) ** 2))
    ll = float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))
    bins = np.minimum((p * 10).astype(int), 9)
    ece = 0.0
    for b in range(10):
        m = bins == b
        if m.any():
            ece += m.mean() * abs(p[m].mean() - y[m].mean())
    return brier, ll, float(ece)


def joint_vs_independent(matches, legs=FOOTBALL_LEGS) -> dict:
    infos = prepare(matches, legs)
    k = len(legs)
    n = 1 << k
    valid = football_valid(legs)
    lo = np.array([i["lam_open"] for i in infos])
    joint = football_joint(lo[:, 0], lo[:, 1], 0.0, legs)
    base = np.stack([apply_floor(j, valid, 0.001) for j in joint])
    have_truth = all(m.true_lh is not None for m in matches)
    if have_truth:
        truth = football_joint(np.array([m.true_lh for m in matches]), np.array([m.true_la for m in matches]),
                               np.array([m.true_rho for m in matches]), legs)
    realized = np.array([i["realized"] for i in infos])
    leg_m = np.stack([base[:, mask_to_array(leg_set(k, i), n)].sum(axis=1) for i in range(k)], axis=1)
    rows = []
    all_j, all_i, all_t, all_y = [], [], [], []
    for c in COMBOS:
        mask = outcome_set(k, c, array_to_mask(valid), list(legs))
        S = mask_to_array(mask, n)
        pj = base[:, S].sum(axis=1)
        pi = np.ones(len(infos))
        for part in c.split(" AND "):
            name, yn = part.split()
            m = leg_m[:, legs.index(name)]
            pi = pi * (m if yn == "YES" else 1 - m)
        y = S[realized].astype(float)
        row = dict(combo=c, freq=y.mean(), pj=pj.mean(), pi=pi.mean(),
                   joint=_scores(pj, y), indep=_scores(pi, y))
        if have_truth:
            pt = truth[:, S].sum(axis=1)
            row["truth"] = _scores(pt, y)
            all_t.append(pt)
        rows.append(row)
        all_j.append(pj); all_i.append(pi); all_y.append(y)
    y = np.concatenate(all_y)
    overall = dict(joint=_scores(np.concatenate(all_j), y), indep=_scores(np.concatenate(all_i), y))
    if have_truth:
        overall["truth"] = _scores(np.concatenate(all_t), y)
    return dict(rows=rows, overall=overall, matches=len(matches), have_truth=have_truth)


# ---- 5. decay round trip ----------------------------------------------------


def decay_round_trip(params: Params, k: int, base, valid, target: int, t_sell: float,
                     deposit: float = 5000.0, max_price: float = 1.0) -> dict:
    """Buy as much of `target` as the guards allow at the open, hold, then
    sell it all back at t_sell with the base unchanged. Under lean pricing
    this must lose; under the old L/b(t) rule the decay of b made it pay."""
    cl = Cluster(k, base, valid, deposit=deposit, params=params)
    paid = 0.0
    for _ in range(1000):
        if cl.price(target) >= max_price:
            break
        try:
            paid += -cl.buy("a", target, shares=1e12).trader_cash
        except TradeRefused:
            break
    shares = cl.positions[("a", target)].shares
    cl.set_time(t_sell)
    got = 0.0
    for _ in range(10000):
        if cl.positions[("a", target)].shares <= 0:
            break
        try:
            got += cl.sell("a", target).trader_cash
        except TradeRefused:
            break
    left = cl.positions[("a", target)].shares
    lp = cl.lp_pnl_by_state()[cl.valid]
    p0 = np.asarray(base)[cl.valid]
    per_state = -cl.b0 * np.log(1.0 / p0)
    # shares that hit the $1 minimum in 0.25 b chunks stay unsold; mark them at the last price
    left_value = left * cl.price(target)
    return dict(paid=paid, got=got, profit=got + left_value - paid, shares=shares, left=left, left_value=left_value,
                lp_worst=float(lp.min()), deposit=deposit, b0=cl.b0,
                per_state_break=bool(np.any(lp < per_state - 1e-6)),
                global_break=bool(lp.min() < -cl.lp_max_loss_bound() - 1e-6))


def round_trip_rows() -> list[dict]:
    legs = FOOTBALL_LEGS
    k = len(legs)
    valid = football_valid(legs)
    vmask = array_to_mask(valid)
    base = apply_floor(football_joint(1.5, 1.2, 0.0, legs), valid, 0.001)
    targets = [("HOME YES AND OVER25 YES", outcome_set(k, "HOME YES AND OVER25 YES", vmask, list(legs))),
               ("AWAY YES AND OVER35 YES", outcome_set(k, "AWAY YES AND OVER35 YES", vmask, list(legs))),
               ("cheapest single state", 1 << int(np.argmin(np.where(valid, base, np.inf))))]
    rows = []
    for plabel, params, cap in [("v0.3", Params(), 1.0), ("v0.3, b fixed (no decay)", Params(decay=False), 1.0),
                                ("v0.1 (depth 1, no limit, no fees), buy to price 0.9", Params.v01(), 0.9),
                                ("old rule: v0.3 quoting from L/b(t)", Params(recompute_from_liability=True), 1.0)]:
        for tlabel, mask in targets:
            for t_sell in (0.5, 1.0):
                r = decay_round_trip(params, k, base, valid, mask, t_sell, max_price=cap)
                r.update(params=plabel, target=tlabel, t_sell=t_sell, p0=float(base[mask_to_array(mask, 1 << k)].sum()))
                rows.append(r)
    return rows


# ---- report -----------------------------------------------------------------


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", choices=["synthetic", "csv"], default="synthetic")
    ap.add_argument("--csv-dir", default=None)
    ap.add_argument("--matches", type=int, default=1500, help="matches per seed for flow benchmarks")
    ap.add_argument("--seeds", type=int, default=3)
    ap.add_argument("--fuzz-clusters", type=int, default=300)
    ap.add_argument("--fuzz-trades", type=int, default=300)
    ap.add_argument("--workers", type=int, default=None)
    ap.add_argument("--out", default=None)
    args = ap.parse_args(argv)
    t0 = time.time()
    md = ["# Benchmarks (" + args.data + " data)", "",
          "Command: `python3 -m combo_amm.benchmarks " + " ".join(argv if argv is not None else sys.argv[1:]) + "`", ""]

    # 1
    fz = solvency_fuzz(args.fuzz_clusters, args.fuzz_trades)
    md += ["## 1. Solvency fuzz", "",
           f"{args.fuzz_clusters} random clusters per row (2-6 legs, random valid masks, random floored priors, "
           f"deposits $500-$20,000), {args.fuzz_trades} random actions each: buys by shares or amount "
           "(35% of them piling into the cheapest state), partial and full sells, b decaying over the window, "
           "and in the first row random keeper base updates. The invariant Cash >= max L is checked after "
           "every action.", "",
           "| Configuration | Actions | Executed | Clipped | Refused | Invariant breaks | Worst LP P&L / deposit | Worst loss / (b0 ln(1/p_min)) | Global bound breaks | Per-state bound breaks |",
           "|---|---|---|---|---|---|---|---|---|---|"]
    for r in fz:
        md.append(f"| {r['label']} | {r['checks']} | {r['trades']} | {r['clipped']} | {r['refused']} | "
                  f"{r['violations']} | {100 * r['worst_over_deposit']:.1f}% | {r['worst_over_bound']:.3f} | "
                  f"{r['global_breaks']} | {r['per_state_breaks']} |")
    md += ["", "Global bound: LP loss <= b0 ln(1/p_min) = 6.91 b0. Per-state bound (Appendix A3): loss in "
           "state w <= b0 ln(1/p0(w)). With lean pricing both hold for any non-increasing b and a fixed "
           "base, so the fixed-base rows must show 0 breaks. The per-state count in the first row compares "
           "against the opening prior although the keeper moves the base, so it is reported but is not a "
           "bound. In v0.3 the deposit is only 1/6 of 6.91 b0, so the hard limit there is the solvency "
           "check: LP loss <= deposit.", ""]

    # 2 and 4 share the flow simulator
    realistic = SCENARIOS["realistic"]
    adv = [Scenario("adv10", "10% informed flow", p_sharp=0.0, p_informed=0.10),
           Scenario("adv20", "20% informed flow", p_sharp=0.0, p_informed=0.20)]
    res = run_many([realistic] + adv, args.seeds, args.data, args.csv_dir, args.matches, args.workers)

    ex_sep, ex_pool = spec_capital_example()
    md += ["## 2. Capital efficiency", "",
           "Capital to back every open position on its own (sum of shares, each paying $1) vs what one cluster "
           "vault must hold (max over valid states of L), measured at kickoff on the simulated flow.", "",
           "| Flow | Matches | Open positions / match | Separate backing / match | Cluster vault / match | Ratio (sum) | Median ratio |",
           "|---|---|---|---|---|---|---|",
           f"| Spec example (3 positions) | 1 | 3 | ${ex_sep:.0f} | ${ex_pool:.0f} | {ex_sep / ex_pool:.2f}x | {ex_sep / ex_pool:.2f}x |"]
    labels = {"realistic": realistic.label, "adv10": adv[0].label, "adv20": adv[1].label}
    for r in capital_rows(res):
        md.append(f"| {labels[r['name']]} | {r['matches']} | {r['positions']:.1f} | ${r['separate']:.0f} | "
                  f"${r['pooled']:.0f} | {r['ratio']:.2f}x | {r['median']:.2f}x |")
    md.append("")

    # 3
    matches = load(args.data, args.csv_dir)
    jv = joint_vs_independent(matches)
    md += ["## 3. Joint vs independent pricing", "",
           f"{jv['matches']} matches. Joint = combo price from the keeper's prior at the opening line "
           "(independent-Poisson score model fitted to 1X2 and over/under 2.5, 0.1% floor). Independent = "
           "product of the same prior's leg prices. Lower is better for all three scores; ECE is the "
           "10-bin expected calibration error."
           + (" The truth columns use the generating model of the synthetic data (a lower bound)." if jv["have_truth"] else ""), "",
           "| Combo | Realized freq. | Mean joint price | Mean product price | Brier joint | Brier product | Log-loss joint | Log-loss product | ECE joint | ECE product |"
           + (" Brier truth |" if jv["have_truth"] else ""),
           "|---|---|---|---|---|---|---|---|---|---|" + ("---|" if jv["have_truth"] else "")]
    for r in jv["rows"]:
        line = (f"| {r['combo']} | {r['freq']:.3f} | {r['pj']:.3f} | {r['pi']:.3f} | {r['joint'][0]:.4f} | "
                f"{r['indep'][0]:.4f} | {r['joint'][1]:.4f} | {r['indep'][1]:.4f} | {r['joint'][2]:.4f} | {r['indep'][2]:.4f} |")
        if jv["have_truth"]:
            line += f" {r['truth'][0]:.4f} |"
        md.append(line)
    o = jv["overall"]
    line = (f"| **All combos** | | | | **{o['joint'][0]:.4f}** | **{o['indep'][0]:.4f}** | **{o['joint'][1]:.4f}** | "
            f"**{o['indep'][1]:.4f}** | **{o['joint'][2]:.4f}** | **{o['indep'][2]:.4f}** |")
    if jv["have_truth"]:
        line += f" {o['truth'][0]:.4f} |"
    md += [line, ""]

    # 4
    md += ["## 4. Adversarial flow", "",
           "Recreational flow plus an informed trader on 10% or 20% of turns who knows the true joint "
           "(true goal rates and the Dixon-Coles correlation, no noise) and buys whenever expected profit "
           "after fees beats 2% of the stake, up to $300 a trade. $5,000 deposit, v0.3 parameters.", "",
           "| Flow | Matches | LP return / match | Worst match LP | Informed P&L / match | Informed share of volume | Rec. P&L / match | Worst loss / deposit bound | Worst loss / 6.91 b0 |",
           "|---|---|---|---|---|---|---|---|---|"]
    for s in adv:
        per_seed = res[s.name]
        rows = [r for x in per_seed for r in x]
        sm = summarize(per_seed)
        inf_paid = sum(r["paid_by_kind"].get("informed", 0.0) for r in rows)
        all_paid = sum(sum(r["paid_by_kind"].values()) for r in rows)
        worst = min(r["lp_pnl"] for r in rows)
        worst_row = min(rows, key=lambda r: r["lp_pnl"])
        md.append(f"| {s.label} | {sm['matches']} | {sm['lp_mean']:+.2f}% ± {sm['lp_se']:.2f} | {sm['lp_worst']:.1f}% | "
                  f"{sm['pnl_per_match'].get('informed', 0.0):+.1f} | {100 * inf_paid / all_paid:.0f}% | "
                  f"{sm['pnl_per_match'].get('rec', 0.0):+.1f} | {-worst / worst_row['deposit']:.3f} | "
                  f"{-worst / worst_row['bound_v01']:.3f} |")
    md += ["", "Both bound columns must stay below 1 (loss within the deposit, and within the v0.1 reference bound).", ""]

    # 5
    md += ["## 5. Decay round trip", "",
           "One trader, base held fixed, football cluster priced at rates 1.5 / 1.2: buy the target as far as "
           "the guards allow at the open, then sell everything at t_sell. With lean pricing the prices do not "
           "move as b decays, so the sale walks back down the same price path at a smaller depth and the "
           "round trip loses money even without fees. The last rows run the spec's original wording "
           "(quotes recomputed from L / b(t)) for comparison: there the shrinking b alone raises the price "
           "of what the pool owes and the round trip is a riskless profit paid by LPs. Shares left unsold "
           "(each 0.25 b chunk worth under the $1 minimum) are marked at the final price.", "",
           "| Parameters | Target | Opening price | Sell at t | Bought (shares) | Paid | Received | Unsold (value) | Round-trip profit | Profit / deposit | Per-state bound broken |",
           "|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in round_trip_rows():
        md.append(f"| {r['params']} | {r['target']} | {r['p0']:.3f} | {r['t_sell']:.1f} | {r['shares']:.0f} | "
                  f"${r['paid']:.0f} | ${r['got']:.0f} | {r['left']:.0f} (${r['left_value']:.0f}) | ${r['profit']:+.0f} | {100 * r['profit'] / r['deposit']:+.2f}% | "
                  f"{'yes' if r['per_state_break'] else 'no'} |")
    md += ["", f"Runtime: {time.time() - t0:.0f} s.", ""]
    text = "\n".join(md)
    print(text)
    if args.out:
        with open(args.out, "w") as f:
            f.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
