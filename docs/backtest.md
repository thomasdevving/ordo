# LP back-test on real Kalshi games

Every NBA, NHL and NFL game Kalshi settled between 2026-10-01 and 2026-12-04 that the lister could have opened a pool for: 974 games (NHL 451, NFL 131, NBA 392). Each scenario runs every game 3 times with different bettor draws. Generated 2026-12-06 02:21 UTC by `pnpm --filter @predictorial/backtest run`.

**Real:** each game's pool is the one the lister builds (its own code, fed Kalshi's prices at the hour it would have listed); prices move with Kalshi's recorded price history, hourly before the game and by the minute in play; legs settle on Kalshi's official results. Every fill, fee and limit is the SDK's mirror of the on-chain program, and the keeper's repricing (before and during the game), pause rules and hedging are the production keeper's own functions.

**Simulated:** who bets, when and how much. Recreational bettors place small combos (median stake $8, mostly 2 to 4 picks, leaning slightly to favourites and overs), 40% of their money in play. Informed traders bet only when they have an edge after fees, as large as the pool allows; each scenario says who is active.

Games left out: 1 leg settled "scalar".

## LP results per pool

LP return is the vault's profit at settlement over the $2,000 deposit (unless the scenario changes it), after paying every winning bet. Kalshi arbitrage (anyone betting whenever the pool's price is below Kalshi's public price after fees) is on in every scenario except *Recreational bettors only*.

| Scenario | LP return / pool | Median | Pools losing | Worst pool | 5th percentile | Bets filled (stake) | Protocol fees / pool |
|---|---|---|---|---|---|---|---|
| Production settings | +0.80% ± 0.20 | -0.27% | 50% | -26.2% | -14.7% | $757 | $6.34 |
| Keeper before 5 December | -0.24% ± 0.17 | -1.55% | 57% | -21.2% | -13.2% | $871 | $9.65 |
| Recreational bettors only | +1.20% ± 0.20 | +0.32% | 49% | -24.8% | -14.6% | $733 | $5.77 |
| News traders | -3.05% ± 0.18 | -4.83% | 74% | -27.1% | -15.3% | $828 | $9.36 |
| Correlation sharps | +1.16% ± 0.22 | -1.77% | 55% | -26.2% | -14.1% | $790 | $7.93 |
| Keeper 60 s behind Kalshi | -3.40% ± 0.11 | -2.91% | 77% | -27.6% | -13.5% | $938 | $11.15 |
| Insiders on 3% of games | +0.51% ± 0.20 | -0.73% | 52% | -26.2% | -14.7% | $759 | $6.38 |
| All informed traders at once | -2.69% ± 0.11 | -1.98% | 73% | -29.5% | -12.5% | $975 | $12.46 |
| All informed traders, keeper before 5 December | -0.37% ± 0.08 | -0.01% | 50% | -21.2% | -7.8% | $1051 | $12.62 |
| Production without hedging | +0.80% ± 0.20 | -0.27% | 50% | -26.2% | -14.7% | $757 | $6.34 |
| Hedge from 25% exposure | -0.99% ± 0.27 | -3.97% | 63% | -36.3% | -19.1% | $1178 | $9.43 |
| Deeper pools: $5,000 deposit | +0.02% ± 0.21 | +2.36% | 41% | -28.7% | -20.8% | $1180 | $8.76 |
| Low volume: $500 per pool | -0.04% ± 0.20 | +2.62% | 39% | -30.3% | -23.5% | $326 | $2.84 |
| Volume: $1,000 per pool | +0.17% ± 0.22 | +2.15% | 43% | -30.8% | -20.3% | $514 | $4.31 |
| High volume: $5,000 per pool | +1.34% ± 0.11 | +0.81% | 41% | -21.8% | -6.9% | $1044 | $8.97 |

- **Production settings:** What runs today: pools open when the lister would open them, the keeper keeps what the pool quotes on Kalshi's price before and during the game, hedges exposed vaults, and anyone may trade against Kalshi's public price.
- **Keeper before 5 December:** The keeper as it ran until 5 December: no repricing until 15 minutes before kickoff, and in play it fitted the base alone, so the lean from earlier trades pushed the price past Kalshi.
- **Recreational bettors only:** No informed traders at all: the ceiling.
- **News traders:** Some bettors know where Kalshi's price will be three hours later (injury and lineup news before the market has it).
- **Correlation sharps:** Bettors who learned from the other half of the season how these legs really move together, and bet every combo the model misprices.
- **Keeper 60 s behind Kalshi:** The keeper's price trails Kalshi by a full minute and fast bettors trade on the gap, before and during the game. Production polls every few seconds; this is a stress test.
- **Insiders on 3% of games:** On 3% of games someone knows the result two hours before kickoff and buys it until the pool stops selling.
- **All informed traders at once:** Kalshi arbitrage, news, correlation sharps, a keeper 60 s behind and insiders on 3% of games, together.
- **All informed traders, keeper before 5 December:** The stress case with the old keeper.
- **Production without hedging:** As production, with the keeper's hedging turned off.
- **Hedge from 25% exposure:** Production, with the keeper hedging once any outcome owes 25% of the vault's cash instead of 60%. The exposure limit stops bets at 35%, so at 60% hedging almost never starts.
- **Deeper pools: $5,000 deposit:** Production settings with $5,000 of LP money per pool and the same $2,000 of recreational volume.
- **Low volume: $500 per pool:** Production settings with a quarter of the recreational volume.
- **Volume: $1,000 per pool:** Production settings with half the recreational volume.
- **High volume: $5,000 per pool:** Production settings with 2.5 times the recreational volume.

