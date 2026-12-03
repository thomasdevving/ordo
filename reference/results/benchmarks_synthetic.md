# Benchmarks (synthetic data)

Command: `python3 -m combo_amm.benchmarks --data synthetic --matches 1500 --seeds 3 --out results/benchmarks_synthetic.md`

## 1. Solvency fuzz

300 random clusters per row (2-6 legs, random valid masks, random floored priors, deposits $500-$20,000), 300 random actions each: buys by shares or amount (35% of them piling into the cheapest state), partial and full sells, b decaying over the window, and in the first row random keeper base updates. The invariant Cash >= max L is checked after every action.

| Configuration | Actions | Executed | Clipped | Refused | Invariant breaks | Worst LP P&L / deposit | Worst loss / (b0 ln(1/p_min)) | Global bound breaks | Per-state bound breaks |
|---|---|---|---|---|---|---|---|---|---|
| v0.3 defaults (exposure limit, fees, b decay, base updates) | 90000 | 57138 | 19751 | 32862 | 0 | -55.7% | 0.093 | 0 | 25 |
| v0.3 defaults, fixed base | 90000 | 56407 | 19114 | 33593 | 0 | -27.6% | 0.046 | 0 | 0 |
| v0.1 fixed base, depth 1, no fees, b decay | 90000 | 62973 | 27981 | 27027 | 0 | -53.4% | 0.534 | 0 | 0 |
| v0.1 fixed base, depth 1, no fees, fixed b | 90000 | 64380 | 22545 | 25620 | 0 | -62.9% | 0.629 | 0 | 0 |

Global bound: LP loss <= b0 ln(1/p_min) = 6.91 b0. Per-state bound (Appendix A3): loss in state w <= b0 ln(1/p0(w)). With lean pricing both hold for any non-increasing b and a fixed base, so the fixed-base rows must show 0 breaks. The per-state count in the first row compares against the opening prior although the keeper moves the base, so it is reported but is not a bound. In v0.3 the deposit is only 1/6 of 6.91 b0, so the hard limit there is the solvency check: LP loss <= deposit.

## 2. Capital efficiency

Capital to back every open position on its own (sum of shares, each paying $1) vs what one cluster vault must hold (max over valid states of L), measured at kickoff on the simulated flow.

| Flow | Matches | Open positions / match | Separate backing / match | Cluster vault / match | Ratio (sum) | Median ratio |
|---|---|---|---|---|---|---|
| Spec example (3 positions) | 1 | 3 | $250 | $100 | 2.50x | 2.50x |
| Realistic mix | 4500 | 48.9 | $11345 | $2371 | 4.79x | 4.76x |
| 10% informed flow | 4500 | 48.3 | $9737 | $2171 | 4.48x | 4.46x |
| 20% informed flow | 4500 | 47.3 | $9789 | $2183 | 4.48x | 4.47x |

## 3. Joint vs independent pricing

10705 matches. Joint = combo price from the keeper's prior at the opening line (independent-Poisson score model fitted to 1X2 and over/under 2.5, 0.1% floor). Independent = product of the same prior's leg prices. Lower is better for all three scores; ECE is the 10-bin expected calibration error. The truth columns use the generating model of the synthetic data (a lower bound).

