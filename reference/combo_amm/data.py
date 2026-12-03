"""Match data: football-data.co.uk CSV loader and a synthetic generator with
the same shape.

football-data.co.uk columns used (first present wins):
  1X2 pre-match:  B365H/D/A, AvgH/D/A, BbAvH/D/A, PSH/D/A
  O/U 2.5:        B365>2.5 / B365<2.5, Avg>2.5 / Avg<2.5, BbAv>2.5 / BbAv<2.5, P>2.5 / P<2.5
  1X2 closing:    PSCH/D/A, B365CH/D/A, AvgCH/D/A
  O/U closing:    PC>2.5 / PC<2.5, B365C>2.5 / B365C<2.5, AvgC>2.5 / AvgC<2.5
"""

from __future__ import annotations

import csv
import math
import os
import re
from dataclasses import dataclass

import numpy as np

from .correlation import MAX_GOALS, implied_probs, market_probs, score_grid

LEAGUES = {"E0": "Premier League", "SP1": "La Liga", "I1": "Serie A", "D1": "Bundesliga", "F1": "Ligue 1"}
SEASONS = ["1920", "2021", "2122", "2223", "2324", "2425"]
TUNING_SEASONS = SEASONS[:4]
HELDOUT_SEASONS = SEASONS[4:]
DEFAULT_RAW_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "raw")
SYNTHETIC_TARGET = 10_705


@dataclass
class Match:
    league: str
    season: str
    date: str
    home: str
    away: str
    fthg: int
    ftag: int
    odds_h: float
    odds_d: float
    odds_a: float
    odds_over: float | None = None
    odds_under: float | None = None
    close_h: float | None = None
    close_d: float | None = None
    close_a: float | None = None
    close_over: float | None = None
    close_under: float | None = None
    # synthetic only: the generating model
    true_lh: float | None = None
    true_la: float | None = None
    true_rho: float | None = None


def split(matches: list[Match]) -> tuple[list[Match], list[Match]]:
    tune = [m for m in matches if m.season in TUNING_SEASONS]
    held = [m for m in matches if m.season in HELDOUT_SEASONS]
    return tune, held


# ---- CSV --------------------------------------------------------------------

def _num(row: dict, *names: str) -> float | None:
    for n in names:
        v = row.get(n)
        if v is None:
            continue
        v = v.strip()
        if not v:
            continue
        try:
            f = float(v)
        except ValueError:
            continue
        if f > 1.0:
            return f
    return None


def _triple(row, prefixes, suffix=""):
    for p in prefixes:
        h, d, a = (_num(row, f"{p}{s}{suffix}") for s in ("H", "D", "A"))
        if h and d and a:
            return h, d, a
    return None


def _pair(row, prefixes):
    for p in prefixes:
        o, u = _num(row, f"{p}>2.5"), _num(row, f"{p}<2.5")
        if o and u:
            return o, u
    return None


def parse_rows(rows, league: str, season: str) -> list[Match]:
    out = []
    for row in rows:
        row = {(k or "").strip().lstrip("﻿"): (v or "") for k, v in row.items()}
        try:
            hg, ag = int(float(row.get("FTHG", ""))), int(float(row.get("FTAG", "")))
        except ValueError:
            continue
        x12 = _triple(row, ["B365", "Avg", "BbAv", "PS"])
        if x12 is None:
            continue
        ou = _pair(row, ["B365", "Avg", "BbAv", "P"])
        c12 = None
        for p in ["PSC", "B365C", "AvgC"]:
            h, d, a = (_num(row, f"{p}{s}") for s in ("H", "D", "A"))
            if h and d and a:
                c12 = (h, d, a)
                break
        cou = _pair(row, ["PC", "B365C", "AvgC"])
        out.append(Match(
            league=row.get("Div") or league, season=season, date=row.get("Date", ""),
            home=row.get("HomeTeam", ""), away=row.get("AwayTeam", ""), fthg=hg, ftag=ag,
            odds_h=x12[0], odds_d=x12[1], odds_a=x12[2],
            odds_over=ou[0] if ou else None, odds_under=ou[1] if ou else None,
            close_h=c12[0] if c12 else None, close_d=c12[1] if c12 else None,
            close_a=c12[2] if c12 else None,
            close_over=cou[0] if cou else None, close_under=cou[1] if cou else None,
        ))
    return out


def load_csv_dir(path: str = DEFAULT_RAW_DIR) -> list[Match]:
    """Load every <DIV>_<SEASON>.csv in `path` (as written by fetch_football_data.py)."""
    matches: list[Match] = []
    if not os.path.isdir(path):
        raise FileNotFoundError(f"{path} not found; run scripts/fetch_football_data.py first")
    for name in sorted(os.listdir(path)):
        mt = re.fullmatch(r"([A-Z]+\d?)_(\d{4})\.csv", name)
        if not mt:
            continue
        div, season = mt.groups()
        raw = open(os.path.join(path, name), "rb").read()
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("latin-1")
        matches.extend(parse_rows(csv.DictReader(text.splitlines()), div, season))
    if not matches:
        raise FileNotFoundError(f"no CSVs found in {path}")
    return matches


# ---- synthetic --------------------------------------------------------------

