"""Write integer test vectors from the Python mirror of the onchain math, for
the Rust crate (and the TypeScript SDK) to replay and compare exactly.

    python3 scripts/gen_vectors.py > vectors/fixed_point.json

All numbers are decimal strings to survive JSON parsers without big-int
support. "null" means the Rust function returns None / an error.
"""

import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from combo_amm import fixed_point as fp  # noqa: E402


def s(v):
    return None if v is None else str(v)


def main(seed: int = 11) -> None:
    rng = np.random.default_rng(seed)
    ONE = fp.ONE
    out = {"one": str(ONE), "price_one": str(fp.PRICE_ONE), "lean_one": str(fp.LEAN_ONE)}

    xs = [0, 1, -1, ONE, -ONE, 88 * ONE, -88 * ONE, 88 * ONE + 1, -88 * ONE - 1, (1 << 64) - 1, 1 << 64]
    xs += [int(v * ONE) for v in rng.uniform(-60, 60, 60)]
    out["exp"] = [[str(x), s(fp.exp(x))] for x in xs]

    vs = [1, 2, ONE - 1, ONE, ONE + 1, 2 * ONE, (1 << 127) - 1]
    vs += [int(v * ONE) for v in np.exp(rng.uniform(-30, 30, 60))]
    out["ln"] = [[str(v), s(fp.ln(v))] for v in vs]

    ys = [0, 1, fp.ONE - 1, fp.ONE, 63 * ONE + ONE - 1, 64 * ONE]
    ys += [int(v * ONE) for v in rng.uniform(0, 66, 80)]
    out["exp2_neg"] = [[str(y), str(fp.exp2_neg(y))] for y in ys]

    ld = []
    for _ in range(60):
        b = int(rng.integers(1, 20000)) * 1_000_000 + int(rng.integers(0, 1_000_000))
        x = int(rng.uniform(-0.3, 0.3) * b) or 1
        ld.append([str(x), str(b), str(fp.lean_delta(x, b))])
    ld += [["1", "3", str(fp.lean_delta(1, 3))], ["-1", "3", str(fp.lean_delta(-1, 3))]]
    out["lean_delta"] = ld

    mw = []
    for _ in range(40):
        a = int(rng.integers(0, 1 << 62)) * 2
        b = int(rng.integers(0, 1 << 62)) << int(rng.integers(0, 64))
        mw.append([str(a), str(b), s(fp.mul_wide(a, b))])
    out["mul_wide"] = mw
    dw = []
    for _ in range(40):
        a = int(rng.integers(1, 1 << 62)) << int(rng.integers(0, 60))
        b = int(rng.integers(1, 1 << 62))
        dw.append([str(a), str(b), str(fp.div_wide(a, b))])
    out["div_wide"] = dw

    tc = []
    for _ in range(80):
        p = int(rng.uniform(0.001, 0.999) * ONE)
        b = int(rng.integers(50, 20000)) * 1_000_000
        x = int(rng.uniform(-0.25, 0.25) * b)
        tc.append([str(p), str(x), str(b), s(fp.trade_cost(p, x, b))])
    out["trade_cost"] = tc

    sc = []
    for _ in range(60):
        p = int(rng.uniform(0.001, 0.999) * ONE)
        b = int(rng.integers(50, 20000)) * 1_000_000
        c = int(rng.uniform(-0.3, 0.3) * b)
        sc.append([str(p), str(c), str(b), s(fp.shares_for_cost(p, c, b))])
    out["shares_for_cost"] = sc

    qs = []
    for _ in range(20):
        n = 1 << int(rng.integers(2, 9))
        valid = rng.random(n) < 0.8
        valid[0] = valid[1] = True
        pf = np.where(valid, rng.dirichlet(np.ones(n)) + 0.002, 0.0)
        base = fp.base_to_u64(pf / pf.sum())
        lean = [int(v) for v in np.where(valid, rng.uniform(-5, 50, n), 0) * fp.LEAN_ONE]
        vmask = sum(1 << w for w in range(n) if valid[w])
        smask = sum(1 << w for w in range(n) if valid[w] and rng.random() < 0.5) or 1
        prices, total = fp.quote(base, lean, vmask)
        qs.append(dict(base=[str(v) for v in base], lean=[str(v) for v in lean], valid=hex(vmask),
                       set=hex(smask), prices=[str(v) for v in prices], sum=str(total),
                       set_price=str(fp.set_price(prices, total, smask)),
                       set_probability=str(fp.set_probability(base, lean, vmask, smask))))
    out["quote"] = qs

    out["liquidity_at"] = [[str(b0), "0", "86400", str(t), "3500", str(fp.liquidity_at(b0, 0, 86400, t, 3500))]
                           for b0 in (4_342_944_819, 1_000_000_000) for t in (-5, 0, 1, 3600, 43200, 77760, 86399, 86400, 90000)]
    out["opening_liquidity"] = [[str(d), "6", "1000", str(fp.opening_liquidity(d, 6, 1000))]
                                for d in (1_000_000, 5_000_000_000, 10_000_000_000, 123_456_789_012)]
    fr = []
    for _ in range(40):
        b = int(rng.integers(100, 10000)) * 1_000_000
        x = int(rng.uniform(0, 0.3) * b)
        cap = int(rng.integers(1, 5000)) * 1_000_000
        debt = int(rng.uniform(0, 1.2) * cap)
        rate = fp.fee_rate_micro_bps(x, b, debt, cap)
        notional = int(rng.integers(1, 10_000_000_000))
        fee = fp.fee_amount(rate, notional)
        split = fp.fee_split(fee, 8000, 5000, bool(rng.random() < 0.5))
        fr.append(dict(shares=str(x), b=str(b), debt_after=str(debt), exposure_cap=str(cap),
                       rate_micro_bps=str(rate), notional=str(notional), fee=str(fee),
                       split={k: (str(v) if not isinstance(v, bool) else v) for k, v in split.items()}))
    out["fees"] = fr
    json.dump(out, sys.stdout, indent=1)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
