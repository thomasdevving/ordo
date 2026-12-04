# Predictorial

[![CI](https://github.com/thomasdevving/predictorial-amm/actions/workflows/ci.yml/badge.svg)](https://github.com/thomasdevving/predictorial-amm/actions/workflows/ci.yml)
· [Devnet receipts](docs/devnet-receipts.md): one explorer link per instruction

An onchain AMM on Solana that prices every combination of up to eight related
Kalshi yes/no markets from one probability table, backed by one USDC vault per
cluster and settled straight from DFlow's market ledgers.

A parlay on "Arsenal win and over 2.5 goals" is priced as the joint
probability of that outcome, not as the product of two prices, and the vault
only has to hold enough to pay the worst single outcome instead of backing
every bet on its own.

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
- Depth starts at `b0 = 5 · deposit / ln(1/p_min)` and shrinks with
  `√(time to kickoff)` toward 35% of `b0`, so late flow moves prices more.
- Guards on every trade: slippage limit, size ≤ 0.25 b, exposure ≤ 35% of
  vault cash on any state, $1 minimum, and the vault must always cover the
  worst valid state.
- At kickoff the cluster closes. Anyone can then call `resolve_cluster`,
  which reads each leg's DFlow ledger (result byte `Y`/`N` at offset 561,
  settled flag at 563) and settles on the realized state, or voids and refunds
  if a ledger is scalar, unreadable, impossible, or still open 14 days later.

See [docs/architecture.md](docs/architecture.md) for accounts and instruction
flow and [docs/design-notes.md](docs/design-notes.md) for the choices that go
beyond the spec.

## Built on Solana

Every layer talks to Solana through its own libraries; nothing goes through a centralized backend.

| Layer | Solana libraries | What they do here |
| --- | --- | --- |
| Program (`programs/combo-amm`) | `anchor-lang` 1.2, `anchor-spl` (Token and Token-2022 via `token_interface`), `solana-sha256-hasher` | Accounts, PDAs, zero-copy cluster state, `transfer_checked` CPIs, events |
| Ledger mirror (`programs/ledger-mirror`) | `anchor-lang` | Byte-for-byte copies of DFlow ledgers for the devnet beta |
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
| `programs/combo-amm` | The Anchor program: 12 instructions, LiteSVM tests, compute benchmark, solvency fuzz. |
| `programs/ledger-mirror` | Devnet program the relayer writes mirrored DFlow ledgers into, for the beta. |
| `sdk` | TypeScript client: account decoding, exact quote mirror, instruction builders, prior builder, Blink links. |
| `services/prior-builder` | Kalshi prices → joint prior → `create_cluster`. |
| `services/keeper` | Closes at kickoff, resolves or voids, walks the base toward fresh prices within the update bound. |
| `services/indexer` | Follows program transactions; HTTP API for clusters, trades, positions, LP P&L and beta stats. |
| `services/relayer` | Copies mainnet DFlow ledgers onto the devnet mirror. |
| `services/blinks` | Solana Actions server: every shared combo is a Blink that buys it, with a share page and a PNG preview card for X and chat apps. |
| `app` | Sportsbook: market board, combo bet slip, one-step start (connect, get test USDC, starter combo), share a slip as a Blink, my bets with cash-out and claims, practice mode. |
| `scripts` | Surfpool settlement replay (Wolves 2–2 Arsenal) and devnet beta setup. |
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
| Web app (Vercel) | https://predictorial-amm.vercel.app (Live tab → Load clusters) |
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
or the settled flag, and refuses any write once a mirror has settled.

| Leg | How the result lands | Who can stop a wrong one |
|---|---|---|
| Games and futures | `propose_result` (relayer) opens a 30-minute window; `finalize_result` (anyone) writes it afterwards | The program's upgrade authority, with `challenge_result` inside the window |
| Crypto (SOL, BTC) | `settle_from_pyth` (anyone) with a Pyth `PriceUpdateV2` account | Nobody needs to: the program checks the receiver owner, full Wormhole verification, the feed id, a publish time within 15 minutes after settle time and a confidence under 1%, then compares against the strike read from Kalshi (`scripts/src/register-oracles.ts`) |

A crypto leg with an oracle spec can't take a proposal at all. Combo-amm events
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
