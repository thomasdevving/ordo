# Benchmarks

Onchain numbers come from LiteSVM running the built program; model numbers
from `reference/`. Matches in the model runs are synthetic, drawn from a
Poisson goal model fitted to Premier League odds.

## 1. Compute per trade

`cargo test -p combo-amm --test compute -- --nocapture`. Includes the token
CPIs and the compute-budget instruction. "Scattered" loads the book with 24
random combos first so nearly every state has a different lean and the exp
memo rarely hits.

| Book | States | Buy (shares) | Buy (amount) | Sell | Sell (whole position) |
|---|---:|---:|---:|---:|---:|
| typical | 64 | 48,902 | 59,791 | 50,699 | 49,594 |
| typical | 128 | 68,477 | 82,355 | 69,092 | 66,485 |
| typical | 256 | 103,134 | 122,974 | 100,940 | 106,571 |
| scattered | 64 | 62,939 | 70,835 | 60,423 | 60,449 |
| scattered | 128 | 91,456 | 99,358 | 88,873 | 88,895 |
| scattered | 256 | 154,529 | 162,415 | 151,807 | 151,819 |

Gate: < 200,000 CU at 256 states. Worst case 162k.

## 2. Solvency

Onchain: `FUZZ_SEEDS=50 FUZZ_STEPS=250 cargo test --release -p combo-amm --test fuzz`.
Random buys, sells and cash-outs by four traders, b decaying, with and without
keeper base updates, then settlement on a random valid state and every claim.
After every instruction the vault balance equals `cash` and covers the worst
valid state; at the end the vault is empty and every winning share was paid.
With a fixed base the LP's loss stays within `b0 · ln(1/p0(ω*))`.
Result: 25,000 steps, 0 breaks.

Model (300 clusters × 300 actions per row):

| Configuration | Invariant breaks | Worst LP / deposit | Worst / 6.91·b0 |
|---|---:|---:|---:|
| v0.3, keeper base updates | 0 | −55.7% | 0.093 |
| v0.3, fixed base | 0 | −27.6% | 0.046 |
| v0.1, b decay | 0 | −53.4% | 0.534 |
| v0.1, fixed b | 0 | −62.9% | 0.629 |

## 3. Capital efficiency

Capital to back each open position separately vs what one cluster vault needs
(max over valid states of `L`), measured at kickoff.

| Flow | Separate backing / match | Cluster vault / match | Ratio |
|---|---:|---:|---:|
| Spec example (3 positions) | $250 | $100 | 2.50× |
| Realistic mix | $11,345 | $2,371 | 4.79× |
| 10% informed flow | $9,737 | $2,171 | 4.48× |
| 20% informed flow | $9,789 | $2,183 | 4.48× |

## 4. Joint vs independent pricing

10,705 matches, 14 common football combos priced from the joint prior vs the
product of the same prior's leg prices. Lower is better.

| | Joint | Product of legs |
|---|---:|---:|
| Brier | 0.1353 | 0.1402 |
| Log-loss | 0.430 | 0.448 |
| Calibration error | 0.004 | 0.027 |

The gap is largest where legs are strongly linked: "over 2.5 and both teams
score" happens 43% of the time; the joint prices it at 42%, the product at 28%.

## 5. LP back-test

$5,000 deposit, v0.3 parameters, 3 × 3,000 matches per row.

| Scenario | LP return / match | Recreational cost | Fill (full / any) | Worst match |
|---|---:|---:|---:|---:|
| Realistic mix | +1.00% ± 0.09 | 7.6% | 77% / 96% | −21.3% |
| Sharp-heavy (40%) | +0.97% ± 0.06 | 7.8% | 74% / 95% | −22.1% |
| Retail-heavy (10%) | +1.13% ± 0.06 | 7.4% | 81% / 96% | −26.3% |
| Extreme insider (3%) | −4.63% ± 0.02 | 21.1% | 75% / 95% | −22.7% |
| Held-out seasons | +0.85% ± 0.08 | 8.5% | 77% / 96% | −19.8% |
| Keeper lags 10% | +0.97% ± 0.09 | 7.8% | 77% / 96% | −21.3% |
| Deposit doubled | +0.46% ± 0.06 | 6.6% | 92% / 99% | −24.3% |

Recreational traders lose 7–8% of stakes, about half what combo takers lose on
Kalshi and Polymarket (14–15%). An insider who knows the result on 3% of turns is
the one case LPs lose money.

## 6. Adversarial flow

An informed trader who knows the true joint (true goal rates and correlation)
trades on 10% or 20% of turns whenever the edge after fees beats 2%.

| Flow | LP return / match | Informed P&L / match | Worst match LP |
|---|---:|---:|---:|
| 10% informed | +0.80% ± 0.22 | +$31.5 | −25.6% |
| 20% informed | +0.52% ± 0.16 | +$35.6 | −24.5% |

## 7. Decay round trip

Buy as much as the guards allow at the open, hold, sell at kickoff, base
fixed. Positive means the trader profits at the LPs' expense.

| Target | Lean pricing (shipped) | Spec rule, prices from L / b(t) |
|---|---:|---:|
| Home win and over 2.5 | −$200 | +$134 |
| Away win and over 3.5 | −$63 | +$63 |
| Cheapest single state | −$6 | +$7 |

## 8. Settlement replay

Wolves 2–2 Arsenal on a Surfpool mainnet fork: the program reads `Y` for the
draw and `N` for both wins from the ledgers, settles on the draw, pays every
winning position and leaves the vault at zero. Full output in
[runs/settlement-replay.md](runs/settlement-replay.md).

## 9. Beta usage

Tracked live by the indexer at `GET /stats`: clusters, trades, volume, fees,
distinct traders and integrators, and a P&L leaderboard with open positions
marked at their cash-out value.