| Combo | Realized freq. | Mean joint price | Mean product price | Brier joint | Brier product | Log-loss joint | Log-loss product | ECE joint | ECE product | Brier truth |
|---|---|---|---|---|---|---|---|---|---|---|
| HOME YES AND OVER25 YES | 0.271 | 0.267 | 0.228 | 0.1865 | 0.1886 | 0.5567 | 0.5622 | 0.0077 | 0.0424 | 0.1852 |
| HOME YES AND BTTS YES | 0.210 | 0.205 | 0.234 | 0.1606 | 0.1612 | 0.4981 | 0.4998 | 0.0065 | 0.0240 | 0.1597 |
| HOME YES AND BTTS NO | 0.220 | 0.233 | 0.204 | 0.1665 | 0.1666 | 0.5117 | 0.5120 | 0.0145 | 0.0165 | 0.1656 |
| AWAY YES AND OVER25 YES | 0.184 | 0.183 | 0.161 | 0.1435 | 0.1441 | 0.4568 | 0.4588 | 0.0061 | 0.0236 | 0.1429 |
| AWAY YES AND BTTS YES | 0.154 | 0.151 | 0.168 | 0.1266 | 0.1269 | 0.4158 | 0.4169 | 0.0088 | 0.0157 | 0.1263 |
| DRAW YES AND OVER25 NO | 0.197 | 0.184 | 0.124 | 0.1554 | 0.1606 | 0.4874 | 0.5088 | 0.0132 | 0.0722 | 0.1546 |
| DRAW YES AND BTTS YES | 0.188 | 0.177 | 0.129 | 0.1524 | 0.1558 | 0.4825 | 0.4960 | 0.0113 | 0.0583 | 0.1522 |
| OVER25 YES AND BTTS YES | 0.432 | 0.419 | 0.282 | 0.2356 | 0.2581 | 0.6638 | 0.7199 | 0.0148 | 0.1503 | 0.2338 |
| OVER25 YES AND BTTS NO | 0.090 | 0.094 | 0.230 | 0.0812 | 0.1012 | 0.2991 | 0.3688 | 0.0046 | 0.1403 | 0.0811 |
| OVER15 NO AND DRAW YES | 0.077 | 0.071 | 0.065 | 0.0696 | 0.0698 | 0.2623 | 0.2634 | 0.0057 | 0.0117 | 0.0694 |
| HOME YES AND OVER25 YES AND BTTS YES | 0.210 | 0.205 | 0.126 | 0.1606 | 0.1679 | 0.4981 | 0.5292 | 0.0065 | 0.0840 | 0.1597 |
| AWAY YES AND OVER25 YES AND BTTS YES | 0.154 | 0.151 | 0.089 | 0.1266 | 0.1311 | 0.4158 | 0.4400 | 0.0088 | 0.0656 | 0.1263 |
| HOME YES AND OVER35 YES AND BTTS NO | 0.026 | 0.024 | 0.059 | 0.0245 | 0.0257 | 0.1115 | 0.1260 | 0.0018 | 0.0336 | 0.0245 |
| DRAW YES AND OVER15 YES AND OVER35 NO | 0.120 | 0.113 | 0.128 | 0.1051 | 0.1051 | 0.3646 | 0.3648 | 0.0066 | 0.0083 | 0.1049 |
| **All combos** | | | | **0.1353** | **0.1402** | **0.4303** | **0.4476** | **0.0041** | **0.0269** | 0.1347 |

## 4. Adversarial flow

Recreational flow plus an informed trader on 10% or 20% of turns who knows the true joint (true goal rates and the Dixon-Coles correlation, no noise) and buys whenever expected profit after fees beats 2% of the stake, up to $300 a trade. $5,000 deposit, v0.3 parameters.

| Flow | Matches | LP return / match | Worst match LP | Informed P&L / match | Informed share of volume | Rec. P&L / match | Worst loss / deposit bound | Worst loss / 6.91 b0 |
|---|---|---|---|---|---|---|---|---|
| 10% informed flow | 4500 | +0.80% ± 0.22 | -25.6% | +31.5 | 33% | -83.5 | 0.256 | 0.043 |
| 20% informed flow | 4500 | +0.52% ± 0.16 | -24.5% | +35.6 | 41% | -73.6 | 0.245 | 0.041 |

Both bound columns must stay below 1 (loss within the deposit, and within the v0.1 reference bound).

## 5. Decay round trip

One trader, base held fixed, football cluster priced at rates 1.5 / 1.2: buy the target as far as the guards allow at the open, then sell everything at t_sell. With lean pricing the prices do not move as b decays, so the sale walks back down the same price path at a smaller depth and the round trip loses money even without fees. The last rows run the spec's original wording (quotes recomputed from L / b(t)) for comparison: there the shrinking b alone raises the price of what the pool owes and the round trip is a riskless profit paid by LPs. Shares left unsold (each 0.25 b chunk worth under the $1 minimum) are marked at the final price.