## By league (production settings)

| League | Pools | LP return / pool | Pools losing |
|---|---|---|---|
| NHL | 1353 | +0.86% ± 0.30 | 52% |
| NFL | 393 | +0.46% ± 0.52 | 51% |
| NBA | 1176 | +0.85% ± 0.33 | 49% |

## Who won and who lost

Profit per pool by trader type. Positive means the traders took money from the pool.

| Scenario | Recreational | Kalshi arbitrage | News traders | Correlation sharps | Insiders |
|---|---|---|---|---|---|
| Production settings | −$30 | +$7.35 | – | – | – |
| Keeper before 5 December | −$65 | +$60 | – | – | – |
| Recreational bettors only | −$30 | – | – | – | – |
| News traders | −$23 | −$0.84 | +$76 | – | – |
| Correlation sharps | −$32 | +$0.44 | – | +$0.35 | – |
| Keeper 60 s behind Kalshi | −$18 | +$74 | – | – | – |
| Insiders on 3% of games | −$33 | +$7.35 | – | – | +$8.89 |
| All informed traders at once | −$15 | +$35 | +$24 | −$5.95 | +$2.66 |
| All informed traders, keeper before 5 December | −$60 | +$28 | +$29 | −$8.16 | +$6.17 |
| Production without hedging | −$30 | +$7.35 | – | – | – |
| Hedge from 25% exposure | −$51 | +$9.83 | – | – | – |
| Deeper pools: $5,000 deposit | −$31 | +$21 | – | – | – |
| Low volume: $500 per pool | −$12 | +$10 | – | – | – |
| Volume: $1,000 per pool | −$17 | +$9.57 | – | – | – |
| High volume: $5,000 per pool | −$41 | +$5.40 | – | – | – |

## The same limits for everyone

No trader is ever refused for winning: the program has no per-wallet state that could do it. A bet is cut down or refused only by the pool's own rules, which apply to every wallet alike: one bet may move at most 25% of the pool's depth, and the vault may owe at most 35% of its cash on any one outcome. Below: share of shares asked for that filled, and how often each limit applied, by trader type.

**Production settings**

| Trader | Bets | Filled | Cut by bet size | Cut or refused by exposure | Paused or closed | Profit |
|---|---|---|---|---|---|---|
| Recreational | 284703 | 33% | 2% | 44% | 3% | −$86892 |
| Kalshi arbitrage | 40250 | 2% | 0% | 28% | 67% | +$21490 |

**All informed traders at once**

| Trader | Bets | Filled | Cut by bet size | Cut or refused by exposure | Paused or closed | Profit |
|---|---|---|---|---|---|---|
| Recreational | 285386 | 13% | 1% | 78% | 3% | −$43124 |
| Kalshi arbitrage | 186797 | 3% | 0% | 57% | 36% | +$102808 |
| News traders | 72551 | 4% | 1% | 81% | 0% | +$70682 |
| Correlation sharps | 496797 | 1% | 0% | 82% | 17% | −$17379 |
| Insiders | 1082 | 1% | 0% | 100% | 0% | +$7769 |

## Are the combo prices right?

Every pair of legs in every opening pool, each side, scored against what happened (20544 two-pick combos). Lower is better. "Independent" multiplies the single-leg prices, which is how a book that ignores correlation prices a combo.

| | Ordo's joint price | Multiplied singles |
|---|---|---|
| Brier score | 0.1689 | 0.1742 |
| Log loss | 0.5049 | 0.5259 |

Calibration of the joint price: combos grouped by the price Ordo gave them, against how often they landed.

| Priced at | Combos | Average price | Landed |
|---|---|---|---|
| 0–10% | 2558 | 2.3% | 3.2% |
| 10–20% | 4323 | 15.3% | 14.5% |
| 20–30% | 7006 | 24.8% | 24.5% |
| 30–40% | 3789 | 34.6% | 35.5% |
| 40–50% | 2019 | 45.4% | 45.3% |
| 50–60% | 795 | 52.6% | 52.2% |
| 60–70% | 52 | 63.2% | 67.3% |
| 70–80% | 2 | 73.7% | 100.0% |

## What this does not show

- **Real flow.** Who bets and how much is a model. The volume rows show how much the answer depends on it.
- **Seconds.** Kalshi's history is by the minute, so in-play pauses and the keeper's reaction are modelled at that grain; the keeper polls every 6 seconds and the simulated one does too, between minute prices.
- **Hedging fills.** Hedges are assumed to fill at Kalshi's mid plus 1.5¢, as the keeper quotes them; on mainnet they would buy DFlow's tokens of the same Kalshi market.
- **Player props.** Pools in this sample have the legs the lister could build when it listed; props listed later are not added.
