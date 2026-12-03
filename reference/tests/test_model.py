import math
import unittest

import numpy as np

from combo_amm.model import Cluster, Params, TradeRefused, leg_set, mask_to_array, outcome_set

# state index: bit0 = A (Arsenal win), bit1 = B (over 2.5)
# 0 = neither, 1 = A only, 2 = B only, 3 = both
SPEC_BASE = np.array([0.30, 0.20, 0.15, 0.35])
BOTH = 1 << 3


def spec_cluster(**kw) -> Cluster:
    """Two-leg cluster with b fixed at 50 and no fees or limits."""
    params = Params.no_fees(depth_mult=1.0, decay=False, exposure_frac=None, max_trade_frac=10.0, **kw)
    deposit = 50.0 * math.log(1 / params.p_min)
    return Cluster(2, SPEC_BASE, deposit=deposit, params=params)


def fee_cluster(deposit=5000.0, **kw) -> Cluster:
    rng = np.random.default_rng(3)
    base = rng.dirichlet(np.ones(8))
    base = np.maximum(base, 0.01)
    base /= base.sum()
    return Cluster(3, base, deposit=deposit, params=Params(**kw))


class WorkedExample(unittest.TestCase):
    def test_spec_numbers(self):
        cl = spec_cluster()
        self.assertAlmostEqual(cl.b(), 50.0, places=9)
        m0 = cl.marginals()
        self.assertAlmostEqual(m0[0], 0.55, places=12)
        self.assertAlmostEqual(m0[1], 0.50, places=12)
        res = cl.buy("t", BOTH, shares=20)
        self.assertEqual(round(res.cost, 2), 7.94)
        self.assertEqual(round(res.cost / 20 * 100, 1), 39.7)
        p = cl.prices()
        self.assertEqual([round(100 * v, 1) for v in p], [25.6, 17.1, 12.8, 44.5])
        m1 = cl.marginals()
        self.assertEqual(round(100 * m1[0], 1), 61.6)
        self.assertEqual(round(100 * m1[1], 1), 57.3)
        self.assertEqual(res.fee, 0.0)
        self.assertEqual(cl.L.tolist(), [0, 0, 0, 20])

    def test_outcome_set_parser(self):
        self.assertEqual(outcome_set(2, "leg0 YES AND leg1 YES"), BOTH)
        self.assertEqual(outcome_set(2, {0: True, 1: False}), 1 << 1)
        self.assertEqual(outcome_set(2, "A YES", legs=["A", "B"]), (1 << 1) | (1 << 3))
        self.assertEqual(leg_set(2, 1, False), (1 << 0) | (1 << 1))


class PriceUpdate(unittest.TestCase):
    def test_update_rule_matches_requote(self):
        cl = spec_cluster()
        S = (1 << 1) | (1 << 2)
        x = 13.0
        p = cl.prices()
        P = p[mask_to_array(S, 4)].sum()
        D = 1 - P + P * math.exp(x / 50)
        res = cl.buy("t", S, shares=x)
        expect = np.where(mask_to_array(S, 4), p * math.exp(x / 50) / D, p / D)
        np.testing.assert_allclose(cl.prices(), expect, rtol=0, atol=1e-14)
        self.assertAlmostEqual(res.cost, 50 * math.log(D), places=12)

    def test_cost_is_path_independent(self):
        a, b = spec_cluster(), spec_cluster()
        S = (1 << 0) | (1 << 3)
        one = a.buy("t", S, shares=30).cost
        two = b.buy("t", S, shares=12).cost + b.buy("t", S, shares=18).cost
        self.assertAlmostEqual(one, two, places=10)
        # buying S then its complement costs the same as the cost-function difference
        c = spec_cluster()
        c1 = c.buy("t", S, shares=10).cost
        c2 = c.buy("u", 0b1111 ^ S, shares=10).cost
        self.assertAlmostEqual(c1 + c2, 10.0, places=10)  # owes 10 in every state

    def test_sell_reverses_buy(self):
        cl = spec_cluster()
        buy = cl.buy("t", BOTH, shares=20)
        sell = cl.sell("t", BOTH)
        self.assertAlmostEqual(buy.cost + sell.cost, 0.0, places=10)
        np.testing.assert_allclose(cl.prices(), SPEC_BASE, atol=1e-14)


