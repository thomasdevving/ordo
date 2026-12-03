import math
import os
import re
import unittest

import numpy as np

from combo_amm import fixed_point as fp
from combo_amm.model import Cluster

ONE = fp.ONE
RUST_TABLES = os.path.join(os.path.dirname(__file__), "..", "..", "crates", "amm-math", "src", "tables.rs")


def q(v: float) -> int:
    return int(round(v * ONE))


class Tables(unittest.TestCase):
    def test_tables_match_math(self):
        for j in range(64):
            self.assertAlmostEqual(fp.EXP2_TABLE[j] / ONE, 2 ** (j / 64), places=15)
            self.assertAlmostEqual(fp.LN_TABLE[j] / ONE, math.log1p(j / 64), places=15)
            self.assertAlmostEqual(fp.INV_TABLE[j] / ONE, 1 / (1 + j / 64), places=15)
        self.assertEqual(fp.EXP2_TABLE[0], ONE)
        self.assertEqual(fp.LN_TABLE[0], 0)

    @unittest.skipUnless(os.path.exists(RUST_TABLES), "Rust crate not present")
    def test_tables_match_rust(self):
        with open(RUST_TABLES) as f:
            text = f.read()
        for name in ("EXP2_TABLE", "LN_TABLE", "INV_TABLE", "NEG_EXP2_TABLE"):
            body = re.search(rf"{name}: \[u(?:64|128); \d+\] = \[(.*?)\];", text, re.S).group(1)
            vals = [int(v) for v in re.findall(r"\d+", body)]
            self.assertEqual(vals, getattr(fp, name), name)
        self.assertEqual(int(re.search(r"LN2: u128 = (\d+)", text).group(1)), fp.LN2)
        self.assertEqual(int(re.search(r"LOG2_E: u128 = (\d+)", text).group(1)), fp.LOG2_E)


class ExpLn(unittest.TestCase):
    def test_exp_relative_error(self):
        worst = 0.0
        for x in np.linspace(-12, 40, 20011):
            xi = q(float(x))
            got = fp.exp(xi) / ONE
            want = math.exp(xi / ONE)
            worst = max(worst, abs(got - want) / want)
        self.assertLess(worst, 1e-12)

    def test_exp_small_results_absolute(self):
        for x in np.linspace(-80, -12, 2001):
            xi = q(float(x))
            self.assertLess(abs(fp.exp(xi) / ONE - math.exp(xi / ONE)), 4e-18)

    def test_exp_limits(self):
        self.assertEqual(fp.exp(0), ONE)
        self.assertEqual(fp.exp(-100 * ONE), 0)
        self.assertIsNone(fp.exp(100 * ONE))
        for n in range(-60, 60):
            self.assertEqual(fp.exp2(n * ONE), ONE << n if n >= 0 else ONE >> -n)

    def test_ln_relative_error(self):
        worst = 0.0
        for v in np.geomspace(1e-9, 1e9, 20011):
            vi = q(float(v))
            got = fp.ln(vi) / ONE
            want = math.log(vi / ONE)
            if abs(want) > 1e-3:
                worst = max(worst, abs(got - want) / abs(want))
            else:
                self.assertLess(abs(got - want), 1e-15)
        self.assertLess(worst, 1e-12)

    def test_ln_points(self):
        self.assertEqual(fp.ln(ONE), 0)
        self.assertLessEqual(abs(fp.ln(2 * ONE) - fp.LN2), 1)
        self.assertIsNone(fp.ln(0))

    def test_rust_division_semantics(self):
        self.assertEqual(fp._tdiv(-7, 2), -3)
        self.assertEqual(fp._tdiv(7, 2), 3)
        self.assertEqual(-7 >> 1, -4)  # arithmetic shift floors, as in Rust i128


