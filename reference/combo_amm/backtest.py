"""LP back-test: simulated traders share one cluster per match.

    python3 -m combo_amm.backtest --data synthetic --scenario all --seeds 3 --matches 1500

Per match: a 7-leg football cluster (home/draw/away, over 1.5/2.5/3.5, both
teams score), a $5,000 deposit, trading from open (t=0) to kickoff (t=1)
with b decaying, and a keeper re-posting the base from market prices that
drift from the opening line to the closing line.
"""

from __future__ import annotations

import argparse
import math
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field, replace

import numpy as np

from .correlation import FOOTBALL_LEGS, apply_floor, fit_from_odds, football_joint, football_valid, state_of_score
from .data import Match, load, split
from .model import Cluster, Params, TradeRefused, mask_to_array
from .traders import (INFORMED, INSIDER, SKILLS, RecConfig, candidate_sets, random_rec_combo, rec_stake,
                      sharp_belief, sharp_pick, try_buy)

ASSUMED_RHO = -0.08  # correlation sharps "know" when the data has no ground truth (CSV mode)


@dataclass(frozen=True)
class Scenario:
    name: str
    label: str
    p_sharp: float = 0.25
    p_insider: float = 0.0
    p_informed: float = 0.0       # adversarial benchmark: trader with the true joint, no noise
    lag: float = 0.0              # keeper lag as a share of the trading window
    deposit: float = 5000.0
    split: str = "tuning"
    turns: float = 64.0           # mean trader turns per match
    keeper_noise: float = 0.01    # log-noise on the rates the keeper posts
    max_base_move: float | None = 0.20
    spec_lp: float | None = None  # v0.3 numbers from the spec, for the table
    spec_cost: float | None = None


SCENARIOS = {s.name: s for s in [
    Scenario("realistic", "Realistic mix", spec_lp=0.86, spec_cost=13.3),
    Scenario("sharp_heavy", "Sharp-heavy mix (40% sharp turns)", p_sharp=0.40, spec_lp=0.72, spec_cost=14.2),
    Scenario("retail_heavy", "Retail-heavy mix (10% sharp turns)", p_sharp=0.10, spec_lp=1.03, spec_cost=11.8),
    Scenario("insider", "Extreme insider on 3% of turns", p_insider=0.03, spec_lp=-0.73, spec_cost=27.3),
    Scenario("heldout", "Held-out seasons, realistic mix", split="heldout", spec_lp=0.87, spec_cost=13.8),
    Scenario("keeper_lag", "Keeper lags 10% of the window", lag=0.10, spec_lp=0.83, spec_cost=13.4),
    Scenario("deposit_x2", "Deposit doubled ($10,000)", deposit=10000.0, spec_lp=0.26, spec_cost=13.3),
]}


def prepare(matches: list[Match], legs=FOOTBALL_LEGS) -> list[dict]:
    """Fit keeper rates (independent Poisson) to opening and closing odds,
    and set the ground truth the sharps lean on."""
    oh = np.array([m.odds_h for m in matches]); od = np.array([m.odds_d for m in matches])
    oa = np.array([m.odds_a for m in matches])
    oo = np.array([m.odds_over or np.nan for m in matches]); ou = np.array([m.odds_under or np.nan for m in matches])
    lo = np.stack(fit_from_odds(oh, od, oa, oo, ou), axis=1)
    has_c = np.array([m.close_h is not None for m in matches])
    ch = np.array([m.close_h or m.odds_h for m in matches]); cd = np.array([m.close_d or m.odds_d for m in matches])
    ca = np.array([m.close_a or m.odds_a for m in matches])
    co = np.array([m.close_over or m.odds_over or np.nan for m in matches])
    cu = np.array([m.close_under or m.odds_under or np.nan for m in matches])
    lc = np.stack(fit_from_odds(ch, cd, ca, co, cu), axis=1)
    lc[~has_c] = lo[~has_c]
    lt_fit = np.stack(fit_from_odds(ch, cd, ca, co, cu, rho=ASSUMED_RHO), axis=1)
    out = []
    for i, m in enumerate(matches):
        if m.true_lh is not None:
            lt, rho = (m.true_lh, m.true_la), m.true_rho
        else:
            lt, rho = tuple(lt_fit[i]), ASSUMED_RHO
        out.append(dict(legs=tuple(legs), lam_open=tuple(lo[i]), lam_close=tuple(lc[i]), lam_true=lt,
                        rho_true=rho, realized=state_of_score(m.fthg, m.ftag, legs),
                        key=f"{m.league}-{m.season}-{m.home}-{m.away}"))
    return out


