import csv
import io
import unittest

import numpy as np

from combo_amm.backtest import SCENARIOS, prepare, simulate_match
from combo_amm.correlation import (FOOTBALL_LEGS, apply_floor, fit_rates, football_joint, football_prior,
                                   football_valid, gaussian_copula_joint, market_probs, marginals_of,
                                   state_of_score)
from combo_amm.data import parse_rows, split, synthetic_dataset


class Football(unittest.TestCase):
    def test_valid_states(self):
        v = football_valid()
        self.assertEqual(int(v.sum()), 15)
        # exactly one of home/draw/away in every valid state
        for w in np.flatnonzero(v):
            self.assertEqual(sum((w >> i) & 1 for i in range(3)), 1)
        # draw with no goals for one side and over 2.5 is impossible
        bad = (1 << 1) | (1 << 3) | (1 << 4)  # DRAW, OVER15, OVER25, BTTS no
        self.assertFalse(v[bad])
        self.assertEqual(state_of_score(2, 1), (1 << 0) | (1 << 3) | (1 << 4) | (1 << 6))

    def test_joint_and_floor(self):
        j = football_joint(1.5, 1.2)
        self.assertAlmostEqual(j.sum(), 1.0, places=12)
        self.assertTrue(np.all(j[~football_valid()] == 0))
        p = football_prior(2.8, 0.3)
        v = football_valid()
        self.assertAlmostEqual(p.sum(), 1.0, places=12)
        self.assertGreaterEqual(p[v].min(), 0.001 - 1e-15)

    def test_floor_water_fill(self):
        valid = np.array([True] * 5 + [False])
        p = apply_floor([0.96, 0.0399, 0.0001, 0.0, 0.0, 0.5], valid, 0.01)
        self.assertAlmostEqual(p.sum(), 1.0, places=12)
        self.assertEqual(p[5], 0.0)
        self.assertTrue(np.all(p[:5] >= 0.01 - 1e-15))

    def test_fit_recovers_rates(self):
        for lh, la, rho in [(1.5, 1.2, 0.0), (2.3, 0.7, -0.08), (0.9, 1.6, 0.0)]:
            mp = market_probs(lh, la, rho)
            fh, fa = fit_rates(*mp, rho=rho)
            self.assertAlmostEqual(fh, lh, places=6)
            self.assertAlmostEqual(fa, la, places=6)

    def test_copula(self):
        m = [0.55, 0.5, 0.3]
        R = np.array([[1, 0.4, 0.0], [0.4, 1, -0.2], [0.0, -0.2, 1]])
        j = gaussian_copula_joint(m, R, p_min=None)
        np.testing.assert_allclose(marginals_of(j, 3), m, atol=0.005)
        both = j[3] + j[7]
        self.assertGreater(both, 0.55 * 0.5 + 0.03)  # positive correlation lifts the joint
        ind = gaussian_copula_joint(m, np.eye(3), p_min=None)
        self.assertAlmostEqual(ind[7], 0.55 * 0.5 * 0.3, delta=0.004)
        valid = np.ones(8, bool)
        valid[7] = False
        f = gaussian_copula_joint(m, R, valid=valid)
        self.assertEqual(f[7], 0.0)
        self.assertGreaterEqual(f[valid].min(), 0.001 - 1e-15)


class Data(unittest.TestCase):
    def test_synthetic_shape(self):
        ms = synthetic_dataset()
        self.assertEqual(len(ms), 10_705)
        tune, held = split(ms)
        self.assertEqual(len(tune) + len(held), 10_705)
        hg = np.mean([m.fthg for m in ms])
        ag = np.mean([m.ftag for m in ms])
        self.assertTrue(1.35 < hg < 1.7 and 1.05 < ag < 1.4)

    def test_csv_parsing(self):
        text = (
            "Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,B365H,B365D,B365A,B365>2.5,B365<2.5,PSCH,PSCD,PSCA,AvgC>2.5,AvgC<2.5\n"
            "E0,09/08/2019,Liverpool,Norwich,4,1,1.14,10,19,1.4,3,1.13,10.5,21,1.36,3.2\n"
            "E0,10/08/2019,West Ham,Man City,0,5,12,6.5,1.25,,,11,6.8,1.27,1.4,3.0\n"
            "E0,10/08/2019,Bad,Row,,,2,3,4,,,,,,,\n"
        )
        rows = parse_rows(csv.DictReader(io.StringIO(text)), "E0", "1920")
        self.assertEqual(len(rows), 2)
        self.assertEqual((rows[0].fthg, rows[0].ftag, rows[0].odds_h), (4, 1, 1.14))
        self.assertEqual((rows[0].odds_over, rows[0].close_h, rows[0].close_over), (1.4, 1.13, 1.36))
        self.assertIsNone(rows[1].odds_over)
        infos = prepare(rows)
        self.assertGreater(infos[0]["lam_open"][0], infos[0]["lam_open"][1])
        self.assertEqual(infos[1]["realized"], state_of_score(0, 5))


class BacktestSmoke(unittest.TestCase):
    def test_match_accounting(self):
        ms = synthetic_dataset()[:15]
        infos = prepare(ms)
        for i, info in enumerate(infos):
            r = simulate_match(info, SCENARIOS["realistic"], np.random.default_rng(i), keep_cluster=True)
            cl = r["cluster"]
            paid = sum(p.paid for p in cl.positions.values())
            received = sum(p.received for p in cl.positions.values())
            payouts = sum(p.shares for p in cl.positions.values() if (p.mask >> info["realized"]) & 1)
            lp_total = r["lp_pnl"] + r["deposit"]
            self.assertGreaterEqual(lp_total, -1e-7)
            self.assertAlmostEqual(r["deposit"] + paid, received + payouts + lp_total + cl.protocol_fees, places=6)


if __name__ == "__main__":
    unittest.main()
