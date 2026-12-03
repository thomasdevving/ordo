"""Simulated traders sharing one cluster.

Recreational: random 2-4 leg combos, small stakes, buy and hold, occasional
cash-out. Sharps: hold a belief over states (true rates plus skill-dependent
noise, and for the better ones the true correlation) and buy the outcome set
with the best expected profit after fees, only when that profit is positive.
"""

from __future__ import annotations

import itertools
import math
from dataclasses import dataclass
from functools import lru_cache

import numpy as np

from .correlation import FOOTBALL_LEGS, football_joint, football_valid
from .model import Cluster, TradeRefused, array_to_mask, leg_set, mask_to_array

RESULT_LEGS = ("HOME", "DRAW", "AWAY")


@dataclass(frozen=True)
class RecConfig:
    stake_median: float = 17.0
    stake_sigma: float = 0.9
    stake_min: float = 2.0
    stake_max: float = 250.0
    cashout_prob: float = 0.12     # share of recreational turns that cash out an open bet
    leg_count_probs: tuple = (0.45, 0.35, 0.20)   # 2, 3, 4 legs
    yes_prob: float = 0.7
    favourite_power: float = 0.7   # result leg picked with prob ~ price^power


@dataclass(frozen=True)
class SharpSkill:
    name: str
    lam_noise: float         # log-normal noise on goal rates
    knows_corr: bool         # uses the true Dixon-Coles correlation
    anchor: str              # "close" (closing line) or "true"
    outcome_info: float      # weight on the realized state
    max_stake: float         # USDC per trade
    min_edge: float = 0.02   # required expected profit as a share of the stake


SKILLS = {
    "closing": SharpSkill("closing", 0.03, False, "close", 0.0, 150.0),
    "news": SharpSkill("news", 0.07, False, "true", 0.0, 200.0),
    "pro": SharpSkill("pro", 0.045, True, "true", 0.0, 300.0),
    "top": SharpSkill("top", 0.025, True, "true", 0.0, 400.0),
}
INSIDER = SharpSkill("insider", 0.0, True, "true", 0.5, 600.0)
INFORMED = SharpSkill("informed", 0.0, True, "true", 0.0, 300.0)


@lru_cache(maxsize=8)
def candidate_sets(legs: tuple[str, ...] = FOOTBALL_LEGS, max_literals: int = 3):
    """Every distinct outcome set expressible as an AND of 1..max_literals leg
    conditions, restricted to valid states. Returns (masks, bool matrix)."""
    k = len(legs)
    valid = football_valid(legs)
    vmask = array_to_mask(valid)
    seen = {}
    for r in range(1, max_literals + 1):
        for combo in itertools.combinations(range(k), r):
            for signs in itertools.product((True, False), repeat=r):
                m = vmask
                for leg, yes in zip(combo, signs):
                    m &= leg_set(k, leg, yes)
                if m and m != vmask and m not in seen:
                    seen[m] = True
    masks = list(seen)
    mat = np.stack([mask_to_array(m, 1 << k) for m in masks])
    return masks, mat


def sharp_belief(skill: SharpSkill, info: dict, rng) -> np.ndarray:
    """Belief over states for one sharp in one match."""
    lam = info["lam_close"] if skill.anchor == "close" else info["lam_true"]
    noise = np.exp(rng.normal(0.0, skill.lam_noise, 2)) if skill.lam_noise > 0 else np.ones(2)
    rho = info["rho_true"] if skill.knows_corr else 0.0
    q = football_joint(lam[0] * noise[0], lam[1] * noise[1], rho, info["legs"])
    if skill.outcome_info > 0:
        d = np.zeros_like(q)
        d[info["realized"]] = 1.0
        q = (1 - skill.outcome_info) * q + skill.outcome_info * d
    return q


def random_rec_combo(cluster: Cluster, rng, cfg: RecConfig, legs=FOOTBALL_LEGS) -> int:
    """A recreational 2-4 leg combo: a match result plus goal legs."""
    k = cluster.k
    marg = cluster.marginals()
    res_idx = [legs.index(r) for r in RESULT_LEGS]
    goal_idx = [i for i in range(k) if legs[i] not in RESULT_LEGS]
    w = np.array([marg[i] for i in res_idx]) ** cfg.favourite_power
    for _ in range(50):
        n_legs = 2 + rng.choice(3, p=cfg.leg_count_probs)
        r = res_idx[rng.choice(3, p=w / w.sum())]
        goals = rng.choice(goal_idx, size=min(n_legs - 1, len(goal_idx)), replace=False)
        m = cluster.valid_mask & leg_set(k, r, True)
        for g in goals:
            m &= leg_set(k, int(g), bool(rng.random() < cfg.yes_prob))
        if m and m != cluster.valid_mask:
            return m
    raise RuntimeError("could not draw a combo")


def rec_stake(rng, cfg: RecConfig) -> float:
    s = cfg.stake_median * math.exp(cfg.stake_sigma * rng.standard_normal())
    return float(min(max(s, cfg.stake_min), cfg.stake_max))


def sharp_pick(cluster: Cluster, q: np.ndarray, skill: SharpSkill, masks, mat,
               fee_guess: float = 0.035):
    """Best (mask, shares, expected profit, total cost) for a sharp, or None."""
    p = cluster.params
    b = cluster.b()
    prices = cluster.prices()
    P = mat @ prices
    Q = mat @ q
    target = Q / (1 + fee_guess)
    ok = (target > P) & (P > 0) & (P < 1)
    if not ok.any():
        return None
    P, Q, target = P[ok], Q[ok], target[ok]
    idx = np.flatnonzero(ok)
    x = b * np.log(target * (1 - P) / (P * (1 - target)))
    x_stake = b * np.log1p(np.expm1(skill.max_stake / b) / P)
    x = np.minimum(x, x_stake)
    x = np.minimum(x, p.max_trade_frac * b)
    L = cluster.L
    lmax = np.where(mat[idx], L[None, :], -np.inf).max(axis=1)
    if p.exposure_frac is not None:
        cap = p.exposure_frac * cluster.cash
        x = np.minimum(x, cap - lmax)
        u = (lmax + x) / cap
    else:
        u = np.zeros_like(x)
    good = x > 0
    if not good.any():
        return None
    x = np.where(good, x, 0.0)
    cost = b * np.log1p(P * np.expm1(x / b))
    rate = np.minimum(p.base_fee + p.size_fee * x / b, p.fee_cap)
    if p.surcharge_max > 0:
        ramp = np.clip((np.minimum(u, 1.0) - p.surcharge_start) / (1 - p.surcharge_start), 0, 1)
        rate = rate + p.surcharge_max * ramp
    total = cost * (1 + rate)
    ev = Q * x - total
    ev = np.where(good & (cost >= p.min_trade), ev, -np.inf)
    j = int(np.argmax(ev))
    if not np.isfinite(ev[j]) or ev[j] <= skill.min_edge * total[j]:
        return None
    return masks[idx[j]], float(x[j]), float(ev[j]), float(total[j])


def try_buy(cluster: Cluster, owner: str, mask: int, shares: float, max_total: float):
    try:
        return cluster.buy(owner, mask, shares=shares, max_total=max_total)
    except TradeRefused:
        return None