def keeper_bases(info: dict, scn: Scenario, params: Params, rng, n_grid: int = 20) -> np.ndarray:
    """Base vectors the keeper would post at t = 0, 1/n, ..., 1 (before lag)."""
    taus = np.linspace(0.0, 1.0, n_grid + 1)[:, None]
    lo, lc = np.log(info["lam_open"]), np.log(info["lam_close"])
    lam = np.exp(lo * (1 - taus) + lc * taus + rng.normal(0, scn.keeper_noise, (n_grid + 1, 2)))
    valid = football_valid(info["legs"])
    joint = football_joint(lam[:, 0], lam[:, 1], 0.0, info["legs"])
    return np.stack([apply_floor(j, valid, params.p_min) for j in joint])


def simulate_match(info: dict, scn: Scenario, rng, params: Params | None = None,
                   rec: RecConfig | None = None, keep_cluster: bool = False) -> dict:
    params = params or Params()
    rec = rec or RecConfig()
    legs = info["legs"]
    k = len(legs)
    valid = football_valid(legs)
    n_grid = 20
    bases = keeper_bases(info, scn, params, rng, n_grid)
    cl = Cluster(k, bases[0], valid, deposit=scn.deposit, t_open=0.0, t_close=1.0, params=params, legs=list(legs))
    masks, mat = candidate_sets(tuple(legs))

    n = int(rng.poisson(scn.turns))
    times = np.sort(rng.random(n))
    p_rec = 1.0 - scn.p_sharp - scn.p_insider - scn.p_informed
    kinds = rng.choice(4, size=n, p=[p_rec, scn.p_sharp, scn.p_insider, scn.p_informed])
    skill_names = list(SKILLS)
    beliefs: dict[str, np.ndarray] = {}

    st = dict(rec_bets=0, rec_full=0, rec_partial=0, rec_refused=0, rec_cashouts=0, rec_paid=0.0,
              rec_received=0.0, sharp_trades=0, sharp_paid=0.0, insider_trades=0, informed_trades=0,
              informed_paid=0.0)
    rec_keys: list[tuple[str, int]] = []
    owner_kind: dict[str, str] = {}
    cur = 0
    for i in range(n):
        t = float(times[i])
        cl.set_time(t)
        idx = int(max(0.0, t - scn.lag) * n_grid)
        if idx != cur:
            cl.update_base(bases[idx], max_move=scn.max_base_move, clamp=True)
            cur = idx
        kind = kinds[i]
        if kind == 0:
            open_keys = [key for key in rec_keys if cl.positions[key].shares > 0]
            if open_keys and rng.random() < rec.cashout_prob:
                key = open_keys[rng.integers(len(open_keys))]
                try:
                    res = cl.sell(key[0], key[1])
                    st["rec_cashouts"] += 1
                    st["rec_received"] += res.trader_cash
                except TradeRefused:
                    pass
                continue
            owner = f"r{i}"
            owner_kind[owner] = "rec"
            mask = random_rec_combo(cl, rng, rec, legs)
            stake = rec_stake(rng, rec)
            st["rec_bets"] += 1
            x = cl.shares_for_budget(mask, stake)
            res = try_buy(cl, owner, mask, x, stake) if x > 0 else None
            if res is None:
                st["rec_refused"] += 1
                continue
            paid = -res.trader_cash
            st["rec_paid"] += paid
            rec_keys.append((owner, mask))
            if paid >= 0.995 * stake:
                st["rec_full"] += 1
            else:
                st["rec_partial"] += 1
        else:
            if kind == 1:
                skill = SKILLS[skill_names[rng.integers(len(skill_names))]]
            elif kind == 2:
                skill = INSIDER
            else:
                skill = INFORMED
            if skill.name not in beliefs:
                beliefs[skill.name] = sharp_belief(skill, info, rng)
            owner_kind[skill.name] = skill.name
            pick = sharp_pick(cl, beliefs[skill.name], skill, masks, mat)
            if pick is None:
                continue
            mask, x, ev, total = pick
            res = try_buy(cl, skill.name, mask, x, total * (1 + 1e-9) + 1e-9)
            if res is not None:
                key = {1: "sharp_trades", 2: "insider_trades", 3: "informed_trades"}[int(kind)]
                st[key] += 1
                if kind == 3:
                    st["informed_paid"] += -res.trader_cash
                elif kind == 1:
                    st["sharp_paid"] += -res.trader_cash

    # capital: separately backed positions vs one vault
    open_pos = [pos for pos in cl.positions.values() if pos.shares > 1e-9]
    separate = sum(pos.shares for pos in open_pos)
    pooled = cl.max_liability()
    b_end = cl.b()
    out_settle = cl.resolve(info["realized"])
    lp_total = out_settle["lp_total"]
    pnl_by_kind: dict[str, float] = {}
    paid_by_kind: dict[str, float] = {}
    for (owner, mask), pos in cl.positions.items():
        kind = owner_kind.get(owner, "rec")
        payout = pos.shares if (mask >> info["realized"]) & 1 else 0.0
        pnl_by_kind[kind] = pnl_by_kind.get(kind, 0.0) + pos.received + payout - pos.paid
        paid_by_kind[kind] = paid_by_kind.get(kind, 0.0) + pos.paid
    rec_payout = sum(pos.shares for (o, m), pos in cl.positions.items()
                     if owner_kind.get(o) == "rec" and (m >> info["realized"]) & 1)
    # expected value of recreational positions under the true joint (lower variance than realized)
    q_true = football_joint(info["lam_true"][0], info["lam_true"][1], info["rho_true"], legs)
    rec_fair = sum(pos.received + pos.shares * float(q_true[mask_to_array(m, cl.n)].sum())
                   for (o, m), pos in cl.positions.items() if owner_kind.get(o) == "rec")
    st.update(
        deposit=scn.deposit, lp_pnl=lp_total - scn.deposit, lp_return=(lp_total - scn.deposit) / scn.deposit,
        rec_back=st["rec_received"] + rec_payout, rec_fair=rec_fair, protocol_fees=cl.protocol_fees, b0=cl.b0, b_end=b_end,
        separate_capital=separate, pooled_capital=pooled, positions=len(open_pos),
        pnl_by_kind=pnl_by_kind, paid_by_kind=paid_by_kind, trades=cl.trade_count,
        bound_v01=cl.lp_max_loss_bound(),
    )
    if keep_cluster:
        st["cluster"] = cl
    return st