def _odds_from_probs(p: np.ndarray, margin: float, rng) -> np.ndarray:
    """Bookmaker odds with an overround applied by the power method
    (implied_i = p_i^c, sum = 1 + margin), so longshots carry more of the
    margin: the usual favourite-longshot bias. Rounded to 0.01."""
    m = max(margin * (1 + 0.15 * rng.standard_normal()), 0.005)
    lo, hi = 0.5, 1.0
    for _ in range(50):
        c = 0.5 * (lo + hi)
        if np.sum(p ** c) > 1 + m:
            lo = c
        else:
            hi = c
    o = 1.0 / (p ** (0.5 * (lo + hi)))
    return np.maximum(np.round(o, 2), 1.01)


def synthetic_dataset(seed: int = 7, n_target: int = SYNTHETIC_TARGET) -> list[Match]:
    """Top-5-league-shaped dataset: same leagues, seasons and schedule sizes
    as 2019/20-2024/25 (Ligue 1 2019/20 cut short, Ligue 1 at 18 teams from
    2023/24), trimmed to n_target matches.

    Goals follow Poisson rates from team strengths (home ~1.5, away ~1.2)
    with a Dixon-Coles low-score adjustment (rho = -0.08). Pre-match odds come
    from a noisy estimate of the true rates, closing odds from a sharper one.
    Bookmakers price with the same Dixon-Coles model; the keeper's prior
    (independent Poisson) does not, which is the correlation edge sharps use.
    """
    rng = np.random.default_rng(seed)
    rho = -0.08
    matches: list[Match] = []
    for div in LEAGUES:
        n_teams_default = 18 if div == "D1" else 20
        n = n_teams_default
        att = rng.normal(0, 0.22, 24)
        dfn = rng.normal(0, 0.18, 24)
        for si, season in enumerate(SEASONS):
            n = 18 if (div == "F1" and season in ("2324", "2425")) else n_teams_default
            att = 0.85 * att + rng.normal(0, 0.10, 24)
            dfn = 0.85 * dfn + rng.normal(0, 0.08, 24)
            teams = [f"{div}-T{i:02d}" for i in range(n)]
            fixtures = [(h, a) for h in range(n) for a in range(n) if h != a]
            order = rng.permutation(len(fixtures))
            fixtures = [fixtures[i] for i in order]
            if div == "F1" and season == "1920":
                fixtures = fixtures[:279]
            start = 2019 + si
            for fi, (h, a) in enumerate(fixtures):
                day = int(fi / len(fixtures) * 280)
                month = (7 + day // 30) % 12 + 1
                year = start + (1 if month < 8 else 0)
                date = f"{1 + day % 28:02d}/{month:02d}/{year}"
                a_h, a_a = att[h] - att[:n].mean(), att[a] - att[:n].mean()
                d_h, d_a = dfn[h] - dfn[:n].mean(), dfn[a] - dfn[:n].mean()
                lh = math.exp(math.log(1.5) + a_h - d_a + rng.normal(0, 0.06))
                la = math.exp(math.log(1.2) + a_a - d_h + rng.normal(0, 0.06))
                e_open = rng.normal(0, 0.10, 2)
                e_close = 0.4 * e_open + rng.normal(0, 0.04, 2)
                lo = (lh * math.exp(e_open[0]), la * math.exp(e_open[1]))
                lc = (lh * math.exp(e_close[0]), la * math.exp(e_close[1]))
                g = score_grid(lh, la, rho).ravel()
                cell = rng.choice(g.size, p=g / g.sum())
                hg, ag = divmod(int(cell), MAX_GOALS + 1)
                po = market_probs(*lo, rho)
                pc = market_probs(*lc, rho)
                x12 = _odds_from_probs(po[:3], 0.05, rng)
                ou = _odds_from_probs(np.array([po[3], 1 - po[3]]), 0.06, rng)
                c12 = _odds_from_probs(pc[:3], 0.025, rng)
                cou = _odds_from_probs(np.array([pc[3], 1 - pc[3]]), 0.03, rng)
                matches.append(Match(
                    league=div, season=season, date=date, home=teams[h], away=teams[a],
                    fthg=hg, ftag=ag, odds_h=float(x12[0]), odds_d=float(x12[1]), odds_a=float(x12[2]),
                    odds_over=float(ou[0]), odds_under=float(ou[1]),
                    close_h=float(c12[0]), close_d=float(c12[1]), close_a=float(c12[2]),
                    close_over=float(cou[0]), close_under=float(cou[1]),
                    true_lh=lh, true_la=la, true_rho=rho))
    if len(matches) > n_target:
        drop = set(rng.choice(len(matches), len(matches) - n_target, replace=False).tolist())
        matches = [m for i, m in enumerate(matches) if i not in drop]
    return matches


def load(kind: str = "synthetic", path: str | None = None, seed: int = 7) -> list[Match]:
    if kind == "synthetic":
        return synthetic_dataset(seed)
    if kind == "csv":
        return load_csv_dir(path or DEFAULT_RAW_DIR)
    raise ValueError(f"unknown data kind {kind!r}")


def implied(m: Match) -> dict:
    """Margin-free probabilities from a match's odds (opening and closing)."""
    out = {"x12": implied_probs(m.odds_h, m.odds_d, m.odds_a)}
    if m.odds_over and m.odds_under:
        out["over"] = float(implied_probs(m.odds_over, m.odds_under)[0])
    if m.close_h:
        out["close_x12"] = implied_probs(m.close_h, m.close_d, m.close_a)
    if m.close_over and m.close_under:
        out["close_over"] = float(implied_probs(m.close_over, m.close_under)[0])
    return out
