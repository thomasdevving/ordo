"""Prior builder correlation models.

(a) Football score model: Poisson goals for each side (optionally with the
    Dixon-Coles low-score adjustment), fitted to 1X2 and over/under 2.5
    prices, then mapped onto the legs of a cluster. Combinations no score can
    produce are marked invalid.
(b) Gaussian copula over binary legs given marginals and a correlation matrix.

Both end with the 0.1% floor on every valid state and a renormalisation.
"""

from __future__ import annotations

import math
from functools import lru_cache
from statistics import NormalDist

import numpy as np

MAX_GOALS = 10
_G = np.arange(MAX_GOALS + 1)
_LOGFACT = np.array([math.lgamma(g + 1) for g in _G])

LEG_PREDICATES = {
    "HOME": lambda h, a: h > a,
    "DRAW": lambda h, a: h == a,
    "AWAY": lambda h, a: h < a,
    "OVER15": lambda h, a: h + a >= 2,
    "OVER25": lambda h, a: h + a >= 3,
    "OVER35": lambda h, a: h + a >= 4,
    "BTTS": lambda h, a: h >= 1 and a >= 1,
    "HOME_CS": lambda h, a: a == 0,
    "AWAY_CS": lambda h, a: h == 0,
}

FOOTBALL_LEGS = ("HOME", "DRAW", "AWAY", "OVER15", "OVER25", "OVER35", "BTTS")


# ---- floor -----------------------------------------------------------------

def apply_floor(p, valid, p_min: float = 0.001) -> np.ndarray:
    """Raise every valid state to at least p_min, scale the rest so the total
    is 1. Invalid states are set to 0."""
    p = np.where(valid, np.asarray(p, dtype=float), 0.0)
    nv = int(np.count_nonzero(valid))
    if nv * p_min > 1:
        raise ValueError("too many valid states for this floor")
    if p.sum() <= 0:
        p = np.where(valid, 1.0, 0.0)
    p = p / p.sum()
    fixed = np.zeros_like(valid, dtype=bool)
    for _ in range(nv + 1):
        low = valid & ~fixed & (p < p_min)
        if not low.any():
            break
        fixed |= low
        free = valid & ~fixed
        p[fixed] = p_min
        rest = 1.0 - p_min * fixed.sum()
        s = p[free].sum()
        if s > 0:
            p[free] *= rest / s
    return p


# ---- football score model --------------------------------------------------

def poisson_pmf(lam: np.ndarray) -> np.ndarray:
    lam = np.asarray(lam, dtype=float)[..., None]
    return np.exp(-lam + _G * np.log(lam) - _LOGFACT)


def score_grid(lh, la, rho=0.0) -> np.ndarray:
    """P(home = h, away = a) on a (MAX_GOALS+1)^2 grid; vectorised over lh/la.
    rho is the Dixon-Coles low-score parameter (0 = independent Poisson)."""
    lh = np.asarray(lh, dtype=float)
    la = np.asarray(la, dtype=float)
    rho = np.broadcast_to(np.asarray(rho, dtype=float), np.broadcast(lh, la).shape)
    g = poisson_pmf(lh)[..., :, None] * poisson_pmf(la)[..., None, :]
    if np.any(rho != 0):
        g = g.copy()
        g[..., 0, 0] *= 1 - lh * la * rho
        g[..., 0, 1] *= 1 + lh * rho
        g[..., 1, 0] *= 1 + la * rho
        g[..., 1, 1] *= 1 - rho
    return g / g.sum(axis=(-2, -1), keepdims=True)


@lru_cache(maxsize=16)
def _score_map(legs: tuple[str, ...]):
    k = len(legs)
    n = 1 << k
    state = np.zeros((MAX_GOALS + 1, MAX_GOALS + 1), dtype=np.int64)
    for h in range(MAX_GOALS + 1):
        for a in range(MAX_GOALS + 1):
            state[h, a] = sum(1 << i for i, leg in enumerate(legs) if LEG_PREDICATES[leg](h, a))
    onehot = np.zeros((state.size, n))
    onehot[np.arange(state.size), state.ravel()] = 1.0
    valid = np.zeros(n, dtype=bool)
    valid[np.unique(state)] = True
    for arr in (state, onehot, valid):
        arr.setflags(write=False)
    return state, onehot, valid


def football_valid(legs=FOOTBALL_LEGS) -> np.ndarray:
    """States some score can produce."""
    return _score_map(tuple(legs))[2]


def state_of_score(h: int, a: int, legs=FOOTBALL_LEGS) -> int:
    return sum(1 << i for i, leg in enumerate(legs) if LEG_PREDICATES[leg](h, a))


def football_joint(lh, la, rho=0.0, legs=FOOTBALL_LEGS) -> np.ndarray:
    """Joint distribution over the 2^k states (vectorised over lh/la)."""
    _, onehot, _ = _score_map(tuple(legs))
    g = score_grid(lh, la, rho)
    flat = g.reshape(g.shape[:-2] + (-1,))
    return flat @ onehot


def football_prior(lh, la, rho=0.0, legs=FOOTBALL_LEGS, p_min: float = 0.001) -> np.ndarray:
    valid = football_valid(legs)
    j = football_joint(lh, la, rho, legs)
    if j.ndim == 1:
        return apply_floor(j, valid, p_min)
    return np.stack([apply_floor(row, valid, p_min) for row in j])


_cells_h, _cells_a = np.meshgrid(_G, _G, indexing="ij")
_MARKET = np.stack([
    (_cells_h > _cells_a).ravel(),
    (_cells_h == _cells_a).ravel(),
    (_cells_h < _cells_a).ravel(),
    (_cells_h + _cells_a >= 3).ravel(),
], axis=1).astype(float)


