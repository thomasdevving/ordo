# Ordo

**Same-game combos on Solana, priced as one bet and open during the game.**

[![CI](https://github.com/thomasdevving/ordo/actions/workflows/ci.yml/badge.svg)](https://github.com/thomasdevving/ordo/actions/workflows/ci.yml)

| | |
| --- | --- |
| Try it (devnet, free test USDC) | https://ordo-bet.vercel.app |
| Program (devnet) | [`3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD`](https://explorer.solana.com/address/3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD?cluster=devnet) |
| Every instruction on devnet | [docs/devnet-receipts.md](docs/devnet-receipts.md) |
| Beta stats, live | https://indexer-production-f71773af.up.railway.app/stats |
| Pitch | [docs/pitch.md](docs/pitch.md) |
| Scope and status | [docs/status.md](docs/status.md) |
| Security review and trust model | [docs/security.md](docs/security.md) |
| Proof: LP back-test, same limits for everyone, routed bets | [docs/proof.md](docs/proof.md) |
| Route bets to Ordo from your app | [docs/integrate.md](docs/integrate.md) |

## The problem

Fans love combos: "Celtics win and the game goes over 220". Sportsbooks love
them more. In the six US states that report it, parlays held 18.6% of what was
bet on them in 2025, against about 10% for sports betting overall
([InGame](https://www.ingame.com/?p=40653),
[Legal Sports Report](https://www.legalsportsreport.com/263300/)). The book
prices how the picks depend on each other behind closed doors and keeps the
difference.

Prediction markets have noticed. Kalshi's Combos did over $100 million in
their first week of full launch in December 2025
([Covers](https://www.covers.com/industry/kalshi-combo-event-contracts-raises-prediction-market-stakes-december-16-2025)),
and Polymarket (and Jupiter, through Polymarket) offer combos too. All three
price each combo by asking market makers for a quote, which thins out on long
combos, props and in play. Onchain, Overtime offers same-game parlays from a
pool, priced from oracle odds and funded only by its own treasury since
OIP-265. What doesn't exist yet is a pool that prices every combination of a
game from one published table, checks on-chain that it can pay every outcome,
and lets anyone be the house.

## What Ordo does

Pick any mix of outcomes in one game. Ordo prices that exact combination from
one probability table for the whole game, anchored to Kalshi's own lines, so
related picks cost what they are worth instead of the two prices multiplied.
One USDC vault backs every combo in the game and only has to hold enough for
the worst single outcome. Bets stay open after kickoff: a keeper re-fits the
table to Kalshi's live prices every few seconds and pauses betting while a
price jumps. Pools open themselves from Kalshi's schedule and settle from
Kalshi results, read onchain.

Since the first release it also lists star-player props (points, touchdowns,
goals) priced together with the game, lets you edit a bet's picks or roll a
win into the next game in one transaction, and hedges a vault on one-pick
markets when bets pile onto one outcome. Bettors get public profiles, a
leaderboard, groups, and copy bets that pay the original bettor a referral
share.

Numbers from the reference model and tests (the back-test and pricing
comparisons use synthetic matches, see [Results](#results)):

- Joint pricing beats multiplying leg prices: Brier 0.1353 vs 0.1402, calibration error 0.004 vs 0.027.
- One vault needs 4.8x less capital than backing every bet on its own.
- 0 solvency breaks in 25,000 onchain fuzz steps and 360,000 model actions.
- Cheaper than Kalshi's own combos: priced against 17,566 real Kalshi combo purchases, Ordo charges less on every 2-pick ticket up to $50, before kickoff and in play, wherever the pool has room (in play under $10 it's level). Sportsbooks hold 10–20%+ on parlays; Ordo's bettors pay about 5% over fair ([docs/proof.md](docs/proof.md)).
- LPs made +0.80% of their deposit per pool in a back-test on 974 real NBA, NHL and NFL games from Kalshi (simulated bettors, Kalshi arbitrage on); half of pools lose, and traders who know where Kalshi's price is going still beat the pool ([docs/proof.md](docs/proof.md)). There is no live LP track record yet.

## How it gets used

1. **Bettors find it through shared slips.** Every combo can be shared as a
   Solana Blink: anyone who sees it on X or in a group chat can place the same
   bet from the post. A widget (`app/widget.html`) puts a game's combos on any
   sports site, and the indexer counts each integrator's volume.
2. **No market making needed.** The lister opens a pool for every upcoming NBA,
   NFL, NHL, Premier League and Champions League game on Kalshi, and the keeper
   keeps it priced. Nobody has to create markets or quote combos by hand.
3. **LPs earn the fees with a bounded risk.** The vault's worst case is
   capped on every trade and prices follow Kalshi. In the back-test on real
   games LPs made +0.80% per pool against Kalshi arbitrage and correlation
   sharps, at prices below Kalshi's combos, and lost about 3% against traders
   who know Kalshi's next move
   ([docs/proof.md](docs/proof.md)). Today the operator is the only LP.
4. **Apps route bets and get paid.** Any wallet, bot or site can quote a
   combo through the indexer's `/quote` and send it with its own token
   account; the program pays it 10% of the fee in the same transaction
   ([docs/integrate.md](docs/integrate.md)).
5. **To mainnet:** settle game pools straight from DFlow's mainnet ledgers (the
   NFL title race already does), an audit, real USDC, and launch where
   event-contract combos are allowed.

## Beta and feedback

The devnet beta is open to anyone with a Solana wallet: claim 1,000 test USDC
a day in the app and bet on real games. Feedback goes through the link in the
app's footer, which opens a [short form](https://github.com/thomasdevving/ordo/issues/new?template=beta-feedback.yml)
on this repo.

## How it works

- A **cluster** groups k ≤ 8 legs (Kalshi markets on the same match or event).
  The 2^k joint outcomes are the cluster's **states**; outcomes that cannot
  happen (home win and away win) are marked invalid and priced at zero.
- Prices come from an anchored LMSR: `p_w ∝ base_w · e^(lean_w)`. The **base**
  is a prior built from Kalshi's own leg prices (Poisson goal model for
  football, Gaussian copula otherwise). The **lean** is what trading has added
  to each state.
- A bet is any set of states. Buying `x` shares of a set with price `P` costs
  `b · ln(1 − P + P·e^(x/b))` and pays $1 a share if the realized state is in
  the set.
- Depth is `b0 = 20 · deposit / ln(1/p_min)`. The program can shrink it with
  `√(time to kickoff)` toward a floor; new pools set the floor at 100%, so
  depth holds until trading ends (see the pricing sweep in
  [docs/proof.md](docs/proof.md)).
- Fees: 2.5% of the stake, plus a size fee of 25% × shares / b (at most 6.25%
  on the largest bet), plus up to 5% on a bet that adds to an outcome the vault
  owes more than 98% of its limit on.
- Guards on every trade: slippage limit, size ≤ 0.25 b, exposure ≤ 35% of
  vault cash on any state, $1 minimum, and the vault must always cover the
  worst valid state.
- In play: when the keeper turns a cluster live (`set_live`), trading runs
  past kickoff until the live window ends. Every in-play trade needs a price
  the keeper stamped in the last 20 seconds and betting not paused. The
  program supports an extra live fee; the keeper sets it to zero.
- Hedging: when the largest payout reaches 60% of vault cash, the keeper buys
  one-pick YES/NO tokens for the exposed outcome (`hedge`). The tokens lower
  the liability on the outcomes they cover and cash by their cost, so every
  existing check sees the hedged book; the program refuses a hedge that
  doesn't lower the vault's worst case. Anyone can `redeem_hedge` once the
  pick settles. On devnet the tokens come from a stand-in exchange in the
  ledger-mirror program, quoted at Kalshi's price plus 1.5¢.
- At kickoff, or at the end of the live window, the cluster closes. Anyone can then call `resolve_cluster`,
  which reads each leg's DFlow ledger (result byte `Y`/`N` at offset 561,
  settled flag at 563) and settles on the realized state, or voids and refunds
  if a ledger is scalar, unreadable, impossible, or still open 14 days later.

See [docs/architecture.md](docs/architecture.md) for accounts and instruction
flow and [docs/design-notes.md](docs/design-notes.md) for the choices that go
beyond the spec.

## Built on Solana

Money and results live on-chain. Pricing inputs, listing, keeping, mirroring
and indexing are operator services that talk to Solana through its own
libraries; see [docs/security.md](docs/security.md) for what each one is
trusted with.

| Layer | Solana libraries | What they do here |
| --- | --- | --- |
| Program (`programs/combo-amm`) | `anchor-lang` 1.2, `anchor-spl` (Token and Token-2022 via `token_interface`), `solana-sha256-hasher` | Accounts, PDAs, zero-copy cluster state, `transfer_checked` CPIs, events |
| Ledger mirror (`programs/ledger-mirror`) | `anchor-lang`, `anchor-spl` | Byte-for-byte copies of DFlow ledgers for the devnet beta, result proposals, optional Pyth settlement, and the devnet stand-in outcome exchange used for hedging |
| Settlement | DFlow ledger accounts (`pReDicTmksnPfkfiz33ndSdbe2dY43KYPg4U2dbvHvb`) | Reads Kalshi results onchain: owner, size and tag checks, then the result byte |
| Program tests | `litesvm`, `solana-message`, `solana-transaction`, `solana-keypair`, `spl-token-interface`, `proptest` | In-process lifecycle, guard, compute-unit and solvency-fuzz tests |
| SDK (`sdk`) | `@solana/kit` 5.5 | Addresses, codecs, PDAs, RPC reads and `getProgramAccounts` filters, instruction builders from the Anchor IDL |
| Services (`services/*`) | `@solana/kit` 5.5 | Keeper, relayer and prior-builder build, sign and confirm v0 transactions over RPC subscriptions; the Blinks server returns unsigned transactions under the Solana Actions spec |
| App (`app`) | `@solana/kit` 5.5, `@solana/react` 5.5, `@wallet-standard/react`, `@solana/wallet-standard-features` | Wallet Standard connect; buy, cash-out, LP deposit, claim and withdraw are built with kit, simulated, shown for review, then signed and sent by the wallet's `TransactionSendingSigner` |
| Scripts (`scripts`) | `@solana/kit`, Surfpool | Settlement replay on a mainnet fork; devnet beta setup |

## Layout

| Path | What |
|---|---|
| `crates/amm-math` | Fixed-point (Q62) exp/ln, outcome sets, LMSR quotes, fee schedule. No Solana deps. |
| `programs/combo-amm` | The Anchor program: 16 instructions (including `set_live`, `hedge`, `redeem_hedge`), LiteSVM tests, compute benchmark, solvency fuzz. |
| `programs/ledger-mirror` | Devnet program: mirrored DFlow ledgers, result proposals and challenges, optional Pyth settlement, and the stand-in outcome exchange (16 instructions). |
| `sdk` | TypeScript client: account decoding, exact quote mirror, instruction builders, prior builder, Blink links. |
| `services/prior-builder` | Kalshi prices → joint prior → `create_cluster`. |
| `services/lister` | Lists Kalshi games, props and DFlow futures as pools, proposes game results, and runs the test-USDC faucet. |
| `services/keeper` | Closes at kickoff, resolves or voids, walks the base toward fresh prices, runs in-play pricing, and places and redeems hedges. |
| `services/indexer` | Follows program transactions; HTTP API for markets, combo quotes for routing apps, integrator earnings, LP results of settled pools, trades, positions, LP P&L, hedges, beta stats, signed profiles, usernames and groups, price history, settlement proof per pool, and live scores and stats (ESPN) matched to each pool. |
| `services/backtest` | LP back-test on real Kalshi games: fetches settled NBA, NHL and NFL games with their price history, replays each as a pool with the lister's, SDK's and keeper's own code, and writes [docs/backtest.md](docs/backtest.md). |
| `services/relayer` | Copies mainnet DFlow ledgers onto the devnet mirror. |
| `services/blinks` | Solana Actions server: every shared combo is a Blink that buys it, with a share page and a PNG preview card for X and chat apps. |
| `app` | Sportsbook: market board, game pages with props, combo bet slip, one-step start (connect, get test USDC, starter combo), share a slip as a Blink, my bets with cash-out, edit, roll and claims, profiles, leaderboard, groups, practice mode, and a Proof page with the back-test, devnet LP results and routing apps. |
| `scripts` | Surfpool settlement replay (Wolves 2–2 Arsenal), devnet beta setup, and devnet end-to-end checks (lifecycle, edit and roll, hedging, a bet routed by another app). |
| `reference` | Python reference model, back-tests and benchmarks; bit-exact mirror of the onchain math. |

## Running it

Prerequisites: Rust (stable), Solana CLI 4.4, Anchor 1.2.2, Node 22 with pnpm,
Python 3.11+ with numpy, and Surfpool for the replay.

```bash
anchor build
cargo test --workspace
pnpm install
pnpm test
```

Demo app (works offline in simulation mode):

```bash
pnpm --filter @predictorial/app dev
```

Settlement replay on a mainnet fork:

```bash
surfpool start --no-tui --no-deploy --network mainnet
```

```bash
pnpm --filter @predictorial/scripts replay
```

Pass `--ledgers WOL=<addr>,TIE=<addr>,ARS=<addr>` to replay the real DFlow
ledgers for that match; without it the script builds ledgers with the same
layout and result. Output of a run is in
[docs/runs/settlement-replay.md](docs/runs/settlement-replay.md).

Reference model:

```bash
cd reference && python3 -m unittest discover -s tests -t .
```

## Devnet beta

```bash
anchor deploy --provider.cluster devnet
```

```bash
RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts beta --keypair deployer.json --relayer <relayer pubkey>
```

Then run the relayer with the mainnet ledgers to mirror, create clusters with
`pnpm --filter @predictorial/prior-builder start create --spec spec.json`,
and start the keeper, indexer and Blinks server with `RPC_URL` pointed at
devnet. Each service's flags are documented at the top of its `src/main.ts`.

### Live deployment (devnet)

| What | Where |
| --- | --- |
| Web app (Vercel) | https://ordo-bet.vercel.app |
| combo-amm program | `3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD` |
| ledger-mirror program | `6wGrPDQSWTPToFXg4fTUTqbbyoQM7J8cojmroqMFoZYk` |
| Beta USDC mint | `6w9qAX6stRSris9znvsyfSsCxM6iWvtzcCyZqgiiyckU` |
| Cluster: SOL and BTC at the end of 2026 | `EHAoVJYdBHSYyXfXLNtyFcWbwh2M8dUQnBUV37duCUKq` |
| Indexer (Railway) | https://indexer-production-f71773af.up.railway.app/clusters |
| Blinks (Railway) | https://blinks-production-1a751929.up.railway.app/actions.json |
| Market list with names (Railway) | https://indexer-production-f71773af.up.railway.app/markets |
| NFL title race (DFlow-settled) | `AL4eigJX9DUzFfNbzG5XXbYceaL47Sf4revsGQ3Ede8q` |

### Where the markets come from

`services/lister` keeps the devnet beta stocked without anyone writing spec files:

- **Live games.** Every 15 minutes it lists the next games on Kalshi (NBA, NFL,
  NHL, Premier League, Champions League; 3 per league within 72 hours) and opens
  a pool per game: the favourite wins, covers a line near 50%, and two total
  lines for points games; home, away, over 2.5 and both-teams-score for soccer.
  Prices are fitted to Kalshi's own winner, spread and total ladders
  (`pointsJoint` / `footballJoint` in the SDK), the pool closes at Kalshi's
  official start time, and the id comes from the event ticker, so a rerun never
  opens a second pool for the same game.
- **Game results.** DFlow has no open single-game ledgers on mainnet right now,
  so each game leg gets a DFlow-shaped ledger on the devnet mirror, written by
  the relayer key; the lister proposes Kalshi's result when the game is decided,
  finalizes it after the challenge window, and the keeper settles the pool from
  it. The site labels these as settled from
  Kalshi results. On mainnet, game pools need DFlow game ledgers again.
- **Futures.** `lister futures` finds open DFlow ledgers on mainnet (straight
  from the chain plus each YES mint's metadata) and builds the NFL title race:
  the top two AFC and NFC teams, conference and Super Bowl legs, priced by
  maximum entropy under "one winner per conference, a champion won its
  conference" (`constrainedJoint`). These settle from the real DFlow ledgers via
  the relayer.
- **Liquidity.** Pools are funded from the services key's beta USDC and the
  lister withdraws it again once a pool settles or voids.

### Who can settle a market

The relayer copies ledger bytes, but `write_mirror` refuses to touch the result
or the settled flag, never changes the layout fields once written, and refuses
any write once a mirror has settled. Only the upgrade authority can replace the
relayer.

| Leg | How the result lands | Who can stop a wrong one |
|---|---|---|
| Games, futures and crypto | `propose_result` (relayer) opens a 30-minute window; `finalize_result` (anyone) writes it afterwards | The program's upgrade authority, with `challenge_result` inside the window |

All legs, including the SOL and BTC year-end prices, settle from the DFlow ledger of their Kalshi market. The program can also settle a leg from a verified Pyth price (`register_oracle`, `settle_from_pyth`, first update after settle time only), but Pyth's price service now needs a paid key, so Ordo doesn't use it; `remove_oracle` (upgrade authority) handed the two crypto legs back to proposals. Combo-amm events
go out through `emit_cpi`, so a long log can't truncate them; the indexer reads
them from the inner instructions.

The services key holds the admin role (`set_admin`, so leg registration runs
on Railway) and is the relayer and keeper; the deployer keeps the upgrade and
mint authority.

`pnpm --filter @predictorial/scripts e2e trade ...` buys a combo, reads the
position back and cashes it out through the app's own transaction code
(`app/src/chain/onchain.ts`); see the header of `scripts/src/devnet-e2e.ts`.

Railway runs every service from one image: `deploy/railway/start.sh` picks the
service from `SERVICE` and reads `RPC_URL`/`WS_URL`. The relayer, keeper and
lister also need `KEYPAIR_JSON` (their signing key as a JSON byte array), set in
the Railway dashboard and never committed. The indexer keeps its snapshot in
`DATA_DIR` when a volume is mounted there.

CI (`.github/workflows/ci.yml`) builds both programs with `cargo build-sbf`,
runs the Rust and LiteSVM tests, typechecks and tests every TypeScript package,
builds the app and runs the Python reference tests. Vercel builds only the app
(`vercel.json`); `.vercelignore` and `.railwayignore` keep the Rust build out
of the uploads.

## Results

Full tables in [docs/benchmarks.md](docs/benchmarks.md).

- Compute: worst trade at 256 states uses 162k CU (gate: 200k).
- Solvency: 0 invariant breaks in 25,000 onchain fuzz steps and 360,000 model actions.
- Capital efficiency: one vault needs 4.8× less than backing each position on its own.
- Joint vs independent pricing: Brier 0.1353 vs 0.1402, calibration error 0.004 vs 0.027.
- LP back-test: +1.0% of the deposit per match on a realistic trader mix.
- Settlement replay: the program reads the draw from the ledgers, pays every winner and empties the vault.

The back-test and pricing comparisons run on synthetic matches generated from a
fitted Poisson model. `reference/scripts/fetch_football_data.py` downloads real
odds and results to rerun them on historical seasons.