def _select(matches: list[Match], scn: Scenario, n: int | None, seed: int) -> list[Match]:
    tune, held = split(matches)
    pool = held if scn.split == "heldout" else tune
    if n is None or n >= len(pool):
        return pool
    rng = np.random.default_rng(1000 + seed)
    idx = np.sort(rng.choice(len(pool), n, replace=False))
    return [pool[i] for i in idx]


def run_job(job: tuple) -> tuple[str, int, list[dict]]:
    scn, seed, data_kind, csv_dir, n_matches, params = job
    matches = _select(load(data_kind, csv_dir), scn, n_matches, seed)
    infos = prepare(matches)
    rows = []
    for i, info in enumerate(infos):
        rng = np.random.default_rng([seed, i, 7919])
        r = simulate_match(info, scn, rng, params)
        r.pop("cluster", None)
        rows.append(r)
    return scn.name, seed, rows


def run_many(scenarios: list[Scenario], seeds: int, data_kind: str, csv_dir: str | None,
             n_matches: int | None, workers: int | None = None, params: Params | None = None) -> dict:
    """Run every (scenario, seed) pair, in parallel processes when workers > 1."""
    jobs = [(s, seed, data_kind, csv_dir, n_matches, params or Params())
            for s in scenarios for seed in range(seeds)]
    results: dict[str, list[list[dict]]] = {s.name: [] for s in scenarios}
    workers = workers or min(len(jobs), os.cpu_count() or 1)
    if workers <= 1:
        for job in jobs:
            name, _, rows = run_job(job)
            results[name].append(rows)
    else:
        with ProcessPoolExecutor(max_workers=workers) as ex:
            for name, _, rows in ex.map(run_job, jobs):
                results[name].append(rows)
    return results


