# Proof

Ordo makes three claims that set it apart from sportsbooks and from the combo products on Kalshi and Polymarket:

1. **LPs make money** being the house for same-game combos.
2. **Nobody is limited for winning.** Every bet is capped by the pool's own rules, the same for every wallet.
3. **Any app can plug in and get paid**, with no sign-up, API key or contract.

This page is the evidence for each, what it doesn't show yet, and what we changed because of it. The numbers come from a back-test on real Kalshi games ([backtest.md](backtest.md)), from the settled pools on devnet (the indexer's `/vaults`), and from a bet another app routed on devnet ([integrate.md](integrate.md)). The app shows the same evidence live at [ordo-bet.vercel.app/#/proof](https://ordo-bet.vercel.app/#/proof).

## 1. LPs make money

**The test.** Every NBA, NHL and NFL game Kalshi settled from 1 October to 4 December 2026 that the lister could have opened a pool for: 974 games, each run three times with different bettor draws. Everything except who bets is real or production code:
- the pool is the one the lister would have built from Kalshi's prices at the hour it would have listed;
- prices follow Kalshi's recorded history (hourly before the game, by the minute in play);
- fills, fees and limits are the SDK's mirror of the on-chain program;
- repricing, pauses and hedging are the keeper's own functions;
- every leg settles on Kalshi's official result.

Bettors are simulated: small recreational combos (median $8), plus informed traders who bet only when they have an edge after fees. Kalshi arbitrage, meaning anyone betting whenever the pool is cheaper than Kalshi's public price, is on in every scenario but one.

**Result, production settings: +0.80% of the deposit per pool (± 0.20), median −0.27%.** On a $2,000 pool that is about $16 per game, before any cost of capital. Half of all pools lose money, the worst lost 26.2% and the 5th percentile lost 14.7%. The vault owes at most 35% of its cash on any outcome, so no pool can lose more than that.

These are the prices since 6 December, set to undercut Kalshi's combos ([below](#what-bettors-pay-ordo-against-kalshis-own-combos)). The pricing before that gave LPs +1.78% per pool, with 45% of pools losing, and charged bettors almost twice as much.

| | LP return per pool | Pools losing | Before 6 December |
|---|---|---|---|
| Production settings | +0.80% ± 0.20 | 50% | +1.78% |
| Recreational bettors only (no informed traders) | +1.20% ± 0.20 | 49% | +2.37% |
| Correlation sharps (learned the real correlations from half the season) | +1.16% ± 0.22 | 55% | +1.96% |
| Insiders who know the result on 3% of games | +0.51% ± 0.20 | 52% | +1.59% |
| News traders (know Kalshi's price three hours ahead) | −3.05% ± 0.18 | 74% | −2.19% |
| Keeper 60 s behind Kalshi (stress test) | −3.40% ± 0.11 | 77% | −2.19% |
| All informed traders at once | −2.69% ± 0.11 | 73% | −2.06% |
| Recreational volume $500 per pool | −0.04% ± 0.20 | 39% | +0.28% |
| Recreational volume $5,000 per pool | +1.34% ± 0.11 | 41% | +2.53% |

**What this proves:**
- **The joint pricing holds.** Traders who know the real correlations between legs break even: +$0.35 per pool, on 1% of what they ask for. Across 20,544 two-pick combos, Ordo's joint price scores better than multiplying single-leg prices: Brier 0.1689 vs 0.1742, log loss 0.5049 vs 0.5259. Its calibration lands within about a point in every bucket with real data. This is the part of the design that competitors can't easily copy.
- **Arbitrage against Kalshi no longer drains the pool.** It takes $7 per pool, after the fix below.
- **LPs earn the fees on recreational flow,** and more flow is better. The result depends on volume: at $500 of recreational betting per pool LPs break even, at $5,000 they make +1.34%.

**What it doesn't prove:**
- **Traders who know where Kalshi is going beat the pool.** A pool that tracks Kalshi gives Kalshi's price to anyone, including someone who knows the next move. With news traders active, LPs lose about 3% per pool. The defences are the fee (2.5% plus size), the surcharge near the exposure limit, the per-bet size cap and the exposure cap, and they are not enough against a trader who is right every time. Whether such traders exist at scale is a question about real flow, which the back-test can't answer.

  **Pre-kickoff fees don't fix it (tested 5 December under the earlier pricing, on every other game, one seed):**
  - A flat fee of up to +3% before kickoff cut news traders' profit only from $64 to $55 per pool. Their edge, often 10–20%, is far bigger than any fee.
  - A bigger size fee and fee cap before kickoff did a little better: $49.
  - A steeper exposure surcharge got it down to $44.
  - A smaller maximum bet got it to $39, but it also cut a fifth of recreational volume.

  Every version cost recreational bettors more than it took from news traders. For example, the size fee raised their cost from 7.5% to 10% of stake. The higher LP return those variants show comes almost entirely from recreational bettors paying more, and the back-test assumes they keep betting at the higher price. The pricing sweep of 6 December (below) confirmed it across about 500 settings: no fee, depth or limit charges news traders without charging ordinary bettors about as much. What's left to try is a lever outside the price, such as how fast the keeper re-centres the price after a run of one-sided bets.
- **Real bettors.** The flow is a model. Devnet's settled pools show the accounting works, not the business. The LPs of 10 settled pools got back exactly deposit plus the computed result, to the unit. But the bets on them are mostly our own tests.
- **Hedging doesn't help yet.** At the production trigger (60% of cash) the keeper never hedges, because the exposure cap stops bets at 35%. Hedging from 25% cost LPs money (−0.99% instead of +0.80%), because hedges pay Kalshi's price plus a spread. On mainnet they would buy DFlow's tokens of the same markets.

### What we changed because of it

The first run, with the keeper as it was, gave LPs **+0.47% per pool**, and Kalshi arbitrage took $61 of every pool. Two things caused it:

1. **No repricing before the game.** A pool kept its listing price for up to a day while Kalshi moved, until 15 minutes before kickoff. Anyone watching Kalshi took the difference.
2. **Fitting the base, not the price.** The keeper fitted the pool's base table to Kalshi and left the lean that trading adds on top. Once the base caught up with Kalshi, the lean from the trades that had moved it pushed the price past Kalshi, so the next trader got the other side cheap.

Since 5 December the keeper fixes both:
- it keeps every pool on Kalshi's current price before the game, one bounded step every 30 seconds;
- before and during the game, it fits what the pool actually quotes.

Kalshi arbitrage then took $12 per pool instead of $61, and recreational bettors lost $54 per pool instead of $79. LPs made +1.78% at the pricing of the time. The fix is live on devnet: right after deploying, the keeper's log shows pools repriced to Kalshi, and `/quote` returns Kalshi's exact mids.

The old keeper did better in one case: with every kind of informed trader at once, −0.37% against −2.69% now (at today's prices). Its stale prices overcharged recreational bettors enough to cover the informed traders, and that is not a product we want to sell. Tracking Kalshi is the honest choice, and it makes the news-trader problem above the one to solve next.

On 6 December the pricing changed too, to undercut Kalshi's combos: deeper pools, no extra in-play fee, and a surcharge that only starts near the exposure limit. Recreational bettors now lose $30 per pool instead of $54, and LPs make +0.80% instead of +1.78%. The next section has the evidence and the search behind it.

## 2. Nobody is limited for winning

Sportsbooks limit or close the accounts of customers who win; that is how they stay profitable. Ordo can't. The program keeps no record of who wins and has no per-wallet state that could cap anyone. A bet is cut down or refused only by two pool rules that apply to every wallet alike:

- **Size:** one bet can move the price by at most 25% of the pool's depth.
- **Exposure:** the vault may owe at most 35% of its cash on any one outcome.

**Evidence:**
- **In the code.** The quote and the program take no trader identity. `GET /quote` returns `maxStake`, the largest bet the pool takes on that combo right now, and it is the same number for every wallet. Every bet slip in the app shows it.
- **In the back-test.** Every refusal is one of the pool's rules (size, minimum, exposure, paused or closed), checked by a unit test. The profitable traders, news traders, insiders and arbitrage, keep betting under the same rules as everyone else. With every trader type active, recreational bettors had 78% of their bets cut or refused by exposure and news traders 81%. The pool's room, not who you are, decides.

**What it doesn't prove:**
- **The limits are small.** A $2,000 pool takes tens of dollars on a long combo. In production settings, 44% of recreational bets were cut or refused by the exposure limit. "Never limited for winning" is true, but everyone is limited by the pool's size. Deeper pools take more: with a $5,000 deposit, 56% of what recreational bettors asked for filled, against 33% at $2,000. That's why outside LPs matter (claim 1).
- **The test is the operator's.** The rules are in the program and the SDK mirror; an independent audit hasn't checked them ([security.md](security.md)).

## 3. Any app can plug in and get paid

Any app can route bets to Ordo:
- quote any combo with `GET /quote`;
- build the trade with the SDK and its own token account as `integratorToken`.

The program pays the app 10% of the fee in the same transaction. There is no sign-up, API key or contract; a Blink link with `ref=` or an iframe widget does the same with no code. The guide is [integrate.md](integrate.md).

**Evidence:**
- **A routed bet, end to end.** On 5 December 2026 a fresh wallet stood in for a partner app.
  - A $5 two-pick combo on Chicago vs St. Louis was quoted through the public `/quote` and sent with the partner's token account.
  - The partner received 0.012911 USDC in the same transaction, exactly the quoted `integratorFee`.
  - Transaction [`4m1LJnsL…FL4gVvEaL`](https://explorer.solana.com/tx/4m1LJnsL5iZd9ggrk41sFFFc3X99pe9vHiks4UthSW2F64qHDDe7EZaDWMueyrGQGNtv5VQm6ApBKs2FL4gVvEaL?cluster=devnet); receipt in [runs/route-receipts.json](runs/route-receipts.json).
  - `pnpm --filter @predictorial/scripts route` repeats it.
- **Live list of routing apps.** `GET /integrators` shows every app that has routed bets, with its volume and earnings.

**What it doesn't prove:** that anyone wants to. The only routing app so far is our own test. The proof is another app sending bets of its own. [outreach.md](outreach.md) lists who to ask, the message and the questions; those conversations are still to happen.

## What bettors pay: Ordo against Kalshi's own combos

Kalshi already sells same-game combos, priced by market makers on request. So what would a Kalshi combo buyer have paid on Ordo? Since 6 December, less, wherever the pool has room.

**The test.**
- **Sample.** Every eighth game night from 1 October to 4 December 2026. We took every Kalshi combo whose picks are all legs of one of the back-test's games: 637 combos on 101 games, 17,566 bettor purchases, $798k staked. Most were NFL (15,036 purchases); 1,652 were NBA and 878 NHL.
- **Ordo's price, two ways.** For each purchase we priced the same picks, the same number of contracts, at the same minute, with the SDK's quote (fee, size fee, price impact, surcharge, limits).
  - **Empty pool:** fitted to Kalshi's leg prices at that moment, with no other bets.
  - **Loaded pool:** the back-test's production flow runs over the game (recreational bettors, Kalshi arbitrage, the keeper), and the purchase is quoted, not filled, on the pool as it stands at that moment. That includes what earlier bets left behind: exposure, the surcharge, pauses and the end of in-play betting. Three bettor draws per game.
- **Kalshi's price.** What the bettor paid, plus Kalshi's taker fee of 0.07 × P × (1 − P) per contract. We ignore Kalshi's rounding up, which slightly favours Kalshi.
- **Fair price.** Both prices are compared with Ordo's fair price, the jointly priced chance before any fee.

**Cost over the fair price, per contract Ordo fills** (empty pool / loaded pool, $2,000 deposit):

| Ticket | Purchases (before / in play) | Kalshi, before kickoff | Ordo, before kickoff | Kalshi, in play | Ordo, in play |
|---|---|---|---|---|---|
| under $10 | 6,717 / 1,611 | 6.3% | 2.9% / 4.0% | 5.1% | 3.1% / 5.0% |
| $10–25 | 3,313 / 916 | 6.5% | 3.3% / 4.3% | 5.5% | 3.5% / 4.7% |
| $25–50 | 1,800 / 597 | 6.0% | 4.2% / 4.9% | 6.8% | 4.3% / 5.1% |
| $50–100 | 1,035 / 376 | 6.4% | 5.8% / 6.9% | 7.0% | 6.0% / 6.6% |
| $100–250 | 514 / 223 | 5.7% | 10.5% / 10.8% | 8.6% | 9.0% / 9.4% |
| $250 and up | 297 / 167 | 6.9% | 14.9% / 12.0% | 8.3% | 13.4% / 10.1% |

On an empty pool, Ordo's price beat Kalshi's on 83–92% of purchases up to $50 before kickoff and 70–80% in play. Under the pricing before 6 December the same purchases cost 4.8–11.9% before kickoff and 6.5–12.7% in play, and Ordo was cheaper only on small pre-game tickets.

**Share of purchases a loaded $2,000 pool fills in full:**

| Ticket | under $10 | $10–25 | $25–50 | $50–100 |
|---|---|---|---|---|
| Before kickoff | 55% | 44% | 40% | 30% |
| In play | 28% | 23% | 18% | 14% |

The rest are cut down or refused, mostly by the exposure limit; in play, about 7% more hit a pause and 5–7% come after Ordo has stopped in-play betting (a leg all but decided) while Kalshi still trades.

**What this shows:**
- **Where the pool has room, Ordo is cheaper than Kalshi's combos on every ticket up to $50, before kickoff and in play.** On a loaded pool the gap is 1.1–2.3 points before kickoff. In play it is 0.8–1.7 points from $10 to $50, and level under $10 (5.0% against 5.1%). That covers 85% of Kalshi's combo purchases.
- **Room is the limit, not price.** Kalshi's buyers pick the same popular combos the simulated crowd piles into, so on a $2,000 pool those outcomes often sit at the exposure limit. About half of small pre-game purchases, and about a quarter in play, would fill in full. Deeper pools fix this. That is the case for outside LPs (claim 1).
- **Big tickets are still Kalshi's.** Above $100, Ordo's size fee and price impact cost more than Kalshi's market makers charge, and a $2,000 pool can't take most of those tickets anyway. They are 7% of purchases but 57% of the money.
- **Sportsbooks charge far more.** Published estimates put same-game parlay hold at 10–20% or more, and parlays held 18.6% of what was bet on them in 2025 in the six US states that report it. Recreational bettors in the back-test pay Ordo 5.2% over fair on average, against 9.1% under the earlier pricing.
- **Kalshi's combo prices are as accurate as Ordo's.** Take the first purchase of each combo. Ordo's fair price expected 179.3 winners and 179 won. Kalshi's price without its fee expected 183.9. By Brier score, Kalshi's price without the fee scores 0.1792, Ordo's fair price 0.1808, and multiplying the leg prices 0.1857. Kalshi's market makers do price the correlation. Ordo is cheaper because its fee is lower than Kalshi's taker fee (about 5 points of Kalshi's 6.8), not because its probabilities are better.

**What it doesn't show:**
- **Only purchases that happened.** We see the combos where a Kalshi market maker quoted and the bettor accepted. Requests that got no quote, or a quote the bettor refused, aren't in the data. Ordo quotes every combo, so this favours Kalshi.
- **Ordo's side is modelled.** The loaded pool carries simulated flow, and Ordo's cost over fair is its fees and price impact by construction, because the fair price is Ordo's own model. Kalshi's market makers could cut their prices in response.
- **One sample.** It covers 101 games, mostly NFL, and the ten busiest combos hold 39% of the money.

### How the pricing was chosen

The `sweep` script scores a pool setting two ways at once: Kalshi's real purchases priced on loaded pools, and LP return in the back-test with production flow, news traders and every informed trader at once. Seven rounds narrowed about 500 settings of depth, liquidity decay toward kickoff, base fee, size fee, surcharge level and start, per-bet cap, live fee and the LPs' share of fees, each round around the best of the last.

- **There is a frontier, not a free lunch.** Every point of cost taken off recreational bettors took about 0.3% per pool off LPs, whichever lever did it. LP income is what bettors pay over fair, minus what informed traders take.
- **One lever charges informed flow more than ordinary bettors:** the surcharge near the exposure limit, because flow that piles onto one outcome is where informed traders show up. A 15% surcharge starting at a quarter of the limit raised LP returns past +3%, but charged recreational bettors 12–18% on 2-pick combos, so the chosen one starts at 98% of the limit.
- **In play was the binding constraint.** Kalshi's small in-play combos cost only 5.1–5.5%. The extra 1% live fee had to go, and depth had to stop shrinking toward kickoff.

The chosen setting is the one that beats Kalshi on every ticket up to $50, before kickoff and in play, on loaded pools, with the smallest LP losses to informed traders among those that do:

| | Before 6 December | Since 6 December |
|---|---|---|
| Depth `b0` | 5 × deposit / ln(1/p_min) | 20 × deposit / ln(1/p_min) |
| Depth near kickoff | shrinks to 35% | stays at 100% |
| Base fee | 2.5% | 2.5% |
| Size fee | 5% × shares / b, total capped at 10% | 25% × shares / b (at most 6.25%), total capped at 20% |
| Surcharge | up to 2.5%, from half the exposure limit | up to 5%, from 98% of the limit |
| Extra in-play fee | 1% | none |
| Per-bet cap, exposure limit | 25% of depth, 35% of cash | unchanged |

**One more lever, not taken.** LPs keep 80% of every fee; the protocol keeps 20%, half of which goes to a routing app. Giving LPs 90% (routing apps keep their 10%, the protocol keeps 10% on direct bets and nothing on routed ones) adds about 0.16% per pool, to +0.96%. That is a business choice, not a pricing one, so the split is unchanged.

## Reproduce it

```bash
pnpm --filter @predictorial/backtest fetch -- --from 2026-10-01 --to 2026-12-04   # Kalshi data, cached on disk
pnpm --filter @predictorial/backtest exec tsx src/run.ts --seeds 3 --out ../../docs/backtest.md --json ../../app/public/backtest.json
pnpm --filter @predictorial/backtest test
pnpm --filter @predictorial/backtest combos -- --deposit 2000 --loaded   # Kalshi combo purchases against Ordo, empty and loaded pools
pnpm --filter @predictorial/backtest sweep -- --cands cands.json --out out.jsonl --stride 2   # score pool settings; see src/sweep.ts
```

```bash
curl "https://indexer-production-f71773af.up.railway.app/quote?pool=<pool>&picks=0y,2y&stake=5&integrator=1"
curl https://indexer-production-f71773af.up.railway.app/integrators
curl https://indexer-production-f71773af.up.railway.app/vaults
```
