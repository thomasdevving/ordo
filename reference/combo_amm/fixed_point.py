"""Bit-exact mirror of the onchain integer math (crates/amm-math).

Q62 fixed point: a value v is stored as round(v * 2^62). Every function here
follows the Rust code step by step, including the rounding of each shift and
division, so outputs can be compared integer for integer:

  * `>>` on signed values is an arithmetic shift (floor), as in Rust i128.
  * Rust `/` on i128 truncates toward zero; `_tdiv` reproduces that.
  * u128/i128/u64/i64 range checks raise OverflowError where Rust would
    overflow (the program builds with overflow checks on) or return an error.

Units: shares and USDC in base units (1 share = 1_000_000 units = 1 USDC).
Prices are u64 summing to 2^63; set prices are Q62; lean is i64 in Q40.
"""

from __future__ import annotations

from decimal import Decimal, localcontext
from fractions import Fraction

SHIFT = 62
ONE = 1 << SHIFT
TABLE_SHIFT = SHIFT - 6
REM_MASK = (1 << TABLE_SHIFT) - 1
FRAC_MASK = ONE - 1
PRICE_ONE = 1 << 63
U128 = 1 << 128
I128_MAX = (1 << 127) - 1
I128_MIN = -(1 << 127)
U64 = 1 << 64
I64_MAX = (1 << 63) - 1
I64_MIN = -(1 << 63)
TABLE_PRECISION = 40  # decimal digits used to build the tables


def _q(v: Decimal) -> int:
    # to_integral_value rounds half-even under the default context.
    return int((v * (Decimal(2) ** SHIFT)).to_integral_value())


def build_tables(prec: int = TABLE_PRECISION) -> dict:
    with localcontext() as ctx:
        ctx.prec = prec
        ln2 = Decimal(2).ln()
        exp2 = [_q(Decimal(2) ** (Decimal(j) / 64)) for j in range(64)]
        lnt = [_q((1 + Decimal(j) / 64).ln()) for j in range(64)]
        inv = [_q(1 / (1 + Decimal(j) / 64)) for j in range(64)]
        neg = [_q(Decimal(2) ** (-Decimal(j) / 1024)) for j in range(1024)]
        return dict(EXP2_TABLE=exp2, LN_TABLE=lnt, INV_TABLE=inv, NEG_EXP2_TABLE=neg,
                    LN2=_q(ln2), LOG2_E=_q(1 / ln2))


_T = build_tables()
EXP2_TABLE: list[int] = _T["EXP2_TABLE"]           # 2^(j/64)
LN_TABLE: list[int] = _T["LN_TABLE"]               # ln(1 + j/64)
INV_TABLE: list[int] = _T["INV_TABLE"]             # 1 / (1 + j/64)
NEG_EXP2_TABLE: list[int] = _T["NEG_EXP2_TABLE"]   # 2^(-j/1024), u64
LN2: int = _T["LN2"]
LOG2_E: int = _T["LOG2_E"]
INV_K = [0] + [ONE // k for k in range(1, 8)]  # 1/k in Q62, floored


def _u128(v: int) -> int:
    if not 0 <= v < U128:
        raise OverflowError("u128 overflow")
    return v


def _i128(v: int) -> int:
    if not I128_MIN <= v <= I128_MAX:
        raise OverflowError("i128 overflow")
    return v


def _tdiv(a: int, b: int) -> int:
    """Rust integer division: truncate toward zero."""
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b > 0) else -q


def mul(a: int, b: int) -> int:
    """(a * b) >> 62 on u128."""
    return _u128(_u128(a) * _u128(b)) >> SHIFT


def ratio(a: int, b: int) -> int:
    return _u128(a << SHIFT) // b