class BuyByAmount(unittest.TestCase):
    def test_inverse(self):
        for P in (0.02, 0.3, 0.9):
            for b in (50.0, 4000.0):
                for c in (1.0, 17.5, 300.0):
                    x = Cluster.shares_for_cost(P, c, b)
                    self.assertAlmostEqual(Cluster.lmsr_cost(P, x, b), c, delta=1e-9 * c)
                c = -0.5 * b * -math.log(1 - P) if P < 1 else 1.0
                x = Cluster.shares_for_cost(P, c, b)
                self.assertLess(x, 0)
                self.assertAlmostEqual(Cluster.lmsr_cost(P, x, b), c, delta=1e-9 * abs(c))

    def test_impossible_sell_amount(self):
        # selling can never return more than b ln(1/(1-P))
        P, b = 0.1, 10.0
        self.assertEqual(Cluster.shares_for_cost(P, -b * math.log(1 / (1 - P)) - 1e-6, b), -math.inf)

    def test_buy_by_amount_in_cluster(self):
        cl = spec_cluster()
        res = cl.buy("t", BOTH, amount=7.94)
        self.assertAlmostEqual(res.cost, 7.94, places=10)
        self.assertAlmostEqual(res.shares, 20.0, delta=0.01)


class Guards(unittest.TestCase):
    def test_size_clip(self):
        cl = fee_cluster()
        b = cl.b()
        res = cl.buy("t", 1 << 2, shares=10 * b)
        self.assertTrue(res.clipped)
        self.assertAlmostEqual(res.shares, min(0.25 * b, 0.35 * 5000), places=9)

    def test_exposure_limit(self):
        cl = fee_cluster()
        S = 1 << 5
        for _ in range(20):
            try:
                cl.buy("t", S, shares=1e9)
            except TradeRefused as e:
                # no room left, or room (from the vault's fee share) worth under $1: both report the cap
                self.assertIn("exposure", str(e))
                break
        else:
            self.fail("exposure limit never hit")
        self.assertLessEqual(cl.L[5], 0.35 * cl.cash + 1e-9)
        # the clipped trade filled exactly up to the cap measured on cash before it
        self.assertGreater(cl.L[5], 0.3 * cl.cash)

    def test_min_trade_and_dust_close(self):
        cl = fee_cluster()
        with self.assertRaises(TradeRefused):
            cl.buy("t", 1 << 1, amount=0.5)
        cl.buy("t", 1 << 1, amount=5.0)
        cl.sell("t", 1 << 1, shares=cl.positions[("t", 1 << 1)].shares - 0.01)
        res = cl.sell("t", 1 << 1)  # closes a dust position below $1
        self.assertLess(-res.cost, 1.0)
        self.assertEqual(cl.positions[("t", 1 << 1)].shares, 0.0)

    def test_slippage(self):
        cl = fee_cluster()
        q = cl.quote_buy(1 << 3, shares=100)
        with self.assertRaises(TradeRefused):
            cl.buy("t", 1 << 3, shares=100, max_total=q["cost"] + q["fee"] - 0.01)
        cl.buy("t", 1 << 3, shares=100, max_total=q["cost"] + q["fee"])
        with self.assertRaises(TradeRefused):
            cl.sell("t", 1 << 3, min_proceeds=1e6)

    def test_outcome_set_rules(self):
        valid = 0b0111  # state 3 impossible
        base = np.array([0.4, 0.3, 0.3, 0.0])
        cl = Cluster(2, base, valid=valid, deposit=1000.0)
        with self.assertRaises(TradeRefused):
            cl.buy("t", 1 << 3, shares=5)          # invalid state
        with self.assertRaises(TradeRefused):
            cl.buy("t", 0b0111, shares=5)          # leaves out no valid state
        with self.assertRaises(TradeRefused):
            cl.buy("t", 0, shares=5)               # empty
        self.assertEqual(cl.prices()[3], 0.0)
        with self.assertRaises(ValueError):
            Cluster(2, [0.4, 0.3, 0.2, 0.1], valid=valid, deposit=1000.0)  # base on invalid state
        with self.assertRaises(ValueError):
            Cluster(2, [0.9995, 0.0005, 0.0, 0.0], valid=0b0011, deposit=1000.0)  # below floor

    def test_sell_clipped_for_solvency(self):
        # deep pool on a small deposit and no exposure limit, so a buy can run into solvency
        params = Params.no_fees(exposure_frac=None, max_trade_frac=1e6, decay=False, depth_mult=50.0)
        cl = Cluster(1, [0.5, 0.5], deposit=100.0, params=params)
        cl.buy("b", 1 << 0, shares=50)
        cl.buy("a", 1 << 1, shares=1e6)  # clipped at the solvency edge
        self.assertAlmostEqual(cl.cash, cl.L[1], delta=1e-6)
        with self.assertRaises(TradeRefused):
            cl.sell("b", 1 << 0)             # no slack at all: nothing can be sold
        cl.sell("a", 1 << 1, shares=10)      # frees about 10 * (1 - P) of slack
        res = cl.sell("b", 1 << 0)
        self.assertTrue(res.clipped)
        self.assertLess(-res.shares, 50)
        self.assertGreaterEqual(cl.cash, cl.max_liability() - 1e-7)

    def test_liquidity_schedule(self):
        cl = fee_cluster()
        b0 = cl.b0
        self.assertAlmostEqual(b0, 6 * 5000 / math.log(1000), places=9)
        self.assertEqual(cl.b(0.0), b0)
        self.assertAlmostEqual(cl.b(0.75), 0.5 * b0, places=9)
        self.assertAlmostEqual(cl.b(0.99), 0.35 * b0, places=9)
        bs = [cl.b(t) for t in np.linspace(0, 1, 101)]
        self.assertTrue(all(x >= y for x, y in zip(bs, bs[1:])))

    def test_base_update_bound(self):
        cl = fee_cluster()
        nb = cl.base.copy()
        nb[0] *= 1.5
        nb /= nb.sum()
        with self.assertRaises(TradeRefused):
            cl.update_base(nb, max_move=0.2)
        cl.update_base(nb, max_move=0.2, clamp=True)
        self.assertAlmostEqual(cl.base.sum(), 1.0, places=12)
        # the bound is on the ratio: new/old in [1/1.2, 1.2]
        flat = Cluster(3, np.full(8, 0.125), deposit=1000.0)
        for div, ok in ((1.19, True), (1.21, False)):
            nb = flat.base.copy()
            nb[1] = 0.125 / div
            nb[2] = 0.25 - nb[1]
            if ok:
                flat.update_base(nb, max_move=0.2)
                flat.update_base(np.full(8, 0.125), max_move=0.2)
            else:
                with self.assertRaises(TradeRefused):
                    flat.update_base(nb, max_move=0.2)