def market_probs(lh, la, rho=0.0) -> np.ndarray:
    """[P(home), P(draw), P(away), P(over 2.5)] under the score model."""
    g = score_grid(lh, la, rho)
    return g.reshape(g.shape[:-2] + (-1,)) @ _MARKET


def implied_probs(*odds) -> np.ndarray:
    """Decimal odds of a complete market -> probabilities, margin removed
    proportionally. Works on scalars or arrays."""
    inv = np.stack([1.0 / np.asarray(o, dtype=float) for o in odds], axis=-1)
    return inv / inv.sum(axis=-1, keepdims=True)


def fit_rates(p_home, p_draw, p_away, p_over=None, rho=0.0, iters: int = 12):
    """Fit Poisson rates (lh, la) to 1X2 and, if given, over 2.5 probabilities
    by Gauss-Newton least squares in log space. Vectorised over matches;
    p_over may contain NaN where no over/under price exists."""
    target = np.stack([np.asarray(p_home, float), np.asarray(p_draw, float),
                       np.asarray(p_away, float),
                       np.full(np.shape(p_home), np.nan) if p_over is None else np.asarray(p_over, float)],
                      axis=-1)
    scalar = target.ndim == 1
    target = np.atleast_2d(target)
    wts = np.where(np.isnan(target), 0.0, 1.0)
    target = np.nan_to_num(target)
    m = target.shape[0]
    rho = np.broadcast_to(np.asarray(rho, dtype=float), (m,))
    # start: goal supremacy from home-away, total from over price
    theta = np.stack([np.full(m, math.log(1.45)), np.full(m, math.log(1.15))], axis=1)
    sup = np.clip(target[:, 0] - target[:, 2], -0.9, 0.9)
    theta[:, 0] += 0.9 * sup
    theta[:, 1] -= 0.9 * sup
    eps = 1e-6
    for _ in range(iters):
        lam = np.exp(theta)
        f0 = market_probs(lam[:, 0], lam[:, 1], rho)
        f1 = market_probs(lam[:, 0] * math.exp(eps), lam[:, 1], rho)
        f2 = market_probs(lam[:, 0], lam[:, 1] * math.exp(eps), rho)
        J = np.stack([(f1 - f0) / eps, (f2 - f0) / eps], axis=2) * wts[:, :, None]
        r = (f0 - target) * wts
        JtJ = np.einsum("mik,mil->mkl", J, J) + 1e-9 * np.eye(2)
        Jtr = np.einsum("mik,mi->mk", J, r)
        step = np.linalg.solve(JtJ, Jtr[..., None])[..., 0]
        theta = theta - np.clip(step, -0.5, 0.5)
        theta = np.clip(theta, math.log(0.05), math.log(6.0))
    lam = np.exp(theta)
    return (float(lam[0, 0]), float(lam[0, 1])) if scalar else (lam[:, 0], lam[:, 1])


def fit_from_odds(oh, od, oa, o_over=None, o_under=None, rho=0.0):
    """Fit rates straight from decimal odds (margin removed proportionally)."""
    p = implied_probs(oh, od, oa)
    p_over = None
    if o_over is not None and o_under is not None:
        p_over = implied_probs(o_over, o_under)[..., 0]
    return fit_rates(p[..., 0], p[..., 1], p[..., 2], p_over, rho)


# ---- Gaussian copula -------------------------------------------------------

def gaussian_copula_joint(marginals, corr, valid=None, p_min: float | None = 0.001,
                          n_samples: int = 400_000, seed: int = 0) -> np.ndarray:
    """Joint over binary legs: leg i is YES when Z_i < Phi^-1(m_i), with Z
    multivariate normal with the given correlation matrix. Orthant
    probabilities are estimated by Monte Carlo with a fixed seed (antithetic
    pairs). Mass on invalid states is dropped (the joint is conditioned on a
    valid state), then the floor is applied."""
    m = np.asarray(marginals, dtype=float)
    k = m.size
    R = np.asarray(corr, dtype=float)
    if R.shape != (k, k) or not np.allclose(R, R.T) or not np.allclose(np.diag(R), 1):
        raise ValueError("corr must be a symmetric matrix with unit diagonal")
    w, V = np.linalg.eigh(R)
    if w.min() < -1e-10:
        w = np.clip(w, 1e-10, None)
        R = (V * w) @ V.T
        d = np.sqrt(np.diag(R))
        R = R / np.outer(d, d)
    C = np.linalg.cholesky(R + 1e-12 * np.eye(k))
    rng = np.random.default_rng(seed)
    half = n_samples // 2
    z = rng.standard_normal((half, k))
    z = np.concatenate([z, -z]) @ C.T
    nd = NormalDist()
    thr = np.array([nd.inv_cdf(min(max(x, 1e-12), 1 - 1e-12)) for x in m])
    bits = (z < thr).astype(np.int64)
    idx = bits @ (1 << np.arange(k))
    p = np.bincount(idx, minlength=1 << k).astype(float)
    p /= p.sum()
    if valid is None:
        valid = np.ones(1 << k, dtype=bool)
    valid = np.asarray(valid, dtype=bool)
    p = np.where(valid, p, 0.0)
    if p_min is None:
        return p / p.sum()
    return apply_floor(p, valid, p_min)


def marginals_of(joint, k: int) -> np.ndarray:
    joint = np.asarray(joint, dtype=float)
    idx = np.arange(1 << k)
    return np.array([joint[..., (idx >> i) & 1 == 1].sum(axis=-1) for i in range(k)]).T