def mul_wide(a: int, b: int) -> int | None:
    """a * b >> 62 for a <= 2^63 and any b, split so no u128 product
    overflows. None where Rust's checked arithmetic fails."""
    hi = (b >> SHIFT) * a
    if hi >= U128:
        return None
    lo = mul(a, b & (ONE - 1))
    out = hi + lo
    return out if out < U128 else None


def div_wide(a: int, b: int) -> int:
    """a / b in Q62 for any a (a and b in the same units)."""
    if a < (1 << 65):
        return (a << SHIFT) // b
    q, r = divmod(a, b)
    tail = (r << SHIFT) // b if r < (1 << 65) else r // max(b >> SHIFT, 1)
    return _u128((q << SHIFT) + tail)


def exp2(y: int) -> int | None:
    """2^y for y in Q62. None if the result does not fit in u128."""
    _i128(y)
    n = y >> SHIFT
    f = y & FRAC_MASK
    j = f >> TABLE_SHIFT
    r = f & REM_MASK
    z = mul(r, LN2)
    s = ONE
    for k in range(6, 0, -1):          # e^z by Horner, 6 terms
        s = ONE + mul(mul(z, s), INV_K[k])
    m = mul(EXP2_TABLE[j], s)
    if n >= 0:
        if n > 64:
            return None
        return _u128(m << n)
    if n <= -128:
        return 0
    return m >> (-n)


NEG_SHIFT = SHIFT - 10
NEG_MASK = (1 << NEG_SHIFT) - 1
U64_MASK = (1 << 64) - 1


def _u64(v: int) -> int:
    if not 0 <= v < U64:
        raise OverflowError("u64 overflow")
    return v