class Fees(unittest.TestCase):
    def test_rate_and_split(self):
        cl = fee_cluster()
        b = cl.b()
        x = 0.1 * b
        res = cl.buy("t", 1 << 4, shares=x)
        rate = min(0.025 + 0.05 * 0.1, 0.10)
        self.assertAlmostEqual(res.fee, rate * res.cost, places=10)
        self.assertAlmostEqual(res.vault_fee, 0.8 * res.fee, places=12)
        self.assertAlmostEqual(res.protocol_fee, 0.2 * res.fee, places=12)
        self.assertEqual(res.integrator_fee, 0.0)
        self.assertAlmostEqual(cl.cash, 5000 + res.cost + res.vault_fee, places=9)
        self.assertAlmostEqual(res.trader_cash, -(res.cost + res.fee), places=12)

    def test_integrator_split_and_sell(self):
        cl = fee_cluster()
        buy = cl.buy("t", 1 << 4, shares=200, integrator="app")
        self.assertAlmostEqual(buy.protocol_fee, 0.1 * buy.fee, places=12)
        self.assertAlmostEqual(buy.integrator_fee, 0.1 * buy.fee, places=12)
        cash = cl.cash
        sell = cl.sell("t", 1 << 4, shares=100)
        rate = 0.025 + 0.05 * 100 / cl.b()
        self.assertAlmostEqual(sell.fee, rate * -sell.cost, places=10)
        self.assertAlmostEqual(sell.trader_cash, -sell.cost - sell.fee, places=12)
        self.assertAlmostEqual(cl.cash, cash + sell.cost + 0.8 * sell.fee, places=9)
        self.assertAlmostEqual(cl.integrator_fees["app"], buy.integrator_fee, places=12)

    def test_cap_and_surcharge(self):
        cl = fee_cluster()
        b = cl.b()
        self.assertAlmostEqual(cl.fee_rate(5 * b, b, False), 0.10)
        self.assertAlmostEqual(cl.fee_rate(0, b, True, u=0.5), 0.025)
        self.assertAlmostEqual(cl.fee_rate(0, b, True, u=0.75), 0.025 + 0.0125)
        self.assertAlmostEqual(cl.fee_rate(0, b, True, u=1.0), 0.05)
        self.assertAlmostEqual(cl.fee_rate(5 * b, b, True, u=1.0), 0.125)
        self.assertAlmostEqual(cl.fee_rate(0, b, False, u=1.0), 0.025)  # no surcharge on sells
        # a buy that fills to the exposure cap pays the full surcharge
        S = 1 << 6
        cl.buy("t", S, shares=1e9)              # clipped by 0.25 b
        cash_before = cl.cash
        res = cl.buy("t", S, shares=1e9)        # clipped by the exposure limit
        u = cl.L[6] / (0.35 * cash_before)
        self.assertAlmostEqual(u, 1.0, places=9)
        self.assertAlmostEqual(res.fee / res.cost, min(0.025 + 0.05 * res.shares / b, 0.1) + 0.025, places=12)


