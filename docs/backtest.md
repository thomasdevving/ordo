# LP back-test on real Kalshi games

Every NBA, NHL and NFL game Kalshi settled between 2026-10-01 and 2026-12-04 that the lister could have opened a pool for: 974 games (NHL 451, NFL 131, NBA 392). Each scenario runs every game 3 times with different bettor draws. Generated 2026-12-05 01:09 UTC by `pnpm --filter @predictorial/backtest run`.

**Real:** each game's pool is the one the lister builds (its own code, fed Kalshi's prices at the hour it would have listed); prices move with Kalshi's recorded price history, hourly before the game and by the minute in play; legs settle on Kalshi's official results. Every fill, fee and limit is the SDK's mirror of the on-chain program, and the keeper's repricing (before and during the game), pause rules and hedging are the production keeper's own functions.

**Simulated:** who bets, when and how much. Recreational bettors place small combos (median stake $8, mostly 2 to 4 picks, leaning slightly to favourites and overs), 40% of their money in play. Informed traders bet only when they have an edge after fees, as large as the pool allows; each scenario says who is active.

Games left out: 1 leg settled "scalar".

## LP results per pool

LP return is the vault's profit at settlement over the $2,000 deposit (unless the scenario changes it), after paying every winning bet. Kalshi arbitrage (anyone betting whenever the pool's price is below Kalshi's public price after fees) is on in every scenario except *Recreational bettors only*.

| Scenario | LP return / pool | Median | Pools losing | Worst pool | 5th percentile | Bets filled (stake) | Protocol fees / pool |
|---|---|---|---|---|---|---|---|
| Production settings | +1.78% ± 0.17 | +1.57% | 45% | -25.4% | -12.3% | $817 | $6.52 |
| Keeper before 5 December | +0.47% ± 0.10 | +0.80% | 41% | -20.5% | -9.6% | $987 | $8.22 |
| Recreational bettors only | +2.37% ± 0.19 | +2.25% | 44% | -23.7% | -13.6% | $745 | $5.96 |
| News traders | -2.19% ± 0.16 | -3.57% | 67% | -26.6% | -14.4% | $844 | $7.03 |
| Correlation sharps | +1.96% ± 0.17 | +0.45% | 48% | -25.4% | -10.7% | $884 | $6.93 |
| Keeper 60 s behind Kalshi | -2.19% ± 0.13 | -2.48% | 66% | -28.0% | -13.1% | $900 | $7.74 |
| Insiders on 3% of games | +1.59% ± 0.17 | +1.29% | 46% | -25.4% | -12.3% | $820 | $6.55 |
| All informed traders at once | -2.06% ± 0.11 | -1.58% | 66% | -28.3% | -12.2% | $964 | $8.17 |
| All informed traders, keeper before 5 December | +0.62% ± 0.08 | +1.21% | 33% | -19.4% | -7.5% | $1049 | $8.79 |
| Production without hedging | +1.78% ± 0.17 | +1.57% | 45% | -25.4% | -12.3% | $817 | $6.52 |
| Hedge from 25% exposure | +1.12% ± 0.14 | +0.63% | 45% | -27.1% | -10.6% | $1203 | $9.72 |
| Deeper pools: $5,000 deposit | +0.50% ± 0.19 | +2.49% | 41% | -27.9% | -18.7% | $1236 | $8.87 |
| Low volume: $500 per pool | +0.28% ± 0.16 | +2.00% | 39% | -29.6% | -17.8% | $313 | $2.25 |
| Volume: $1,000 per pool | +0.81% ± 0.19 | +2.50% | 41% | -28.9% | -17.7% | $540 | $4.10 |
| High volume: $5,000 per pool | +2.53% ± 0.09 | +2.51% | 22% | -21.0% | -4.8% | $1102 | $9.03 |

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
| NHL | 1353 | +1.66% ± 0.24 | 46% |
| NFL | 393 | +1.34% ± 0.44 | 48% |
| NBA | 1176 | +2.06% ± 0.27 | 43% |

## Who won and who lost

Profit per pool by trader type. Positive means the traders took money from the pool.

| Scenario | Recreational | Kalshi arbitrage | News traders | Correlation sharps | Insiders |
|---|---|---|---|---|---|
| Production settings | −$54 | +$12 | – | – | – |
| Keeper before 5 December | −$79 | +$61 | – | – | – |
| Recreational bettors only | −$53 | – | – | – | – |
| News traders | −$39 | +$0.86 | +$75 | – | – |
| Correlation sharps | −$45 | +$2.92 | – | −$3.56 | – |
| Keeper 60 s behind Kalshi | −$36 | +$72 | – | – | – |
| Insiders on 3% of games | −$57 | +$11 | – | – | +$7.43 |
| All informed traders at once | −$25 | +$37 | +$27 | −$9.45 | +$2.96 |
| All informed traders, keeper before 5 December | −$65 | +$25 | +$26 | −$12 | +$3.37 |
| Production without hedging | −$54 | +$12 | – | – | – |
| Hedge from 25% exposure | −$82 | +$19 | – | – | – |
| Deeper pools: $5,000 deposit | −$62 | +$28 | – | – | – |
| Low volume: $500 per pool | −$19 | +$11 | – | – | – |
| Volume: $1,000 per pool | −$31 | +$11 | – | – | – |
| High volume: $5,000 per pool | −$69 | +$9.85 | – | – | – |

## The same limits for everyone

No trader is ever refused for winning: the program has no per-wallet state that could do it. A bet is cut down or refused only by the pool's own rules, which apply to every wallet alike: one bet may move at most 25% of the pool's depth, and the vault may owe at most 35% of its cash on any one outcome. Below: share of shares asked for that filled, and how often each limit applied, by trader type.

**Production settings**

| Trader | Bets | Filled | Cut by bet size | Cut or refused by exposure | Paused or closed | Profit |
|---|---|---|---|---|---|---|
| Recreational | 284703 | 29% | 2% | 35% | 3% | −$158371 |
| Kalshi arbitrage | 196850 | 14% | 4% | 46% | 24% | +$35374 |

**All informed traders at once**

| Trader | Bets | Filled | Cut by bet size | Cut or refused by exposure | Paused or closed | Profit |
|---|---|---|---|---|---|---|
| Recreational | 285386 | 12% | 1% | 73% | 3% | −$73837 |
| Kalshi arbitrage | 274704 | 14% | 4% | 53% | 25% | +$109506 |
| News traders | 111220 | 15% | 7% | 63% | 0% | +$80069 |
| Correlation sharps | 509085 | 5% | 1% | 77% | 17% | −$27622 |
| Insiders | 1154 | 3% | 6% | 94% | 0% | +$8643 |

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