| Parameters | Target | Opening price | Sell at t | Bought (shares) | Paid | Received | Unsold (value) | Round-trip profit | Profit / deposit | Per-state bound broken |
|---|---|---|---|---|---|---|---|---|---|---|
| v0.3 | HOME YES AND OVER25 YES | 0.265 | 0.5 | 1973 | $647 | $557 | 0 ($0) | $-90 | -1.80% | no |
| v0.3 | HOME YES AND OVER25 YES | 0.265 | 1.0 | 1973 | $647 | $447 | 0 ($0) | $-200 | -4.00% | no |
| v0.3 | AWAY YES AND OVER35 YES | 0.083 | 0.5 | 1815 | $192 | $164 | 0 ($0) | $-28 | -0.56% | no |
| v0.3 | AWAY YES AND OVER35 YES | 0.083 | 1.0 | 1815 | $192 | $128 | 0 ($0) | $-63 | -1.27% | no |
| v0.3 | cheapest single state | 0.008 | 0.5 | 1753 | $17 | $15 | 0 ($0) | $-3 | -0.05% | no |
| v0.3 | cheapest single state | 0.008 | 1.0 | 1753 | $17 | $11 | 0 ($0) | $-6 | -0.11% | no |
| v0.3, b fixed (no decay) | HOME YES AND OVER25 YES | 0.265 | 0.5 | 1973 | $647 | $593 | 0 ($0) | $-54 | -1.07% | no |
| v0.3, b fixed (no decay) | HOME YES AND OVER25 YES | 0.265 | 1.0 | 1973 | $647 | $593 | 0 ($0) | $-54 | -1.07% | no |
| v0.3, b fixed (no decay) | AWAY YES AND OVER35 YES | 0.083 | 0.5 | 1815 | $192 | $176 | 0 ($0) | $-16 | -0.31% | no |
| v0.3, b fixed (no decay) | AWAY YES AND OVER35 YES | 0.083 | 1.0 | 1815 | $192 | $176 | 0 ($0) | $-16 | -0.31% | no |
| v0.3, b fixed (no decay) | cheapest single state | 0.008 | 0.5 | 1753 | $17 | $16 | 0 ($0) | $-1 | -0.03% | no |
| v0.3, b fixed (no decay) | cheapest single state | 0.008 | 1.0 | 1753 | $17 | $16 | 0 ($0) | $-1 | -0.03% | no |
| v0.1 (depth 1, no limit, no fees), buy to price 0.9 | HOME YES AND OVER25 YES | 0.265 | 0.5 | 2352 | $1465 | $1148 | 0 ($0) | $-317 | -6.35% | no |
| v0.1 (depth 1, no limit, no fees), buy to price 0.9 | HOME YES AND OVER25 YES | 0.265 | 1.0 | 2352 | $1465 | $586 | 769 ($14) | $-865 | -17.31% | no |
| v0.1 (depth 1, no limit, no fees), buy to price 0.9 | AWAY YES AND OVER35 YES | 0.083 | 0.5 | 3438 | $1701 | $1240 | 0 ($0) | $-460 | -9.21% | no |
| v0.1 (depth 1, no limit, no fees), buy to price 0.9 | AWAY YES AND OVER35 YES | 0.083 | 1.0 | 3438 | $1701 | $613 | 1791 ($28) | $-1060 | -21.20% | no |
| v0.1 (depth 1, no limit, no fees), buy to price 0.9 | cheapest single state | 0.008 | 0.5 | 5248 | $1774 | $1255 | 1537 ($12) | $-508 | -10.16% | no |
| v0.1 (depth 1, no limit, no fees), buy to price 0.9 | cheapest single state | 0.008 | 1.0 | 5248 | $1774 | $619 | 3601 ($57) | $-1098 | -21.97% | no |
| old rule: v0.3 quoting from L/b(t) | HOME YES AND OVER25 YES | 0.265 | 0.5 | 1973 | $647 | $634 | 0 ($0) | $-14 | -0.27% | no |
| old rule: v0.3 quoting from L/b(t) | HOME YES AND OVER25 YES | 0.265 | 1.0 | 1973 | $647 | $781 | 0 ($0) | $+134 | +2.68% | no |
| old rule: v0.3 quoting from L/b(t) | AWAY YES AND OVER35 YES | 0.083 | 0.5 | 1815 | $192 | $191 | 0 ($0) | $-1 | -0.01% | no |
| old rule: v0.3 quoting from L/b(t) | AWAY YES AND OVER35 YES | 0.083 | 1.0 | 1815 | $192 | $255 | 0 ($0) | $+63 | +1.27% | no |
| old rule: v0.3 quoting from L/b(t) | cheapest single state | 0.008 | 0.5 | 1753 | $17 | $17 | 0 ($0) | $+0 | +0.00% | no |
| old rule: v0.3 quoting from L/b(t) | cheapest single state | 0.008 | 1.0 | 1753 | $17 | $24 | 0 ($0) | $+7 | +0.13% | no |

Runtime: 38 s.
