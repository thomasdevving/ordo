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

**Result, production settings: +1.78% of the deposit per pool (± 0.17), median +1.57%.** On a $2,000 pool that is about $36 per game, before any cost of capital. 45% of pools lose money, the worst lost 25.4% and the 5th percentile lost 12.3%. The vault owes at most 35% of its cash on any outcome, so no pool can lose more than that.

| | LP return per pool | Pools losing |
|---|---|---|
| Production settings | +1.78% ± 0.17 | 45% |
| Recreational bettors only (no informed traders) | +2.37% ± 0.19 | 44% |
| Correlation sharps (learned the real correlations from half the season) | +1.96% ± 0.17 | 48% |
| Insiders who know the result on 3% of games | +1.59% ± 0.17 | 46% |
| News traders (know Kalshi's price three hours ahead) | −2.19% ± 0.16 | 67% |
| Keeper 60 s behind Kalshi (stress test) | −2.19% ± 0.13 | 66% |
| All informed traders at once | −2.06% ± 0.11 | 66% |
| Recreational volume $500 per pool | +0.28% ± 0.16 | 39% |
| Recreational volume $5,000 per pool | +2.53% ± 0.09 | 22% |

**What this proves:**
- **The joint pricing holds.** Traders who know the real correlations between legs *lost* money ($3.56 per pool). Across 20,544 two-pick combos, Ordo's joint price scores better than multiplying single-leg prices: Brier 0.1689 vs 0.1742, log loss 0.5049 vs 0.5259. Its calibration lands within about a point in every bucket with real data. This is the part of the design that competitors can't easily copy.
- **Arbitrage against Kalshi no longer drains the pool.** That's after the fix below.
- **LPs earn the fees on recreational flow,** and more flow is better. The result depends on volume: at $500 of recreational betting per pool it is barely positive.

**What it doesn't prove:**
- **Traders who know where Kalshi is going beat the pool.** A pool that tracks Kalshi gives Kalshi's price to anyone, including someone who knows the next move. With news traders active, LPs lose about 2% per pool. The defences are the fee (2.5% plus size), the per-bet size cap and the exposure cap, and they are not enough against a trader who is right every time. Whether such traders exist at scale is a question about real flow, which the back-test can't answer.

  **Pre-kickoff fees don't fix it (tested 5 December, on every other game, one seed):**
  - A flat fee of up to +3% before kickoff cut news traders' profit only from $64 to $55 per pool. Their edge, often 10–20%, is far bigger than any fee.
  - A bigger size fee and fee cap before kickoff did a little better: $49.
  - A steeper exposure surcharge got it down to $44.
  - A smaller maximum bet got it to $39, but it also cut a fifth of recreational volume.

  Every version cost recreational bettors more than it took from news traders. For example, the size fee raised their cost from 7.5% to 10% of stake. The higher LP return those variants show comes almost entirely from recreational bettors paying more, and the back-test assumes they keep betting at the higher price. So fees stay as they are. What's left to try is a lever that doesn't price ordinary bettors, such as how fast the keeper re-centres the price after a run of one-sided bets.
- **Real bettors.** The flow is a model. Devnet's settled pools show the accounting works, not the business. The LPs of 10 settled pools got back exactly deposit plus the computed result, to the unit. But the bets on them are mostly our own tests.
- **Hedging doesn't help yet.** At the production trigger (60% of cash) the keeper never hedges, because the exposure cap stops bets at 35%. Hedging from 25% cost LPs money (+1.12% instead of +1.78%), because hedges pay Kalshi's price plus a spread. On mainnet they would buy DFlow's tokens of the same markets.

### What we changed because of it

The first run, with the keeper as it was, gave LPs **+0.47% per pool**, and Kalshi arbitrage took $61 of every pool. Two things caused it:

1. **No repricing before the game.** A pool kept its listing price for up to a day while Kalshi moved, until 15 minutes before kickoff. Anyone watching Kalshi took the difference.
2. **Fitting the base, not the price.** The keeper fitted the pool's base table to Kalshi and left the lean that trading adds on top. Once the base caught up with Kalshi, the lean from the trades that had moved it pushed the price past Kalshi, so the next trader got the other side cheap.

Since 5 December the keeper fixes both:
- it keeps every pool on Kalshi's current price before the game, one bounded step every 30 seconds;
- before and during the game, it fits what the pool actually quotes.

Kalshi arbitrage now takes $12 per pool, and recreational bettors pay close to Kalshi's price: they lose $54 per pool instead of $79. LPs make +1.78%. The fix is live on devnet: right after deploying, the keeper's log shows pools repriced to Kalshi, and `/quote` returns Kalshi's exact mids.

The old keeper did better in one case: with every kind of informed trader at once, +0.62% against −2.06% now. Its stale prices overcharged recreational bettors enough to cover the informed traders, and that is not a product we want to sell. Tracking Kalshi is the honest choice, and it makes the news-trader problem above the one to solve next.

## 2. Nobody is limited for winning

Sportsbooks limit or close the accounts of customers who win; that is how they stay profitable. Ordo can't. The program keeps no record of who wins and has no per-wallet state that could cap anyone. A bet is cut down or refused only by two pool rules that apply to every wallet alike:

- **Size:** one bet can move the price by at most 25% of the pool's depth.
- **Exposure:** the vault may owe at most 35% of its cash on any one outcome.

**Evidence:**
- **In the code.** The quote and the program take no trader identity. `GET /quote` returns `maxStake`, the largest bet the pool takes on that combo right now, and it is the same number for every wallet. Every bet slip in the app shows it.
- **In the back-test.** Every refusal is one of the pool's rules (size, minimum, exposure, paused or closed), checked by a unit test. The profitable traders, news traders, insiders and arbitrage, keep betting under the same rules as everyone else. With every trader type active, recreational bettors had 73% of their bets cut or refused by exposure and news traders 63%. The pool's room, not who you are, decides.

**What it doesn't prove:**
- **The limits are small.** A $2,000 pool takes tens of dollars on a long combo. In production settings, 35% of recreational bets were cut or refused by the exposure limit. "Never limited for winning" is true, but everyone is limited by the pool's size. Deeper pools take more: with a $5,000 deposit, 51% of what recreational bettors asked for filled, against 29% at $2,000. That's why outside LPs matter (claim 1).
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

Kalshi already sells same-game combos, priced by market makers on request. So what would a Kalshi combo buyer have paid on Ordo?

**The test.**
- **Sample.** Every eighth game night from 1 October to 4 December 2026. We took every Kalshi combo whose picks are all legs of one of the back-test's games: 637 combos on 101 games, 17,566 bettor purchases, $798k staked. Most were NFL (15,036 purchases); 1,652 were NBA and 878 NHL.
- **Ordo's price.** For each purchase we priced the same picks, the same number of contracts, at the same minute. The pool was fitted to Kalshi's leg prices at that moment. The quote is the SDK's, with fee, size fee, price impact and exposure cap, and the live fee in play.
- **Kalshi's price.** What the bettor paid, plus Kalshi's taker fee of 0.07 × P × (1 − P) per contract. We ignore Kalshi's rounding up, which slightly favours Kalshi.
- **Fair price.** Both prices are compared with Ordo's fair price, the jointly priced chance before any fee.

**Cost over the fair price, by ticket size** (in brackets: share of purchases where Ordo was cheaper):

| Ticket | Purchases | Kalshi | Ordo, $2,000 pool | Ordo, $5,000 pool | Ordo, $10,000 pool |
|---|---|---|---|---|---|
| under $5 | 4,871 | 6.3% | 4.2% (85%) | 3.3% (88%) | 3.0% (89%) |
| $5–10 | 3,457 | 5.9% | 5.9% (75%) | 4.1% (86%) | 3.4% (88%) |
| $10–25 | 4,229 | 6.3% | 8.5% (34%) | 5.2% (80%) | 4.0% (87%) |
| $25–50 | 2,397 | 6.2% | 12.5% (8%) | 7.6% (43%) | 5.3% (76%) |
| $50–100 | 1,411 | 6.5% | 13.4% (3%) | 11.7% (11%) | 7.7% (41%) |
| $100–250 | 737 | 6.6% | 13.4% (5%) | 13.2% (6%) | 11.5% (13%) |
| $250 and up | 464 | 7.4% | 13.2% (7%) | 13.2% (7%) | 13.2% (7%) |

**What this shows:**
- **Small combos are cheaper on Ordo.** Under $10, where 47% of Kalshi's combo purchases are, a $2,000 pool beat Kalshi's price on about 80% of purchases. Kalshi's cost is mostly its taker fee: about 5 of its 6.8 points. Its market makers' price sits only 1.9% above fair.
- **Big combos are cheaper on Kalshi.** Tickets of $25 and up are 29% of purchases but 84% of the money. On those a $2,000 pool charges twice Kalshi's cost, and it can't take them in full: it filled under half of the $25–50 tickets and almost none above $50. Depth moves the line. A $10,000 pool is cheaper than Kalshi up to about $50.
- **In play, Kalshi is cheaper at $2,000.** Kalshi's combos trade in play too. On in-play tickets under $25 Kalshi cost 5.3% and a $2,000 pool 8.9%, because Ordo's live fee is higher. Only at $10,000 does Ordo come in lower (4.9%).
- **Kalshi's combo prices are as accurate as Ordo's.** Take the first purchase of each combo. Ordo's fair price expected 179.3 winners and 179 won. Kalshi's price without its fee expected 183.9. By Brier score, Kalshi's price without the fee scores 0.1792, Ordo's fair price 0.1808, and multiplying the leg prices 0.1857. Kalshi's market makers do price the correlation. Ordo's joint pricing beats multiplying leg prices, but it is not more accurate than Kalshi's combos.

**What it doesn't show:**
- **Only purchases that happened.** We see the combos where a Kalshi market maker quoted and the bettor accepted. Requests that got no quote, or a quote the bettor refused, aren't in the data. Ordo quotes every combo, so this favours Kalshi.
- **Ordo's side is modelled.** Each purchase is priced on a fresh pool with no other bets and no pause. Ordo's cost over fair is its fees and price impact by construction, because the fair price is Ordo's own model.
- **One sample.** It covers 101 games, mostly NFL, and the ten busiest combos hold 39% of the money.

**What follows from it.** Ordo can't claim to be cheaper than Kalshi's combos. It can claim to be cheaper for small combos, with an instant price on any combo, including the ones no market maker quotes. Bigger tickets need deeper pools, which is the case for outside LPs (claim 1). In play, the live fee prices small combos above Kalshi's at today's pool size.

## Reproduce it

```bash
pnpm --filter @predictorial/backtest fetch -- --from 2026-10-01 --to 2026-12-04   # Kalshi data, cached on disk
pnpm --filter @predictorial/backtest run -- --seeds 3 --out ../../docs/backtest.md --json ../../app/public/backtest.json
pnpm --filter @predictorial/backtest test
pnpm --filter @predictorial/backtest combos -- --deposit 2000   # Kalshi combo purchases against Ordo; --deposit 5000, 10000
```

```bash
curl "https://indexer-production-f71773af.up.railway.app/quote?pool=<pool>&picks=0y,2y&stake=5&integrator=1"
curl https://indexer-production-f71773af.up.railway.app/integrators
curl https://indexer-production-f71773af.up.railway.app/vaults
```
