# Combo AMM reference model

Python reference for the combinatorial prediction-market AMM (spec v0.1 document, pricing v0.3):
a float model of one cluster, a bit-exact mirror of the onchain integer math, the prior
builder's correlation models, a trader simulator with the spec's back-test scenarios, and the
offchain benchmarks. The Rust program and the TypeScript SDK should agree with this code.

Dependencies: Python 3.10+ and numpy. Tests use the standard library `unittest`.

```
combo_amm/
  model.py        Cluster: quotes, trades, guards, fees, solvency, settlement and void (float64)
  fixed_point.py  integer mirror of crates/amm-math (Q62 exp/ln, quote, trade cost, fees, b(t))
  correlation.py  Poisson / Dixon-Coles score model and Gaussian copula priors, 0.1% floor
  data.py         football-data.co.uk loader and the synthetic dataset
  traders.py      recreational traders and four sharp skill levels
  backtest.py     LP back-test scenarios (CLI)
  benchmarks.py   solvency fuzz, capital efficiency, joint vs independent, adversarial flow (CLI)
scripts/
  gen_tables.py           prints the exp/ln tables as Rust consts
  gen_vectors.py          integer test vectors for the Rust crate and the SDK
  fetch_football_data.py  downloads the real CSVs (run by hand)
tests/            unit tests
results/          back-test and benchmark output on the synthetic data
vectors/          fixed_point.json, produced by gen_vectors.py
```

## Running

```
cd reference
python3 -m unittest discover -s tests -t .                       # ~8 s
python3 -m combo_amm.backtest --data synthetic --scenario all --seeds 3 --matches 3000 \
    --out results/backtest_synthetic.md                          # ~2 min on 14 cores
python3 -m combo_amm.benchmarks --data synthetic --matches 1500 --seeds 3 \
    --out results/benchmarks_synthetic.md
python3 scripts/gen_tables.py > ../crates/amm-math/src/tables.rs
python3 scripts/gen_vectors.py > vectors/fixed_point.json
```

Leave out `--matches` to run every match in the split. `--workers N` sets the process count.

### Real data

```
python3 scripts/fetch_football_data.py          # 30 CSVs into data/raw/ (E0, SP1, I1, D1, F1 x 2019/20-2024/25)
python3 -m combo_amm.backtest --data csv --scenario all --seeds 3
python3 -m combo_amm.benchmarks --data csv
```

The loader takes pre-match 1X2 from B365, then Avg, BbAv, PS columns; over/under 2.5 from the
same families; closing odds from PSC, B365C, AvgC. Rows without a result or 1X2 odds are skipped.
Seasons 2019/20-2022/23 are the tuning split, 2023/24-2024/25 the held-out split.

## The model

A cluster has k <= 8 legs and N = 2^k states; bit i of state w is leg i resolving YES. A
valid-state mask removes impossible states. Outcome sets are bitmaps over states (Python ints
here, four u64 words onchain) and must hold only valid states, at least one, and leave out at
least one.

* Base: the keeper's joint distribution, zero on invalid states, every valid state >= 0.001, sum 1.
* Liquidity: b0 = 6 * deposit / ln(1000); b(t) = b0 * max(0.35, sqrt((T_close - t)/(T_close - T_open))).
* Lean: the cluster keeps a vector theta, one value per state, starting at 0.
* Quote: p_w = base_w e^{theta_w} / sum_j base_j e^{theta_j}; P(S) = sum over S. b does not
  appear in the quote.
* Cost of x shares of S at depth b = b(t): b ln(1 - P + P e^{x/b}). The trade adds x / b(t) to
  theta and x to the liability L on every state in S. By amount c:
  x = b ln((e^{c/b} - 1 + P)/P); for a sell amount this is impossible when e^{-c/b} <= 1 - P.
* Cash = deposits + net LMSR payments + the vault's 80% of fees. Protocol and integrator fees
  are held apart.
* Guards, in order: (1) |x| <= 0.25 b(t); (2) buys: L_w + x <= 0.35 * Cash_before for every w in S,
  clipped, refused if no room; (3) sells: at most the position, then clipped by bisection to keep
  Cash >= max_valid L; (4) |cost| >= 1 USDC unless the sell closes the position; (5) slippage
  (max total paid on buys, min proceeds on sells).
* Fees on |cost|: min(2.5% + 5% * |x|/b, 10%), plus on buys 2.5% * clamp((u - 0.5)/0.5, 0, 1)
  with u = max_{w in S}(L_w + x) / (0.35 * Cash_before). 80% vault, 20% protocol; an integrator
  takes half of the protocol's 20%.
