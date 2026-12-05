# Partner conversations

The claim "apps will route bets to Ordo" is only proven when apps say so. The goal is three to five conversations with people who run something bettors already use, and one of them agreeing to try a routed bet on devnet.

## Who to talk to

Pick people who already have bettors or prediction-market users and no combo product of their own.

| Kind | Why they'd care | What to ask for |
|---|---|---|
| Prediction-market front ends and aggregators on Solana | Their users already hold Kalshi or Polymarket positions; combos are the most asked-for feature they can't price. | Would they list Ordo combos next to single markets, for the fee share? |
| DFlow (tokenized Kalshi markets) | Ordo's vault hedges with DFlow's tokens of the same Kalshi markets, so every Ordo combo creates single-leg flow for them. | Interest in Ordo as the combo layer on top of their markets. |
| Telegram and Discord betting or trading bots | They have users in chat and need things to sell; a Blink or one API call is all it takes. | Would they add "build a combo" with their `ref`? |
| Sports content: tipsters, newsletters, fan sites | They already tell people what to bet; today they earn nothing when someone does. | Would they post Ordo share links with their `ref` on picks they publish? |
| Wallets with a discover or explore tab | Users want things to do with their balance. | Would they feature a widget or Blink? |

## The message

Short, specific, and it asks for one thing:

> Hi {name}, I'm building Ordo: one on-chain pool per game that prices every same-game combo instantly, no market maker in the loop. Any app can route bets to it and the program pays the app 10% of the fee in the same transaction, no sign-up.
>
> It's live on devnet with real NBA, NFL and NHL games priced from Kalshi: {link to a game}. A partner bet took one API call and one instruction: {link to docs/integrate.md}.
>
> Would {their product} want to offer combos this way? I'd love 15 minutes to hear what would make it worth it for you, or what would stop you.

## What to find out

Write the answers down; they matter more than the yes or no.

1. Do their users ask for combos or parlays today? How often?
2. What would they need to list it: mainnet, a minimum volume, a bigger fee share, their own branding, a legal opinion?
3. What size bets do their users make? (Ordo's per-combo limit is shown in `/quote` as `maxStake`; on a $2,000 pool it is tens of dollars.)
4. Who else has offered them something like this?
5. Would they try one routed bet on devnet this week?

## What counts as proof

- A partner wallet showing up in `GET /integrators` with bets that weren't ours.
- A written "yes, when it's on mainnet" with their conditions.
- The objections, if the answer is no. Those decide what to build next.