def exp2_neg(y: int) -> int:
    """2^-y for y >= 0 in Q62 (the quote hot path): a 1024-entry table and the
    cubic 1 - z + z^2/2 - z^3/6 on the remainder, square and cube in u64."""
    _u128(y)
    n = y >> SHIFT
    if n >= 64:
        return 0
    f = y & (ONE - 1)
    j = f >> NEG_SHIFT
    z = _u64(mul(f & NEG_MASK, LN2))     # Q62, below 2^52
    zq = z >> 20                         # Q42, below 2^32
    z2q = _u64(zq * zq)                  # Q84
    z3 = _u64((z2q >> 32) * zq) >> 32    # Q62
    s = _u64(_u64(_u64(ONE - z) + ((z2q >> 22) >> 1)) - z3 // 6)
    return mul(NEG_EXP2_TABLE[j], s) >> n


def exp(x: int) -> int | None:
    """e^x for x in Q62. Inputs below -88 return 0, above 88 return None."""
    limit = 88 * ONE
    if x < -limit:
        return 0
    if x > limit:
        return None
    if abs(x) < (1 << 64):
        y = _i128(x * LOG2_E) >> SHIFT
    else:
        y = _i128((x >> 8) * LOG2_E) >> (SHIFT - 8)
    return exp2(y)


def ln(v: int) -> int | None:
    """Natural log of v (Q62, v > 0), in Q62."""
    if v == 0:
        return None
    _u128(v)
    k = v.bit_length() - 1 - SHIFT
    m = v >> k if k >= 0 else v << (-k)
    j = (m - ONE) >> TABLE_SHIFT
    base = ONE + (j << TABLE_SHIFT)
    t = mul(m - base, INV_TABLE[j])
    pw, acc = t, 0
    for i in range(1, 8):              # ln(1+t), 7 terms
        term = mul(pw, INV_K[i])
        acc = acc + term if i % 2 == 1 else acc - term
        pw = mul(pw, t)
    return _i128(k * LN2 + LN_TABLE[j] + acc)


# ---- LMSR (crates/amm-math/src/lmsr.rs) -----------------------------------

LEAN_SHIFT = 40
LEAN_ONE = 1 << LEAN_SHIFT
CUTOFF = 44 << LEAN_SHIFT   # states this far below the top lean get weight 0


class MathError(Exception):
    pass


def _contains(mask: int, w: int) -> bool:
    return (mask >> w) & 1 == 1


def lean_delta(x: int, b: int) -> int:
    """Lean (Q40) added to every state in S by x shares at depth b, rounded
    away from zero."""
    if b == 0:
        raise MathError("ZeroLiquidity")
    num = _i128(x << LEAN_SHIFT)
    q = _tdiv(num + b - 1, b) if num >= 0 else _tdiv(num - b + 1, b)
    if not I64_MIN <= q <= I64_MAX:
        raise MathError("Overflow")
    return q


def lean_max(base, lean, valid: int) -> int:
    m = None
    for w, (bw, l) in enumerate(zip(base, lean)):
        if bw > 0 and _contains(valid, w) and (m is None or l > m):
            m = l
    if m is None:
        raise MathError("EmptyBook")
    return m


def exp_neg_lean(d: int) -> int:
    """e^-d for d >= 0 in Q40, as Q62 (Rust ExpCache::get; the cache only
    memoises, it does not change results)."""
    return exp2_neg((d * LOG2_E) >> LEAN_SHIFT)


def quote(base: list[int], lean: list[int], valid: int) -> tuple[list[int], int]:
    """Price of every state (u64, sum <= 2^63) and their sum."""
    top = lean_max(base, lean, valid)
    out, total = [], 0
    for w in range(len(base)):
        if _contains(valid, w) and base[w] > 0:
            d = top - lean[w]
            weight = 0 if d > CUTOFF else (base[w] * exp_neg_lean(d)) >> SHIFT
        else:
            weight = 0
        out.append(weight)
        total += weight
    if total == 0:
        raise MathError("EmptyBook")
    inv = (1 << 127) // total
    prices = [(wt * inv) >> 64 for wt in out]
    return prices, sum(prices)


def set_probability(base, lean, valid: int, mask: int, top: int | None = None) -> int:
    """P(S) in Q62 straight from base and lean (onchain hot path).
    `top` is the largest valid lean if already known (set_probability_with_max)."""
    if top is None:
        top = lean_max(base, lean, valid)
    total = inside = 0
    for w, (bw, l) in enumerate(zip(base, lean)):
        if bw == 0 or not _contains(valid, w):
            continue
        d = top - l
        if d > CUTOFF:
            continue
        weight = (bw * exp_neg_lean(d)) >> SHIFT
        total += weight
        if _contains(mask, w):
            inside += weight
    if total == 0:
        raise MathError("EmptyBook")
    return (inside << SHIFT) // total


def set_price(prices: list[int], price_sum: int, mask: int) -> int:
    s = sum(p for w, p in enumerate(prices) if _contains(mask, w))
    return (s << SHIFT) // price_sum


def trade_cost(p: int, x: int, b: int) -> int:
    """LMSR cost of x shares (x < 0 sells) at set price p (Q62), base units.
    Rounded up plus one unit, so the vault never loses to rounding."""
    if x == 0:
        return 0
    arg = _tdiv(_i128(x << SHIFT), b)
    e = exp(arg)
    if e is None:
        raise MathError("Overflow")
    pe = mul_wide(p, e)
    if pe is None or p > ONE or (ONE - p) + pe >= U128:
        raise MathError("Overflow")
    inner = (ONE - p) + pe
    l = ln(inner)
    if l is None:
        raise MathError("Overflow")
    raw = _i128(b * l)
    c = (raw + ONE - 1) >> SHIFT
    c += 1
    if not I64_MIN <= c <= I64_MAX:
        raise MathError("Overflow")
    return c


def shares_for_cost(p: int, c: int, b: int) -> int | None:
    """Shares for a pre-fee LMSR cost c (c < 0 sells). Floor. None when a
    sell asks for more than the position could ever return."""
    if c == 0 or p == 0:
        return 0
    arg = _tdiv(_i128(c << SHIFT), b)
    e = exp(arg)
    if e is None:
        raise MathError("Overflow")
    num = e - ONE + p
    if num <= 0:
        return None
    r = div_wide(num, p)
    l = ln(r)
    if l is None:
        raise MathError("Overflow")
    x = _i128(b * l) >> SHIFT
    if not I64_MIN <= x <= I64_MAX:
        raise MathError("Overflow")
    return x


def isqrt(v: int) -> int:
    if v < 2:
        return v
    x = 1 << ((v.bit_length() + 1) // 2)
    while True:
        y = (x + v // x) >> 1
        if y >= x:
            return x
        x = y


def liquidity_at(b0: int, t_open: int, t_close: int, now: int, beta_min_bps: int) -> int:
    floor = b0 * beta_min_bps // 10_000
    if now <= t_open or t_close <= t_open:
        return b0
    if now >= t_close:
        return floor
    rem = t_close - now
    span = t_close - t_open
    scaled = isqrt(_u128(_u128(b0 * b0) // span * rem))
    return min(max(scaled, floor), b0)


def opening_liquidity(deposit: int, depth_mult: int, p_min_ppm: int) -> int:
    inv = ratio(1_000_000, p_min_ppm)
    ln_inv = ln(inv)
    if ln_inv is None:
        raise MathError("Overflow")
    if ln_inv <= 0:
        raise MathError("Unreachable")
    b0 = _u128((deposit * depth_mult) << SHIFT) // ln_inv
    if b0 >= U64:
        raise MathError("Overflow")
    return b0


# ---- fees (crates/amm-math/src/fees.rs) -----------------------------------

BPS = 10_000


def fee_rate_micro_bps(shares: int, b: int, debt_after: int, exposure_cap: int,
                       base_fee_bps: int = 250, size_fee_bps: int = 500, fee_cap_bps: int = 1000,
                       surcharge_max_bps: int = 250, surcharge_start_bps: int = 5000) -> int:
    """Fee rate in bps * 1e6. debt_after/exposure_cap are 0 for sells."""
    size = size_fee_bps * 1_000_000 * shares // max(b, 1)
    capped = min(base_fee_bps * 1_000_000 + size, fee_cap_bps * 1_000_000)
    surcharge = 0
    if exposure_cap != 0:
        u = min(debt_after * 1_000_000 // exposure_cap, 1_000_000)
        start = surcharge_start_bps * 100
        if not (u <= start or start >= 1_000_000):
            ramp = (u - start) * 1_000_000 // (1_000_000 - start)
            surcharge = surcharge_max_bps * ramp
    return capped + surcharge


def fee_amount(rate_micro_bps: int, notional: int) -> int:
    denom = BPS * 1_000_000
    return -(-(notional * rate_micro_bps) // denom)  # ceil


def fee_split(total: int, vault_bps: int = 8000, integrator_bps: int = 5000,
              has_integrator: bool = False) -> dict:
    protocol_all = total * (BPS - vault_bps) // BPS
    integrator = protocol_all * integrator_bps // BPS if has_integrator else 0
    return dict(total=total, vault=total - protocol_all, protocol=protocol_all - integrator,
                integrator=integrator)


# ---- conversions -----------------------------------------------------------

def base_to_u64(base, total: int = PRICE_ONE) -> list[int]:
    """Float base vector -> u64 entries summing exactly to `total`
    (largest-remainder rounding). Zero entries stay zero."""
    fr = [Fraction(float(v)) for v in base]
    s = sum(fr)
    raw = [v / s * total for v in fr]
    out = [r.numerator // r.denominator for r in raw]
    short = total - sum(out)
    order = sorted((i for i in range(len(fr)) if fr[i] > 0), key=lambda i: raw[i] - out[i], reverse=True)
    for i in order[:short]:
        out[i] += 1
    return out


def to_float(v: int) -> float:
    return v / ONE


def from_float(v: float) -> int:
    return int(round(v * ONE))