* L (not theta) drives the exposure limit, the solvency check, settlement and void accounting.
* Settlement: winners get their shares; LPs get Cash - L_{w*}. Void (also when w* is invalid):
  each position gets max(net LMSR cost, 0), LPs get the rest (refunds scale down pro rata in the
  unreachable case that Cash is short).

### Why a lean vector

With b fixed, theta = L / b and this is plain LMSR. The spec's original wording recomputed
quotes from L / b(t). That made prices move on their own as b decayed: the price of whatever
the pool already owed rose toward kickoff, so buying the most allowed at the open and selling
it all just before kickoff was a riskless profit paid by LPs (about +$134, 2.7% of a $5,000
deposit, on "home win and over 2.5" with v0.3 fees). With the lean vector, decay leaves prices
where they are and only changes the depth later trades see. That is the stretch-by-stretch
model Appendix A3 assumes, so its bound now holds as written: with a fixed base and
non-increasing b, the LP never loses more than b0 ln(1/p0(w)) in state w. Benchmark section 5
runs the round trip both ways: under lean pricing it loses money in every case, even with no
fees (convexity of the cost alone). The old rule is kept behind
`Params(recompute_from_liability=True)` for that comparison only.

### Choices the spec leaves open

These are what the code does; the onchain program and SDK should do the same.

1. The surcharge's u uses the post-trade debt (L + x) against the cap measured on cash before
   the trade, capped at 1, so the surcharge tops out at 2.5% (total fee max 12.5%).
2. Sells pay the base + size fee but no surcharge.
3. A sell that asks for the whole position is exempt from the minimum trade even when guard 1
   or guard 3 cuts it, so a position larger than 0.25 b on a cheap state can always be wound
   down in chunks worth under $1.
4. Guard 3 bisects the sell size for the largest size whose post-trade state is solvent, fees
   included. The float model runs 100 halvings on real numbers; the program runs up to 40 on
   integer share counts, which reaches the same size to within one base unit.
5. Buys get no separate solvency check under the default parameters because the exposure limit
   implies it (Cash only grows and L_S + x <= 0.35 Cash_before). The float model still clips
   buys by bisection when the exposure limit is turned off (v0.1 configuration).
6. Buy-by-amount takes the pre-fee LMSR cost, as in the spec. Spending a budget that includes
   fees is an offchain helper (`Cluster.shares_for_budget`) that then trades by shares with
   max_total = budget.
7. A sell-by-amount that can never be reached is treated as "as many shares as allowed" and
   then clipped by the guards; the slippage limit is what protects the seller.
8. Keeper base updates: `update_base(new, max_move=0.2)` refuses any valid state whose ratio
   new/old leaves [1/1.2, 1.2], the onchain `update_base` check with `max_base_move_bps = 2000`
   (`clamp=True` clips and re-applies the floor instead; the back-test uses clamping). Updates
   change base only; theta and L stay.
9. Integrator share is half of the protocol cut, rounded down onchain; the vault keeps rounding
   dust (crates/amm-math `fees::split`).
10. When a buy is cut down by the exposure limit and what is left costs under $1, the trade is
    refused as an exposure-limit error (onchain `ExposureLimit`), not as too small.

### Fixed point

`fixed_point.py` follows `crates/amm-math` step by step: Q62 with ONE = 2^62; exp via
2^y = 2^n * 2^(j/64) * e^(r ln 2) with a 64-entry table and a 6-term Horner series; ln via
normalisation to [1, 2), tables of ln(1 + j/64) and 1/(1 + j/64), and a 7-term series. Signed
shifts are floors, i128 division truncates toward zero, and u128/i128/u64 range checks raise
where Rust would overflow. Prices are u64 summing to 2^63; trade cost rounds up plus one base
unit (with the overflow-free `mul_wide`); shares-for-cost rounds down (with `div_wide`).

The quote path works on the lean, stored as i64 in Q40 (LEAN_SHIFT = 40). `lean_delta(x, b)` is
(x << 40) / b rounded away from zero. Weights use the distance d = theta_max - theta_w: states
with d > 44 << 40 get weight 0, the rest get e^-d via `exp2_neg((d * LOG2_E) >> 40)`, a
1024-entry table of 2^(-j/1024) plus the cubic 1 - z + z^2/2 - z^3/6 with the square and cube in
u64. The Rust quote memoises e^-d in a 16-slot cache; that only saves work, so the mirror
computes each value directly. `scripts/gen_tables.py` reproduces `crates/amm-math/src/tables.rs`
byte for byte (40-digit Decimal), all four tables, and a test compares them when the crate is
present. `vectors/fixed_point.json` holds integer input/output pairs for exp, ln, exp2_neg,
lean_delta, mul_wide, div_wide, trade_cost, shares_for_cost, quote/set_probability,
liquidity_at, opening_liquidity and fees.
Measured error versus math.exp / math.log: below 1e-12 relative (exp on [-12, 40], ln on
[1e-9, 1e9], exp2_neg on [0, 30] where the result is above 1e-5), below 4e-18 absolute for
tiny exp results.