def summarize(per_seed: list[list[dict]]) -> dict:
    rows = [r for seed_rows in per_seed for r in seed_rows]
    lp = np.array([r["lp_return"] for r in rows])
    seed_means = np.array([np.mean([r["lp_return"] for r in s]) for s in per_seed])
    paid = sum(r["rec_paid"] for r in rows)
    back = sum(r["rec_back"] for r in rows)
    bets = sum(r["rec_bets"] for r in rows)
    kinds: dict[str, float] = {}
    for r in rows:
        for k, v in r["pnl_by_kind"].items():
            kinds[k] = kinds.get(k, 0.0) + v
    n = len(rows)
    return dict(
        matches=n,
        lp_mean=100 * lp.mean(),
        lp_se=100 * (seed_means.std(ddof=1) / math.sqrt(len(seed_means)) if len(seed_means) > 1 else lp.std() / math.sqrt(n)),
        lp_median=100 * float(np.median(lp)),
        lp_worst=100 * lp.min(),
        lp_share_negative=100 * float((lp < 0).mean()),
        rec_cost=100 * (paid - back) / paid if paid else float("nan"),
        rec_cost_exp=100 * (paid - sum(r["rec_fair"] for r in rows)) / paid if paid else float("nan"),
        fill_full=100 * sum(r["rec_full"] for r in rows) / bets if bets else float("nan"),
        fill_any=100 * sum(r["rec_full"] + r["rec_partial"] for r in rows) / bets if bets else float("nan"),
        rec_volume=paid / n,
        protocol=sum(r["protocol_fees"] for r in rows) / n,
        pnl_per_match={k: v / n for k, v in sorted(kinds.items())},
        capital_ratio=sum(r["separate_capital"] for r in rows) / max(sum(r["pooled_capital"] for r in rows), 1e-9),
    )


def markdown(results: dict, scenarios: list[Scenario], args_line: str, elapsed: float) -> str:
    lines = [
        "# LP back-test (synthetic data)" if "synthetic" in args_line else "# LP back-test",
        "",
        f"Command: `{args_line}`  ",
        f"Runtime: {elapsed:.0f} s. LP return is per match as a share of the deposit, averaged over all "
        "matches and seeds (± standard error across seeds). Trader cost is recreational stakes lost "
        "including fees: (paid − cash-outs − payouts) / paid. Fill = bets filled in full; "
        "\"any\" includes partial fills. Expected cost values each recreational position at the "
        "true joint probabilities instead of the realized result (on CSV data, at the closing-line fit "
        "with the assumed correlation).",
        "",
        "| Test | LP return / match | Spec v0.3 LP | Rec. trader cost | Rec. cost (expected) | Spec v0.3 cost | Fill (full / any) | Worst match LP | Matches |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    detail = ["", "## Detail", "",
              "| Test | Median LP | Matches with LP loss | Rec. volume / match | Protocol fees / match | P&L per match by trader type (USDC) |",
              "|---|---|---|---|---|---|"]
    for s in scenarios:
        r = summarize(results[s.name])
        spec_lp = f"{s.spec_lp:+.2f}%" if s.spec_lp is not None else "–"
        spec_c = f"{s.spec_cost:.1f}%" if s.spec_cost is not None else "–"
        lines.append(f"| {s.label} | {r['lp_mean']:+.2f}% ± {r['lp_se']:.2f} | {spec_lp} | {r['rec_cost']:.1f}% | "
                     f"{r['rec_cost_exp']:.1f}% | {spec_c} | {r['fill_full']:.0f}% / {r['fill_any']:.0f}% | {r['lp_worst']:.1f}% | {r['matches']} |")
        kinds = ", ".join(f"{k} {v:+.1f}" for k, v in r["pnl_per_match"].items())
        detail.append(f"| {s.label} | {r['lp_median']:+.2f}% | {r['lp_share_negative']:.0f}% | "
                      f"${r['rec_volume']:.0f} | ${r['protocol']:.2f} | {kinds} |")
    return "\n".join(lines + detail) + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", choices=["synthetic", "csv"], default="synthetic")
    ap.add_argument("--csv-dir", default=None, help="directory of football-data CSVs (default data/raw)")
    ap.add_argument("--scenario", default="all", help="all, or a comma list of: " + ", ".join(SCENARIOS))
    ap.add_argument("--seeds", type=int, default=3)
    ap.add_argument("--matches", type=int, default=None, help="matches per scenario and seed (default: whole split)")
    ap.add_argument("--workers", type=int, default=None)
    ap.add_argument("--out", default=None, help="write the markdown table here")
    args = ap.parse_args(argv)
    names = list(SCENARIOS) if args.scenario == "all" else args.scenario.split(",")
    scns = [SCENARIOS[n] for n in names]
    t0 = time.time()
    res = run_many(scns, args.seeds, args.data, args.csv_dir, args.matches, args.workers)
    line = "python3 -m combo_amm.backtest " + " ".join(argv if argv is not None else sys.argv[1:])
    md = markdown(res, scns, line, time.time() - t0)
    print(md)
    if args.out:
        with open(args.out, "w") as f:
            f.write(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
