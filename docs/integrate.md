# Route bets to Ordo

Ordo prices every same-game combo from one on-chain pool per game. Any app (a wallet, a Telegram bot, a sports site, another betting front end) can offer those combos to its users and earn a share of the fee on every bet it sends. There is no sign-up, API key or contract: the share is paid by the program, in the same transaction as the bet, to a token account you name.

Everything here runs on Solana devnet with test USDC today.

## What you get

- **A price for any combo, always.** No market maker has to answer a request, so a 4-pick combo prices as fast as a single pick and never comes back "no quote". The price is the pool's own on-chain table, and the quote is the program's fill.
- **10% of the fee on every bet you route.** The pool charges 2.5% plus a size fee that grows with the bet. The program sends 80% of it to the pool's LPs and 20% to the protocol, and half of the protocol's share goes to you. On a $5 two-pick combo that is about 1.3¢.
- **The same limits for your users as for anyone.** The most a combo takes comes from the pool's size and what it already owes on those outcomes, never from who is betting. `/quote` returns that number, so you can show it.
- **Settlement anyone can check.** Results come from Kalshi through result ledgers on Solana; `/clusters/{pool}/settlement` lists every transaction.

## Three ways in

### 1. A link (no code)

Every combo has a share link that opens a Solana Action (Blink). Add `ref=<your wallet>`:

```
https://blinks-production-1a751929.up.railway.app/combo?cluster=<pool>&set=<outcome set hex>&amount=10&ref=<your wallet>
```

Your wallet needs a test-USDC token account for the share to be paid; if it has none, the bet still goes through, without your share.

### 2. The widget (an iframe)

```html
<iframe src="https://ordo-bet.vercel.app/widget.html?cluster=<pool>&rpc=https://api.devnet.solana.com&ref=<your wallet>" width="420" height="640"></iframe>
```

Query parameters: `cluster` (pool address), `rpc` (to read the pool live), `set` (preselected combo), `amount` (suggested stake), `ref` (your wallet).

### 3. The API and the SDK

List open games, quote a combo, then build the trade with the SDK and your token account as `integratorToken`.

```ts
import { associatedTokenAddress, fetchConfig, ix, OutcomeSet } from "@predictorial/sdk";

const API = "https://indexer-production-f71773af.up.railway.app";
const { markets } = await (await fetch(`${API}/markets`)).json();
const pool = markets.find((m) => m.status === "open");

// Leg 0 YES and leg 2 YES, $5 including fees, quoted with your share.
const q = await (await fetch(`${API}/quote?pool=${pool.address}&picks=0y,2y&stake=5&integrator=1`)).json();

const config = await fetchConfig(rpc);
const trade = await ix.trade({
  trader: userSigner,
  cluster: pool.address,
  set: OutcomeSet.fromHex(q.set),
  side: "buy",
  byAmount: false,
  quantity: BigInt(Math.floor(q.shares * 1e6)),
  limit: BigInt(Math.ceil(q.stake * 1.02 * 1e6)), // 2% slippage
  traderToken: await associatedTokenAddress(userSigner.address, config.usdcMint),
  treasury: config.treasury,
  mint: config.usdcMint,
  integratorToken: await associatedTokenAddress(YOUR_WALLET, config.usdcMint),
  live: pool.live !== null,
});
```

[`scripts/src/devnet-route.ts`](../scripts/src/devnet-route.ts) does exactly this end to end and checks what the partner account received.

## API

Base URL: `https://indexer-production-f71773af.up.railway.app`. JSON, open CORS, rate limited per IP.

| Endpoint | What it returns |
|---|---|
| `GET /markets` | Every pool on the board: address, game, status, kickoff, live state, legs with labels, tickers and current prices. |
| `GET /quote?pool=&picks=&stake=` | The price of a combo. `picks` is leg and side, e.g. `0y,2n`. `stake` is USDC including fees (or `shares=` instead). Add `integrator=1` to include your share. Returns `set` (pass it to the SDK), `price`, `fairOdds`, `stake`, `shares`, `payout`, `odds`, `fee`, `integratorFee`, `clippedBy` when a limit cut the bet, and `maxStake`, the most this combo takes right now. |
| `GET /clusters/{pool}` | The pool's state: depth, cash, what it owes on each outcome, live state. |
| `GET /clusters/{pool}/history` | The pool's price for each pick over time, next to Kalshi's. |
| `GET /clusters/{pool}/settlement` | How a finished pool settled: each result's proposal and finalization transactions and the source ledger. |
| `GET /integrators` | Every app that routed bets: its token account, bets, volume, what it earned, bettors and pools. |

Errors come back as `{ "error": "..." }` with status 400 (bad request), 404 (no such pool) or 429 (slow down).

## Proof that it works

On 5 December 2026 a fresh wallet with no SOL stood in for a partner app. A $5 bet on Chicago vs St. Louis (leg 0 and leg 2) was quoted through `/quote`, built with the SDK and sent with the partner's token account. The partner received 0.012911 USDC in the same transaction, exactly the quoted `integratorFee`: transaction [`4m1LJnsL…FL4gVvEaL`](https://explorer.solana.com/tx/4m1LJnsL5iZd9ggrk41sFFFc3X99pe9vHiks4UthSW2F64qHDDe7EZaDWMueyrGQGNtv5VQm6ApBKs2FL4gVvEaL?cluster=devnet). The full receipt is in [docs/runs/route-receipts.json](runs/route-receipts.json).