class Lmsr(unittest.TestCase):
    def spec_base(self):
        return [int(p * fp.PRICE_ONE) for p in (0.30, 0.20, 0.15, 0.35)]

    def test_worked_example(self):
        base = self.spec_base()
        valid = 0b1111
        b = 50_000_000
        prices, s = fp.quote(base, [0] * 4, valid)
        p = fp.set_price(prices, s, 1 << 3)
        cost = fp.trade_cost(p, 20_000_000, b)
        self.assertLess(abs(cost - 7_940_000), 10_000)
        lean = [0, 0, 0, fp.lean_delta(20_000_000, b)]
        prices, s = fp.quote(base, lean, valid)
        self.assertEqual([round(100 * v / s, 1) for v in prices], [25.6, 17.1, 12.8, 44.5])

    def test_lean_delta_rounds_away_from_zero(self):
        one = fp.LEAN_ONE
        self.assertEqual(fp.lean_delta(1, 3), (one + 2) // 3)
        self.assertEqual(fp.lean_delta(-1, 3), -((one + 2) // 3))
        self.assertEqual(fp.lean_delta(50, 50), one)
        self.assertEqual(fp.lean_delta(20_000_000, 50_000_000), -fp.lean_delta(-20_000_000, 50_000_000))
        with self.assertRaises(fp.MathError):
            fp.lean_delta(1, 0)

    def test_exp2_neg_matches_general(self):
        # same sweep and tolerance as the Rust test
        y = 0
        while y < 70 * ONE:
            a = fp.exp2_neg(y)
            b = fp.exp2(-y)
            self.assertLessEqual(abs(a - b), max(b >> 44, 2), y)
            y += ONE // 997 + 12345
        self.assertEqual(fp.exp2_neg(0), ONE)
        self.assertEqual(fp.exp2_neg(64 * ONE), 0)
        worst = 0.0
        for v in np.linspace(0, 30, 5001):
            y = q(float(v))
            got = fp.exp2_neg(y) / ONE
            want = 2.0 ** (-y / ONE)
            if want > 1e-5:
                worst = max(worst, abs(got - want) / want)
        self.assertLess(worst, 1e-12)

    def test_wide_helpers(self):
        rng = np.random.default_rng(4)
        for _ in range(500):
            a = int(rng.integers(0, 1 << 62)) * 2
            b = int(rng.integers(0, 1 << 62)) << int(rng.integers(0, 64))
            self.assertEqual(fp.mul_wide(a, b), (a * b) >> 62)
            num = int(rng.integers(1, 1 << 62)) << int(rng.integers(0, 60))
            den = int(rng.integers(1, 1 << 62))
            got = fp.div_wide(num, den)
            exact = (num << 62) // den
            self.assertLessEqual(abs(got - exact), max(exact >> 60, 1))
        self.assertIsNone(fp.mul_wide(1 << 63, (1 << 127)))

    def test_quote_matches_float(self):
        rng = np.random.default_rng(5)
        for _ in range(50):
            n = 1 << int(rng.integers(2, 9))
            valid_arr = rng.random(n) < 0.8
            valid_arr[0] = valid_arr[1] = True
            pf = np.where(valid_arr, rng.dirichlet(np.ones(n)) + 0.002, 0.0)
            pf /= pf.sum()
            base = fp.base_to_u64(pf)
            self.assertEqual(sum(base), fp.PRICE_ONE)
            lean = [int(v) for v in np.where(valid_arr, rng.uniform(-3, 8, n), 0) * fp.LEAN_ONE]
            valid = sum(1 << w for w in range(n) if valid_arr[w])
            prices, s = fp.quote(base, lean, valid)
            self.assertLessEqual(s, fp.PRICE_ONE)
            z = np.where(valid_arr, np.array(lean, dtype=float) / fp.LEAN_ONE, -np.inf)
            w = pf * np.exp(z - z[valid_arr].max())
            want = w / w.sum()
            np.testing.assert_allclose(np.array(prices) / s, want, atol=1e-12)
            mask = sum(1 << w for w in range(n) if valid_arr[w] and rng.random() < 0.5) or 1
            direct = fp.set_probability(base, lean, valid, mask)
            via = fp.set_price(prices, s, mask)
            self.assertLess(abs(direct - via), 1 << 12)
            self.assertEqual(direct, fp.set_probability(base, lean, valid, mask, fp.lean_max(base, lean, valid)))

    def test_quote_ignores_depth_and_matches_float_lmsr(self):
        # integer path: trade at b, then the quote depends on lean only
        base = self.spec_base()
        b = 80_000_000
        dl = fp.lean_delta(13_000_000, b)
        prices0, s0 = fp.quote(base, [0] * 4, 0b1111)
        after, s1 = fp.quote(base, [0, dl, 0, dl], 0b1111)
        p = (prices0[1] + prices0[3]) / s0
        d = 1 - p + p * math.exp(13 / 80)
        for w in range(4):
            before = prices0[w] / s0
            expect = before * math.exp(13 / 80) / d if w in (1, 3) else before / d
            self.assertAlmostEqual(after[w] / s1, expect, delta=1e-12)

    def test_trade_cost_matches_float_and_rounds_up(self):
        rng = np.random.default_rng(9)
        for _ in range(300):
            P = float(rng.uniform(0.001, 0.999))
            b = int(rng.integers(50, 20000)) * 1_000_000
            x = int(rng.uniform(-0.25, 0.25) * b)
            if x == 0:
                continue
            pq = q(P)
            c = fp.trade_cost(pq, x, b)
            want = Cluster.lmsr_cost(pq / ONE, x / 1e6, b / 1e6) * 1e6
            self.assertGreaterEqual(c, want - 1e-3)        # never favours the trader
            self.assertLessEqual(c - want, 2.5)             # ceil + 1 unit

    def test_shares_for_cost_inverts(self):
        p = ONE * 3 // 10
        b = 1_000_000_000
        for c in (1_000_000, 50_000_000, 200_000_000, -1_000_000, -80_000_000):
            x = fp.shares_for_cost(p, c, b)
            self.assertLessEqual(abs(fp.trade_cost(p, x, b) - c), 3)
        self.assertIsNone(fp.shares_for_cost(ONE // 10, -10_000_000, 1_000_000))

    def test_liquidity(self):
        b0 = 1_000_000_000
        self.assertEqual(fp.liquidity_at(b0, 0, 100, 0, 3500), b0)
        self.assertLessEqual(abs(fp.liquidity_at(b0, 0, 100, 75, 3500) - 500_000_000), 1)
        self.assertEqual(fp.liquidity_at(b0, 0, 100, 99, 3500), 350_000_000)
        last = b0
        for t in range(101):
            v = fp.liquidity_at(b0, 0, 100, t, 3500)
            self.assertLessEqual(v, last)
            last = v
        b0 = fp.opening_liquidity(5_000_000_000, 6, 1000)
        self.assertLess(abs(b0 - 6 * 5e9 / math.log(1000)), 2)


class FeesFixed(unittest.TestCase):
    def test_vectors_from_rust(self):
        r = fp.fee_rate_micro_bps(100, 1000, 0, 0)
        self.assertEqual(r, 300 * 1_000_000)
        self.assertEqual(fp.fee_amount(r, 1_000_000), 30_000)
        self.assertEqual(fp.fee_rate_micro_bps(10_000, 1000, 0, 0), 1000 * 1_000_000)
        self.assertEqual(fp.fee_rate_micro_bps(0, 1000, 40, 100), 250 * 1_000_000)
        self.assertEqual(fp.fee_rate_micro_bps(0, 1000, 75, 100), 375 * 1_000_000)
        self.assertEqual(fp.fee_rate_micro_bps(0, 1000, 100, 100), 500 * 1_000_000)
        s = fp.fee_split(1000, 8000, 5000, True)
        self.assertEqual((s["vault"], s["protocol"], s["integrator"]), (800, 100, 100))
        s = fp.fee_split(999, 8000, 5000, False)
        self.assertEqual((s["vault"], s["protocol"]), (800, 199))

    def test_matches_float_rate(self):
        cl_rate = lambda x, b, u: min(0.025 + 0.05 * x / b, 0.10) + 0.025 * min(max((min(u, 1) - 0.5) / 0.5, 0), 1)
        rng = np.random.default_rng(2)
        for _ in range(200):
            b = int(rng.integers(100, 10000)) * 1_000_000
            x = int(rng.uniform(0, 0.25) * b)
            cap = int(rng.integers(1, 5000)) * 1_000_000
            debt = int(rng.uniform(0, 1.0) * cap)
            r = fp.fee_rate_micro_bps(x, b, debt, cap) / 1e10
            self.assertAlmostEqual(r, cl_rate(x, b, debt / cap), delta=1e-7)  # u is quantised to 1e-6


if __name__ == "__main__":
    unittest.main()