class SolvencyAndSettlement(unittest.TestCase):
    def _random_flow(self, seed=0, n=400):
        rng = np.random.default_rng(seed)
        cl = fee_cluster(deposit=2000.0)
        paid = received = 0.0
        for i in range(n):
            cl.set_time(i / n)
            mask = int(rng.integers(1, 255))
            if mask == 255:
                continue
            owner = f"o{rng.integers(4)}"
            try:
                if rng.random() < 0.7:
                    r = cl.buy(owner, mask, amount=float(rng.uniform(1, 400)))
                    paid += -r.trader_cash
                else:
                    keys = [k for k, p in cl.positions.items() if p.shares > 0]
                    if not keys:
                        continue
                    k = keys[rng.integers(len(keys))]
                    r = cl.sell(*k, shares=cl.positions[k].shares * rng.uniform(0.1, 1))
                    received += r.trader_cash
            except TradeRefused:
                pass
            self.assertGreaterEqual(cl.cash, cl.max_liability() - 1e-7)
        return cl, paid, received

    def test_invariant_and_settlement_conservation(self):
        for seed in range(3):
            cl, paid, received = self._random_flow(seed)
            w = 5
            out = cl.resolve(w)
            payouts = sum(out["payouts"].values())
            self.assertAlmostEqual(payouts, cl.L[w], places=6)
            # money in = money out
            total_in = 2000.0 + paid
            total_out = received + payouts + out["lp_total"] + cl.protocol_fees + sum(cl.integrator_fees.values())
            self.assertAlmostEqual(total_in, total_out, places=6)
            self.assertGreaterEqual(out["lp_total"], -1e-7)

    def test_void_refunds_net_cost(self):
        cl, paid, received = self._random_flow(7)
        out = cl.void()
        for key, pos in cl.positions.items():
            self.assertAlmostEqual(out["refunds"][key], max(pos.net_cost, 0.0), places=9)
        self.assertAlmostEqual(out["lp_total"], cl.cash - sum(out["refunds"].values()), places=9)
        self.assertGreaterEqual(out["lp_total"], 0.0)

    def test_invalid_realized_state_voids(self):
        cl = Cluster(2, [0.4, 0.3, 0.3, 0.0], valid=0b0111, deposit=1000.0)
        cl.buy("t", 1 << 1, shares=10)
        self.assertEqual(cl.resolve([True, True])["status"], "void")

    def test_winner_payout_and_lp_pnl(self):
        cl = spec_cluster()
        cl.buy("t", BOTH, shares=20)
        out = cl.resolve([True, True])
        self.assertEqual(out["payouts"][("t", BOTH)], 20.0)
        self.assertAlmostEqual(out["lp_total"] - cl.deposit_total, 7.94 - 20, delta=0.01)
        # LP loss never exceeds the v0.1 bound b0 ln(1/p0(w)) at fixed b
        self.assertLessEqual(20 - 7.94, 50 * math.log(1 / 0.35))



