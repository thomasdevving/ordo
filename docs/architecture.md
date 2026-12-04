# Architecture

## Accounts

| Account | Seeds | Holds |
|---|---|---|
| `Config` | `config` | Admin, treasury, USDC mint, ledger program (DFlow on mainnet, the mirror on devnet), vault fee share (80%), integrator share of the protocol fee (50%). Created by the program's upgrade authority. |
| `Leg` | `leg`, ledger | DFlow ledger, YES mint, Kalshi ticker, kickoff. Registered only while the ledger is open. |
| `Cluster` (zero-copy, 6.7 kB) | `cluster`, creator, id | Legs, valid-state mask, `base[256]` (prior, sums to 2^63), `lean[256]` (Q40), `liability[256]` (USDC owed per state), `b0`, open/close times, cash, fee totals, LP and refund pools, parameters, status. |
| Vault | `vault`, cluster | USDC token account owned by the cluster PDA. |
| `LpPosition` | `lp`, cluster, owner | LP shares and amount deposited. |
| `Position` | `pos`, cluster, owner, sha256(outcome set) | Outcome set, shares, net cost, fees paid. |
| `LiveMarket` | `live`, cluster | In-play window: trading end time, last keeper price time, staleness limit, in-play fee, suspended flag. Created by `set_live`. |
| `HedgeBook` | `hedge`, cluster | Outcome tokens the vault holds per leg and side, USDC spent on hedges and paid back. |
| Hedge token account | `hedge-tok`, cluster, outcome mint | The vault's YES or NO tokens for one leg, owned by the cluster PDA. |

The devnet ledger-mirror program adds its own accounts: `MirrorConfig`
(relayer key), mirrored ledgers (`ledger`, source), result proposals, oracle
specs for Pyth legs, and for hedging an `ExchangeMarket` (`exchange`, ledger)
with its YES and NO mints and a USDC reserve. The exchange is a stand-in for
DFlow's outcome tokens: the relayer quotes a YES price, buyers pay that price
plus a spread, and each token redeems for $1 once the ledger settles its way.

The outcome set is a 256-bit mask over states. Positions are keyed by its hash
so one wallet can hold any number of different combos in one cluster.

## Lifecycle

```
create_cluster ──► FUNDING ──deposit_liquidity──► open_cluster ──► OPEN ──trade…──► close_cluster (at kickoff) ──► CLOSED
     │                 │                                             │                                                  │
     │        update_base (creator/keeper)                 update_base (keeper, ≤ ±20%/call)                    resolve_cluster
     │                 │                                                                                                │
     │        past close, never opened ──► void_cluster ──► VOIDED ◄── ledger S/unreadable/impossible/open 14 days ◄──┤
     │                                                                                                                  ▼
     └──────────────────────────────────────────────────────────────────────────────────────────────────────────── SETTLED
                                                                                         claim (positions) · withdraw_lp (LPs)
```

- `create_cluster` takes the leg accounts in `remaining_accounts`, sets
  `close_time` to the earliest kickoff, and writes the first ≤ 64 base entries;
  `update_base` writes the rest while funding.
- `open_cluster` checks the prior (exact sum, `p_min` floor on valid states,
  zero on invalid ones) and fixes `b0` from the deposit.
- `trade` buys or sells a set by shares or by USDC amount. One pass over the
  states finds the set's price, the worst liability inside and outside the
  set and the top lean; quotes, fees, guards and the solvency check follow;
  `lean` and `liability` are updated on the set's states; tokens move last.
- `set_live` (the pool's keeper, before kickoff) keeps an open pool trading
  past kickoff until `live_until` (at most a fixed window after close). Every
  in-play trade needs a keeper price no older than `max_stale`, pays an extra
  in-play fee, and fails while the keeper has trading suspended on a jump.
- `hedge` (keeper) spends vault cash on one leg's YES or NO tokens through
  the exchange, then subtracts the tokens from `liability` on every state
  where that side wins and the cost from cash. It fails unless the worst
  case (largest liability minus cash) gets strictly better, and unless the
  tokens cost at most the pool's own price for that side plus 5¢ (measured
  from the vault's balance change). `redeem_hedge` (anyone) cashes settled
  tokens back into the vault once the pool has stopped trading.
- `resolve_cluster` takes `[leg, ledger]` pairs. A wrong account is an error;
  a ledger that fails the layout check, reads `S` or anything other than a
  clean `Y`/`N`, or settles on an invalid state voids the cluster. A pending
  ledger blocks resolution until 14 days after close, then voids. A pool
  only settles once its hedge book is empty, so hedge income lands in the
  vault before anyone is paid.
- `void_cluster` (keeper) only voids a pool that never opened. An open or
  closed pool voids through `resolve_cluster` (bad ledger or timeout).
- On settlement the vault reserves `liability[ω*]` for winners; the rest is
  the LP pool. On void, traders are refunded pro rata to net cost and LPs get
  what is left; if the void left hedges outstanding, claims and LP
  withdrawals wait until they are redeemed, or 30 days at most.

Who holds which key, and what that lets them do, is in [security.md](security.md).

## Pricing in fixed point

`crates/amm-math` does everything in integers so the program, the SDK and the
Python model agree to the unit:

- Q62 `exp2`/`ln` with 64-entry tables, a 1024-entry table plus cubic for the
  hot `exp2(−d)` path, and 128-bit multiply/divide helpers.
- Weights are `base_w · 2^(lean_w − top)`, computed once per trade with a
  16-slot memo keyed on the lean distance (most books have a handful of
  distinct leans).
- Costs round in the vault's favour: buys round up, sells round down.

## Offchain

```
Kalshi schedule + prices ──► lister ──► create_cluster / update_base ◄── keeper (close, live prices, hedge, resolve, void)
                                                │
mainnet DFlow ledgers ──► relayer ──► devnet mirror (beta) ──► resolve_cluster
                            │  copies bytes; results go propose_result ─(30 min, challengeable)─► finalize_result
Pyth PriceUpdateV2 ──► settle_from_pyth (crypto legs, anyone) ──┘
                                                │
emit_cpi events ──► indexer (log subscription + poll) ──► HTTP API ──► app, dashboard, leaderboard
                                                │
shared link ──► blinks server ──► unsigned trade ──► wallet
signed profile/group messages ──► indexer (stored off-chain) ──► profiles, leaderboard, groups
```

The lister, keeper, relayer, indexer and blinks server all run on the
operator's Railway project with one services key; see
[security.md](security.md) for what that key can and cannot do.

All services use the SDK, which mirrors the program's quote exactly (checked
against a fixture dumped from a LiteSVM run, see `sdk/test`).
