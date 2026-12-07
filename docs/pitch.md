# Ordo pitch

**One line.** Same-game combos on Solana, priced as one bet from one pool, open
during the game.

**Who.** Sports fans who build parlays, the most popular bet type on US
sportsbooks, and the LPs who want to be the house.

**Problem.** Combo prices are a black box. In the six US states that report
it, parlays held 18.6% of what was bet on them in 2025, against about 10% for
sports betting overall. Prediction markets have started offering combos
(Kalshi's did $100M+ in its first full week), but Kalshi, Polymarket and
Jupiter all price each combo by asking market makers, which thins out on long
combos, props and in play. Onchain, Overtime has same-game parlays, but only
its own treasury can back them, and no pool publishes the joint price of every
outcome.

**Solution.** One pool per game prices every combination of its outcomes from
one probability table anchored to Kalshi. Related picks cost what they are
worth, one vault backs every combo, and the keeper keeps the price live after
kickoff and hedges an outcome when bets pile onto it. Pools open from Kalshi's
schedule and settle from Kalshi results.

**Proof it works.**
- Live on devnet with real games and test USDC; every instruction that can run today has a devnet receipt ([devnet-receipts.md](devnet-receipts.md)).
- In-play cycle tested end to end on devnet: reprice, pause, stale price, cash-out, settlement, payout.
- Joint pricing is better calibrated than multiplying legs (0.004 vs 0.027 calibration error).
- One vault needs 4.8x less capital than backing every bet separately; 0 solvency breaks in 25,000 onchain fuzz steps.
- Cheaper than Kalshi's combos: priced against 17,566 real Kalshi combo purchases, Ordo costs less on every 2-pick ticket up to $50, before kickoff and in play, wherever the pool has room. Sportsbooks hold 10–20%+ on parlays ([proof.md](proof.md)).
- The limit is room, not price. A $2,000 pool carrying normal betting fills in full only 55% of pre-game purchases under $10 and 30% of those at $50–100; in play it is 28% and 14%. The rest is cut down, mostly by the pool's exposure limit. Bigger pools fix it, which is why outside LPs come next ([proof.md](proof.md)).
- Back-test on 974 real Kalshi games at those prices: LPs +0.80% per pool with Kalshi arbitrage on, joint combo prices better calibrated than multiplied singles over 20,544 combos, and traders who know the real correlations break even; traders who know Kalshi's next move still win ([proof.md](proof.md)).
- A partner app routed a bet on devnet and was paid its fee share in the same transaction ([integrate.md](integrate.md)).
- Bettors are simulated, not live. The operator is the only LP so far, game results are proposed by the operator's key, and there is no external audit ([status.md](status.md), [security.md](security.md)).

**Distribution.** Every slip shares as a Solana Blink, so the bet travels with
the post. A widget puts a game's combos on any sports site.

**Next.** Testers on the devnet beta now; then DFlow mainnet ledgers for game
settlement and hedging, outside LPs, an audit, and a licensed partner for a
real-money launch where event-contract combos are allowed.

**Demo, 3 minutes.**
1. A fan's combo: open tonight's game, pick "favourite wins" and "over", and
   show the price next to the two prices multiplied.
2. Place it with a wallet on devnet; it shows up in My bets.
3. The game kicks off: the pool stays open, the price moves with the score,
   betting pauses on a big swing and resumes.
4. Share the slip as a Blink and bet it from the post.
5. The game ends: the pool settles from the result and the winning bet pays out.
6. Close on the numbers above and the vault: one pool, worst case capped.
