# LP back-test (synthetic data)

Command: `python3 -m combo_amm.backtest --data synthetic --scenario all --seeds 3 --matches 3000 --out results/backtest_synthetic.md`  
Runtime: 95 s. LP return is per match as a share of the deposit, averaged over all matches and seeds (± standard error across seeds). Trader cost is recreational stakes lost including fees: (paid − cash-outs − payouts) / paid. Fill = bets filled in full; "any" includes partial fills. Expected cost values each recreational position at the true joint probabilities instead of the realized result (on CSV data, at the closing-line fit with the assumed correlation).

| Test | LP return / match | Spec v0.3 LP | Rec. trader cost | Rec. cost (expected) | Spec v0.3 cost | Fill (full / any) | Worst match LP | Matches |
|---|---|---|---|---|---|---|---|---|
| Realistic mix | +1.00% ± 0.09 | +0.86% | 7.6% | 8.3% | 13.3% | 77% / 96% | -21.3% | 9000 |
| Sharp-heavy mix (40% sharp turns) | +0.97% ± 0.06 | +0.72% | 7.8% | 8.5% | 14.2% | 74% / 95% | -22.1% | 9000 |
| Retail-heavy mix (10% sharp turns) | +1.13% ± 0.06 | +1.03% | 7.4% | 8.0% | 11.8% | 81% / 96% | -26.3% | 9000 |
| Extreme insider on 3% of turns | -4.63% ± 0.02 | -0.73% | 21.1% | 8.1% | 27.3% | 75% / 95% | -22.7% | 9000 |
| Held-out seasons, realistic mix | +0.85% ± 0.08 | +0.87% | 8.5% | 8.3% | 13.8% | 77% / 96% | -19.8% | 9000 |
| Keeper lags 10% of the window | +0.97% ± 0.09 | +0.83% | 7.8% | 8.3% | 13.4% | 77% / 96% | -21.3% | 9000 |
| Deposit doubled ($10,000) | +0.46% ± 0.06 | +0.26% | 6.6% | 6.7% | 13.3% | 92% / 99% | -24.3% | 9000 |

## Detail

| Test | Median LP | Matches with LP loss | Rec. volume / match | Protocol fees / match | P&L per match by trader type (USDC) |
|---|---|---|---|---|---|
| Realistic mix | +1.22% | 43% | $827 | $16.51 | closing -3.9, news -9.5, pro +7.3, rec -62.9, top +2.5 |
| Sharp-heavy mix (40% sharp turns) | +1.15% | 43% | $641 | $17.52 | closing -15.3, news -19.9, pro +7.5, rec -49.8, top +11.5 |
| Retail-heavy mix (10% sharp turns) | +1.82% | 42% | $1039 | $13.70 | closing -1.7, news -0.1, pro +5.8, rec -76.9, top +2.5 |
| Extreme insider on 3% of turns | -5.18% | 80% | $773 | $17.54 | closing -126.0, insider +847.0, news -131.4, pro -106.2, rec -163.0, top -106.2 |
| Held-out seasons, realistic mix | +1.07% | 44% | $826 | $16.51 | closing +0.3, news -13.2, pro +12.4, rec -70.3, top +12.0 |
| Keeper lags 10% of the window | +1.23% | 44% | $824 | $16.46 | closing -1.7, news -9.6, pro +7.6, rec -64.6, top +3.2 |
| Deposit doubled ($10,000) | +1.15% | 43% | $981 | $21.24 | closing -1.0, news -20.8, pro +14.5, rec -64.3, top +4.7 |