## Simulation

Each match is a 7-leg cluster: HOME, DRAW, AWAY, OVER15, OVER25, OVER35, BTTS (128 states, 15
valid). The keeper's base is an independent-Poisson score model fitted to the 1X2 and over/under
2.5 odds (margin removed proportionally), drifting from the opening line to the closing line
across the window, re-posted every 5% of the window with small noise (and lagged in the
keeper-lag scenario), each update limited to a 20% move per state.

* Recreational turns: a match result plus 1-3 goal legs (2-4 legs), result picked with
  probability ~ price^0.7, goal legs YES 70% of the time, stake lognormal with median $17,
  sized with `shares_for_budget`; 12% of recreational turns cash out an open recreational bet.
* Sharps (closing-line, news, pro, top-tier): a belief over states from goal rates with
  log-noise 3%/7%/4.5%/2.5% around the closing line (closing-line sharp) or the true rates
  (others); pro and top-tier also know the true Dixon-Coles correlation. Each turn they
  scan every AND of 1-3 leg conditions, size toward their fair price net of fees (capped at
  $150-$400 per trade) and trade only when expected profit beats 2% of the stake.
* Insider: half of the belief on the realized state, $600 per trade.
* About 64 turns per match; a $5,000 deposit, about 5x the recreational volume.

Synthetic data: same leagues, seasons and schedule sizes as the real files (10,705 matches),
goals from team-strength Poisson rates (home ~1.5, away ~1.2) with a Dixon-Coles adjustment
(rho = -0.08), bookmaker odds from noisy rates with a power-method margin (favourite-longshot
bias), closing odds less noisy than opening odds.

## Results on synthetic data and how they differ from the spec

See `results/backtest_synthetic.md` and `results/benchmarks_synthetic.md` (lean pricing).

* LP returns are close to the spec's v0.3 column: realistic +1.00% per match (spec +0.86%),
  held-out +0.85% (+0.87%), keeper lag +0.97% (+0.83%), deposit doubled +0.46% (+0.26%).
  Fill rates match (77% of recreational bets in full, 96% at least partly). Worst matches lose
  20-26% of the deposit (spec: 25%). Seed-to-seed standard errors are 0.05-0.1 points, so
  differences under ~0.2 points between rows are not meaningful.
* Moving from the old L/b(t) quote rule to lean pricing raised LP returns by 0.2-0.45 points
  per match in every row without the insider (realistic +0.71% -> +1.00%). Under the old rule
  every later trade and cash-out saw prices that had drifted toward what the pool owes, so part
  of each decay step went to traders; with lean pricing it no longer does.
* Recreational trader cost is about 8%, well below the spec's ~13%. In this simulator the
  recreational cost is fees (~3%) plus the pool's lean and the gap between the keeper's
  independent-Poisson prior and the true correlated scores; the spec's figure presumably also
  reflects real-odds biases and trader behaviour that synthetic odds and random combo choice
  do not reproduce. The realized cost is noisy (longshot combos), so an expected cost at the
  true probabilities is reported alongside.
* Sharp-heavy +0.97%, realistic +1.00%, retail-heavy +1.13%: the spec's order, but the gaps
  are within noise. Noisy sharps (closing-line and news) lose to fees and the lean, so more
  sharp turns also means more fee income. How good the simulated sharps are decides this,
  which is the open question the spec flags.
* The extreme insider costs LPs much more here (-4.6% per match against the spec's -0.7%):
  this insider puts half its belief on the realized state and trades up to $600 a turn. With
  lean pricing the pool no longer leans harder against its positions late in the window, so
  late insider buys are cheaper than under the old rule (-2.9%).
* Real data will differ again: run the same commands with `--data csv` after fetching.

### Notes for the onchain implementation

The two earlier findings no longer reproduce with lean pricing. The decay round trip loses
money in every configuration (benchmark section 5). The Appendix A3 per-state bound holds in
the fuzz: 0 breaks in all three fixed-base configurations, including v0.1 with decaying b,
where the old rule gave 2. The per-state count in the first fuzz row compares against the
opening prior while the keeper moves the base, so it is not a bound check. The solvency
invariant and the global bound never break.

An earlier edge case is closed: a sell cut down to 0.25 b(t) used to lose the minimum-trade
exemption, which could strand chunks worth under $1 on a cheap state until settlement. Asking
for the whole position now keeps the exemption through the cut, in the model and onchain. The
section 5 numbers predate that change; leftovers there are marked at the final price.