class LeanPricing(unittest.TestCase):
    def test_fixed_b_lean_is_liability_over_b(self):
        cl = spec_cluster()
        cl.buy("t", BOTH, shares=20)
        cl.buy("u", 1 << 1, shares=7)
        np.testing.assert_allclose(cl.theta, cl.L / 50.0, atol=1e-15)

    def test_prices_do_not_move_with_time(self):
        cl = fee_cluster()
        cl.buy("t", (1 << 2) | (1 << 5), shares=600)
        cl.buy("u", 1 << 7, shares=300)
        before, b_before = cl.prices().copy(), cl.b()
        for t in (0.3, 0.7, 0.99, 1.0):
            cl.set_time(t)
            np.testing.assert_array_equal(cl.prices(), before)
        self.assertAlmostEqual(cl.b(), 0.35 * b_before, places=9)

    def test_later_trades_use_the_smaller_depth(self):
        cl = fee_cluster()
        S = 1 << 3
        cl.set_time(0.75)                     # b = b0 / 2
        th = cl.theta[3]
        res = cl.buy("t", S, shares=100)
        self.assertAlmostEqual(cl.theta[3] - th, 100 / (0.5 * cl.b0), places=12)
        self.assertAlmostEqual(res.cost, Cluster.lmsr_cost(res.price_before, 100, 0.5 * cl.b0), places=12)

    def test_round_trip_through_decay_loses(self):
        from combo_amm.benchmarks import round_trip_rows
        rows = [r for r in round_trip_rows() if not r["params"].startswith("old rule")]
        self.assertTrue(rows)
        for r in rows:
            self.assertLess(r["profit"], 0.0, (r["params"], r["target"], r["t_sell"]))
            self.assertFalse(r["per_state_break"], (r["params"], r["target"], r["t_sell"]))

    def test_round_trip_loses_on_spec_cluster(self):
        params = Params(depth_mult=1.0, exposure_frac=None)   # decaying b, fees on
        cl = Cluster(2, SPEC_BASE, deposit=1000.0, params=params)
        paid = -cl.buy("t", BOTH, shares=1e9).trader_cash
        cl.set_time(0.999)
        got = 0.0
        while cl.positions[("t", BOTH)].shares > 0:
            got += cl.sell("t", BOTH).trader_cash
        self.assertLess(got, paid)
        params0 = Params.no_fees(depth_mult=1.0, exposure_frac=None)
        cl = Cluster(2, SPEC_BASE, deposit=1000.0, params=params0)
        paid = -cl.buy("t", BOTH, shares=1e9).trader_cash
        cl.set_time(0.999)
        got = 0.0
        while cl.positions[("t", BOTH)].shares > 0:
            got += cl.sell("t", BOTH).trader_cash
        self.assertLess(got, paid)            # convexity alone: no fees needed

    def test_per_state_bound_holds_with_decay(self):
        from combo_amm.benchmarks import fuzz_one
        rng = np.random.default_rng(21)
        for params in (Params.v01(), Params(), Params.v01(decay=False)):
            for _ in range(25):
                st = fuzz_one(rng, params, 150, base_updates=False)
                self.assertEqual(st["violations"], 0)
                self.assertEqual(st["per_state_breaks"], 0)
                self.assertEqual(st["global_breaks"], 0)


if __name__ == "__main__":
    unittest.main()
