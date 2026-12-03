"""Float64 reference model of one cluster: anchored LMSR, trade guards, fees,
solvency and settlement.

State index w: bit i of w is 1 when leg i resolves YES. Outcome sets are
Python ints used as bitmaps over states (bit w set = the set pays in state w),
the same layout as the onchain 256-bit bitmap.

Amounts are USDC floats; one share pays 1 USDC at settlement.

Pricing uses a lean vector theta, one value per state:

    p_w = base_w e^{theta_w} / sum_j base_j e^{theta_j}

A trade of x shares on S at depth b(t) adds x / b(t) to theta on S, and x to
the liability L on S. With fixed b, theta = L / b and this is plain LMSR. When
b shrinks toward kickoff the prices stay put and only later trades see the
smaller depth. L (not theta) drives the exposure limit, solvency, settlement
and void accounting.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from functools import lru_cache

import numpy as np


@dataclass(frozen=True)
class Params:
    p_min: float = 0.001          # prior floor per valid state
    depth_mult: float = 5.0       # b0 = depth_mult * deposit / ln(1/p_min)
    beta_min: float = 0.35        # floor of the b(t) schedule
    decay: bool = True            # False keeps b = b0 for the whole window
    max_trade_frac: float = 0.25  # |x| <= frac * b(t)
    exposure_frac: float | None = 0.35  # L_w + x <= frac * cash_before; None disables
    base_fee: float = 0.025
    size_fee: float = 0.05        # per b of trade size
    fee_cap: float = 0.10
    surcharge_max: float = 0.025
    surcharge_start: float = 0.5
    vault_fee_share: float = 0.80
    integrator_share: float = 0.5  # share of the protocol cut paid to a routing integrator
    min_trade: float = 1.0
    # Quote from L / b(t) instead of the lean vector: the spec's original
    # wording, kept only to show why it was replaced (prices drift as b decays).
    recompute_from_liability: bool = False

    @classmethod
    def no_fees(cls, **kw) -> "Params":
        kw = {"base_fee": 0.0, "size_fee": 0.0, "fee_cap": 0.0, "surcharge_max": 0.0, **kw}
        return cls(**kw)

    @classmethod
    def v01(cls, **kw) -> "Params":
        """Shallow fixed-base LMSR (v0.1): depth 1, no exposure limit, no fees."""
        kw = {"depth_mult": 1.0, "exposure_frac": None, **kw}
        return cls.no_fees(**kw)


class TradeRefused(Exception):
    """A trade the program would reject outright."""


@dataclass
class TradeResult:
    side: str              # "buy" or "sell"
    mask: int
    requested: float       # shares asked for (signed; sells negative)
    shares: float          # shares executed (signed)
    cost: float            # LMSR cost, negative for sells
    fee: float
    vault_fee: float
    protocol_fee: float
    integrator_fee: float
    trader_cash: float     # cash flow to the trader: -(cost + fee) on buys, |cost| - fee on sells
    price_before: float
    price_after: float
    clipped: bool


@dataclass
class Position:
    owner: str
    mask: int
    shares: float = 0.0
    net_cost: float = 0.0   # sum of LMSR costs, fees excluded
    fees_paid: float = 0.0
    paid: float = 0.0       # total cash paid in (cost + fee on buys)
    received: float = 0.0   # total cash received from sells


@lru_cache(maxsize=65536)
def _mask_array(mask: int, n: int) -> np.ndarray:
    a = np.array([(mask >> w) & 1 for w in range(n)], dtype=bool)
    a.setflags(write=False)
    return a


def mask_to_array(mask: int, n: int) -> np.ndarray:
    return _mask_array(mask, n)


def array_to_mask(arr) -> int:
    m = 0
    for w, v in enumerate(arr):
        if v:
            m |= 1 << w
    return m


def states_of(mask: int) -> list[int]:
    out, w = [], 0
    while mask:
        if mask & 1:
            out.append(w)
        mask >>= 1
        w += 1
    return out


def leg_set(k: int, leg: int, yes: bool = True) -> int:
    """All states (valid or not) where `leg` resolves YES (or NO)."""
    m = 0
    for w in range(1 << k):
        if ((w >> leg) & 1) == int(yes):
            m |= 1 << w
    return m


def outcome_set(k: int, conds, valid_mask: int | None = None, legs: list[str] | None = None) -> int:
    """Build an outcome set from leg conditions joined by AND.

    `conds` is a dict {leg: bool}, a list of (leg, bool), or a string such as
    "leg0 YES AND leg1 NO" / "HOME YES AND OVER25 NO". Legs are indices or
    names from `legs`. The result is restricted to valid states.
    """
    if isinstance(conds, str):
        items = []
        for part in conds.replace("&", " AND ").split(" AND "):
            toks = part.split()
            if not toks:
                continue
            if len(toks) != 2 or toks[1].upper() not in ("YES", "NO"):
                raise ValueError(f"bad condition: {part!r}")
            items.append((toks[0], toks[1].upper() == "YES"))
        conds = items
    elif isinstance(conds, dict):
        conds = list(conds.items())
    full = (1 << (1 << k)) - 1
    m = full if valid_mask is None else valid_mask
    for leg, yes in conds:
        if isinstance(leg, str):
            if legs is not None and leg in legs:
                leg = legs.index(leg)
            elif leg.lower().startswith("leg"):
                leg = int(leg[3:])
            else:
                raise ValueError(f"unknown leg {leg!r}")
        m &= leg_set(k, int(leg), bool(yes))
    return m


def union(*masks: int) -> int:
    m = 0
    for x in masks:
        m |= x
    return m


class Cluster:
    """One cluster of k legs backed by one vault."""

    def __init__(
        self,
        k: int,
        base,
        valid=None,
        deposit: float = 0.0,
        t_open: float = 0.0,
        t_close: float = 1.0,
        params: Params | None = None,
        legs: list[str] | None = None,
        lp: str = "lp",
    ):
        if not 1 <= k <= 8:
            raise ValueError("k must be in 1..8")
        self.k = k
        self.n = 1 << k
        self.params = params or Params()
        self.legs = list(legs) if legs else [f"leg{i}" for i in range(k)]
        if valid is None:
            self.valid = np.ones(self.n, dtype=bool)
        elif isinstance(valid, int):
            self.valid = mask_to_array(valid, self.n).copy()
        else:
            self.valid = np.asarray(valid, dtype=bool).copy()
        self.valid_mask = array_to_mask(self.valid)
        self.base = self._check_base(base)
        self.L = np.zeros(self.n)
        self.theta = np.zeros(self.n)   # lean, natural-log units
        self.cash = 0.0
        self.protocol_fees = 0.0
        self.integrator_fees: dict[str, float] = {}
        self.lp_deposits: dict[str, float] = {}
        self.positions: dict[tuple[str, int], Position] = {}
        self.t_open = t_open
        self.t_close = t_close
        self.t = t_open
        self.b0 = 0.0
        self.status = "funding"
        self.realized: int | None = None
        self.trade_count = 0
        self.volume = 0.0
        if deposit > 0:
            self.deposit_liquidity(lp, deposit)
            self.open()

    # ---- setup -------------------------------------------------------------

    def _check_base(self, base) -> np.ndarray:
        b = np.asarray(base, dtype=float).copy()
        if b.shape != (self.n,):
            raise ValueError("base must have 2^k entries")
        if np.any(b[~self.valid] != 0):
            raise ValueError("base must be zero on invalid states")
        if abs(b.sum() - 1.0) > 1e-9:
            raise ValueError(f"base must sum to 1 (got {b.sum()!r})")
        if np.any(b[self.valid] < self.params.p_min * (1 - 1e-9)):
            raise ValueError("every valid state needs base >= p_min")
        return b

    def deposit_liquidity(self, lp: str, amount: float) -> None:
        if self.status != "funding":
            raise TradeRefused("deposits only while funding")
        if amount <= 0:
            raise ValueError("deposit must be positive")
        self.lp_deposits[lp] = self.lp_deposits.get(lp, 0.0) + amount
        self.cash += amount

    def open(self) -> None:
        if self.status != "funding" or self.cash <= 0:
            raise TradeRefused("cannot open")
        p = self.params
        self.b0 = p.depth_mult * self.cash / math.log(1.0 / p.p_min)
        self.deposit_total = self.cash
        self.status = "open"

    def update_base(self, new_base, max_move: float | None = None, clamp: bool = False) -> None:
        """Keeper posts a new base. With max_move = r, each valid state's ratio
        new/old must lie in [1/(1+r), 1+r] (the onchain check with
        max_base_move_bps); out-of-range moves are refused, or clamped and
        renormalised when clamp=True. The base is stored normalised; prices do
        not depend on its scale."""
        nb = np.asarray(new_base, dtype=float).copy()
        if max_move is not None:
            lo = self.base / (1 + max_move)
            hi = self.base * (1 + max_move)
            out = self.valid & ((nb < lo - 1e-15) | (nb > hi + 1e-15))
            if np.any(out):
                if not clamp:
                    raise TradeRefused("base move exceeds bound")
                from .correlation import apply_floor
                nb = np.clip(nb, lo, hi)
                nb = apply_floor(nb, self.valid, self.params.p_min)
        self.base = self._check_base(nb)

    # ---- pricing -----------------------------------------------------------

    def b(self, t: float | None = None) -> float:
        t = self.t if t is None else t
        p = self.params
        if not p.decay or self.t_close <= self.t_open:
            return self.b0
        frac = (self.t_close - t) / (self.t_close - self.t_open)
        frac = min(max(frac, 0.0), 1.0)
        return self.b0 * max(p.beta_min, math.sqrt(frac))

    def set_time(self, t: float) -> None:
        if t < self.t:
            raise ValueError("time cannot go backwards")
        self.t = t

    def prices(self) -> np.ndarray:
        lean = self.L / self.b() if self.params.recompute_from_liability else self.theta
        z = np.where(self.valid, lean, -np.inf)
        z = z - z[self.valid].max()
        w = self.base * np.exp(z)
        return w / w.sum()

    def price(self, mask: int) -> float:
        return float(self.prices()[mask_to_array(mask, self.n)].sum())

    def marginals(self) -> np.ndarray:
        p = self.prices()
        return np.array([p[mask_to_array(leg_set(self.k, i), self.n)].sum() for i in range(self.k)])

    @staticmethod
    def lmsr_cost(P: float, x: float, b: float) -> float:
        """b * ln(1 - P + P e^{x/b})."""
        r = x / b
        if r > 30:  # large buys: factor out e^{x/b} to avoid overflow
            return b * (r + math.log(P) + math.log1p((1 - P) / P * math.exp(-r)))
        return b * math.log1p(P * math.expm1(r))

    @staticmethod
    def shares_for_cost(P: float, c: float, b: float) -> float:
        """Inverse of lmsr_cost. c > 0 buys; c < 0 sells and receives |c|.
        Returns -inf when a sell amount can never be reached."""
        if c / b > 50:  # e^{c/b} dominates; avoids overflow
            return c - b * math.log(P)
        arg = 1.0 + math.expm1(c / b) / P
        if arg <= 0:
            return -math.inf
        return b * math.log(arg)

    def fee_rate(self, x: float, b: float, buy: bool, u: float = 0.0) -> float:
        p = self.params
        rate = min(p.base_fee + p.size_fee * abs(x) / b, p.fee_cap)
        if buy and p.surcharge_max > 0:
            ramp = (min(u, 1.0) - p.surcharge_start) / (1.0 - p.surcharge_start)
            rate += p.surcharge_max * min(max(ramp, 0.0), 1.0)
        return rate

    def check_outcome_set(self, mask: int) -> np.ndarray:
        if mask <= 0 or mask >> self.n:
            raise TradeRefused("outcome set out of range")
        if mask & ~self.valid_mask:
            raise TradeRefused("outcome set contains invalid states")
        if mask & self.valid_mask == self.valid_mask:
            raise TradeRefused("outcome set must leave out a valid state")
        return mask_to_array(mask, self.n)

    def max_liability(self) -> float:
        return max(0.0, float(self.L[self.valid].max()))

    def exposure_cap(self, cash: float | None = None) -> float | None:
        f = self.params.exposure_frac
        return None if f is None else f * (self.cash if cash is None else cash)

    # ---- trading -----------------------------------------------------------

    def quote_buy(self, mask: int, shares: float | None = None, amount: float | None = None,
                  t: float | None = None) -> dict:
        """Everything a buy would do, without changing state. Raises TradeRefused."""
        if self.status != "open":
            raise TradeRefused("cluster not open")
        S = self.check_outcome_set(mask)
        p = self.params
        b = self.b(t)
        P = float(self.prices()[S].sum())
        if (shares is None) == (amount is None):
            raise ValueError("give exactly one of shares or amount")
        x = shares if shares is not None else self.shares_for_cost(P, amount, b)
        if not x > 0:
            raise TradeRefused("buy size must be positive")
        requested = x
        x = min(x, p.max_trade_frac * b)                       # guard 1
        cash_before = self.cash
        l_max_s = float(self.L[S].max())
        u = 0.0
        by_exposure = False
        if p.exposure_frac is not None:                         # guard 2
            cap = p.exposure_frac * cash_before
            room = cap - l_max_s
            if room <= 0:
                raise TradeRefused("exposure limit reached")
            by_exposure = room < x
            x = min(x, room)
            u = (l_max_s + x) / cap
        # With exposure_frac <= 1 the limit already implies solvency after a buy
        # (cash only grows, L_S + x <= cap <= cash). Without it, clip here too.
        if p.exposure_frac is None or p.exposure_frac > 1:
            def solvent(xx: float) -> bool:
                c = self.lmsr_cost(P, xx, b)
                f = self.fee_rate(xx, b, True, u) * c
                return cash_before + c + p.vault_fee_share * f >= max(l_max_s + xx, self.max_liability()) - 1e-9
            if not solvent(x):
                lo, hi = 0.0, x
                for _ in range(100):
                    mid = 0.5 * (lo + hi)
                    if solvent(mid):
                        lo = mid
                    else:
                        hi = mid
                x = lo
                if x <= 0:
                    raise TradeRefused("buy would break solvency")
        cost = self.lmsr_cost(P, x, b)
        rate = self.fee_rate(x, b, True, u)
        fee = rate * cost
        if cost < p.min_trade:                                  # guard 4
            # the room left under the cap is too small to trade: report the cap
            raise TradeRefused("exposure limit reached" if by_exposure else "below minimum trade")
        return dict(S=S, b=b, P=P, requested=requested, x=x, cost=cost, fee=fee, rate=rate,
                    clipped=x < requested * (1 - 1e-12))

    def buy(self, owner: str, mask: int, shares: float | None = None, amount: float | None = None,
            max_total: float | None = None, integrator: str | None = None,
            t: float | None = None) -> TradeResult:
        if t is not None:
            self.set_time(t)
        q = self.quote_buy(mask, shares, amount)
        if max_total is not None and q["cost"] + q["fee"] > max_total * (1 + 1e-12) + 1e-12:
            raise TradeRefused("slippage: total above max")           # guard 5
        return self._apply(owner, mask, q, +1, integrator)

    def quote_sell(self, owner: str, mask: int, shares: float | None = None,
                   amount: float | None = None, t: float | None = None) -> dict:
        if self.status != "open":
            raise TradeRefused("cluster not open")
        S = self.check_outcome_set(mask)
        pos = self.positions.get((owner, mask))
        if pos is None or pos.shares <= 0:
            raise TradeRefused("no position to sell")
        p = self.params
        b = self.b(t)
        P = float(self.prices()[S].sum())
        if shares is None and amount is None:
            shares = pos.shares
        if shares is not None and amount is not None:
            raise ValueError("give at most one of shares or amount")
        x = -abs(shares) if shares is not None else self.shares_for_cost(P, -abs(amount), b)
        requested = x
        # Asking for the whole position is exempt from the minimum even when
        # the size cap cuts it, so a big position on a cheap state can always
        # be wound down (same rule as the program).
        wants_all = -x >= pos.shares
        x = max(x, -p.max_trade_frac * b)                       # guard 1
        closing = False
        if -x >= pos.shares:                                    # guard 3a
            x = -pos.shares
            closing = True

        others = ~S & self.valid

        def solvent(xx: float) -> bool:
            c = self.lmsr_cost(P, xx, b)
            f = self.fee_rate(xx, b, False) * -c
            cash2 = self.cash + c + p.vault_fee_share * f
            m_in = float((self.L[S] + xx).max())
            m_out = float(self.L[others].max()) if others.any() else -math.inf
            return cash2 >= max(m_in, m_out, 0.0) - 1e-9

        if not solvent(x):                                      # guard 3b
            lo, hi = 0.0, -x
            for _ in range(100):
                mid = 0.5 * (lo + hi)
                if solvent(-mid):
                    lo = mid
                else:
                    hi = mid
            x = -lo
            closing = False
            if -x < 1e-9:
                raise TradeRefused("sell would break solvency")
        cost = self.lmsr_cost(P, x, b)
        rate = self.fee_rate(x, b, False)
        fee = rate * -cost
        if -cost < p.min_trade and not (closing or wants_all):  # guard 4
            raise TradeRefused("below minimum trade")
        return dict(S=S, b=b, P=P, requested=requested, x=x, cost=cost, fee=fee, rate=rate,
                    clipped=x > requested * (1 - 1e-12) + 1e-15, closing=closing)

    def sell(self, owner: str, mask: int, shares: float | None = None, amount: float | None = None,
             min_proceeds: float | None = None, integrator: str | None = None,
             t: float | None = None) -> TradeResult:
        if t is not None:
            self.set_time(t)
        q = self.quote_sell(owner, mask, shares, amount)
        proceeds = -q["cost"] - q["fee"]
        if min_proceeds is not None and proceeds < min_proceeds * (1 - 1e-12) - 1e-12:
            raise TradeRefused("slippage: proceeds below min")       # guard 5
        res = self._apply(owner, mask, q, -1, integrator)
        if q.get("closing"):
            self.positions[(owner, mask)].shares = 0.0
        return res

    def _apply(self, owner: str, mask: int, q: dict, sign: int, integrator: str | None) -> TradeResult:
        p = self.params
        S, x, cost, fee = q["S"], q["x"], q["cost"], q["fee"]
        vault_fee = p.vault_fee_share * fee
        protocol_all = fee - vault_fee
        integ = protocol_all * p.integrator_share if integrator else 0.0
        self.cash += cost + vault_fee
        self.protocol_fees += protocol_all - integ
        if integrator:
            self.integrator_fees[integrator] = self.integrator_fees.get(integrator, 0.0) + integ
        self.L[S] += x
        self.theta[S] += x / q["b"]
        pos = self.positions.setdefault((owner, mask), Position(owner, mask))
        pos.shares += x
        pos.net_cost += cost
        pos.fees_paid += fee
        if sign > 0:
            trader_cash = -(cost + fee)
            pos.paid += cost + fee
        else:
            trader_cash = -cost - fee
            pos.received += trader_cash
        self.trade_count += 1
        self.volume += abs(cost)
        self.assert_solvent()
        price_after = float(self.prices()[S].sum())
        return TradeResult("buy" if sign > 0 else "sell", mask, q["requested"], x, cost, fee,
                           vault_fee, protocol_all - integ, integ, trader_cash, q["P"], price_after,
                           q["clipped"])

    def shares_for_budget(self, mask: int, budget: float, t: float | None = None) -> float:
        """Offchain helper: largest buy whose cost + fee fits in `budget`,
        respecting the guards. The trade itself is then sent by shares with
        max_total = budget. Returns 0 if nothing fits."""
        S = self.check_outcome_set(mask)
        p = self.params
        b = self.b(t)
        P = float(self.prices()[S].sum())
        cap = p.max_trade_frac * b
        l_max_s = float(self.L[S].max())
        ecap = None
        if p.exposure_frac is not None:
            ecap = p.exposure_frac * self.cash
            cap = min(cap, ecap - l_max_s)
        if cap <= 0:
            return 0.0

        def total(x: float) -> float:
            u = (l_max_s + x) / ecap if ecap else 0.0
            c = self.lmsr_cost(P, x, b)
            return c * (1 + self.fee_rate(x, b, True, u))

        if total(cap) <= budget:
            return cap
        lo, hi = 0.0, min(cap, self.shares_for_cost(P, budget, b))
        for _ in range(60):
            mid = 0.5 * (lo + hi)
            if total(mid) <= budget:
                lo = mid
            else:
                hi = mid
        return lo

    # ---- invariants and settlement ----------------------------------------

    def assert_solvent(self) -> None:
        worst = self.max_liability()
        if self.cash < worst - 1e-7 * max(1.0, worst):
            raise AssertionError(f"solvency broken: cash {self.cash} < max L {worst}")

    def lp_value(self, w: int) -> float:
        """What LPs would withdraw if state w were realized now."""
        return self.cash - float(self.L[w])

    def lp_pnl_by_state(self) -> np.ndarray:
        out = np.full(self.n, np.nan)
        out[self.valid] = self.cash - self.L[self.valid] - self.deposit_total
        return out

    def close(self) -> None:
        if self.status == "open":
            self.status = "closed"

    def resolve(self, outcome) -> dict:
        """Settle on leg results (list of bools, leg i -> bit i) or a state index.
        An invalid realized state voids the cluster."""
        if self.status in ("settled", "void"):
            raise TradeRefused("already resolved")
        self.status = "closed"
        if isinstance(outcome, (list, tuple)):
            w = sum(1 << i for i, r in enumerate(outcome) if r)
        else:
            w = int(outcome)
        if not self.valid[w]:
            return self.void()
        self.realized = w
        self.status = "settled"
        payouts = {}
        for key, pos in self.positions.items():
            if (pos.mask >> w) & 1 and pos.shares > 0:
                payouts[key] = pos.shares
        lp_total = self.cash - float(self.L[w])
        return dict(status="settled", state=w, payouts=payouts, lp_total=lp_total,
                    lp=self._lp_split(lp_total), protocol_fees=self.protocol_fees)

    def void(self) -> dict:
        self.status = "void"
        refunds = {key: max(pos.net_cost, 0.0) for key, pos in self.positions.items()}
        owed = sum(refunds.values())
        if owed > self.cash and owed > 0:
            scale = self.cash / owed
            refunds = {k: v * scale for k, v in refunds.items()}
            owed = self.cash
        lp_total = self.cash - owed
        return dict(status="void", refunds=refunds, lp_total=lp_total,
                    lp=self._lp_split(lp_total), protocol_fees=self.protocol_fees)

    def _lp_split(self, total: float) -> dict[str, float]:
        dep = sum(self.lp_deposits.values())
        return {lp: total * d / dep for lp, d in self.lp_deposits.items()}

    def lp_max_loss_bound(self) -> float:
        """v0.1 fixed-base reference bound b0 * ln(1/p_min)."""
        return self.b0 * math.log(1.0 / self.params.p_min)
