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
- `resolve_cluster` takes `[leg, ledger]` pairs. A wrong account is an error;
  a ledger that fails the layout check, reads `S` or anything other than a
  clean `Y`/`N`, or settles on an invalid state voids the cluster. A pending
  ledger blocks resolution until 14 days after close, then voids.
- On settlement the vault reserves `liability[ω*]` for winners; the rest is
  the LP pool. On void, traders are refunded pro rata to net cost and LPs get
  what is left.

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
Kalshi prices ──► prior-builder ──► create_cluster / update_base ◄── keeper (close, resolve, void, base drift)
                                                │
mainnet DFlow ledgers ──► relayer ──► devnet mirror (beta) ──► resolve_cluster
                            │  copies bytes; results go propose_result ─(30 min, challengeable)─► finalize_result
Pyth PriceUpdateV2 ──► settle_from_pyth (crypto legs, anyone) ──┘
                                                │
emit_cpi events ──► indexer (log subscription + poll) ──► HTTP API ──► app, dashboard, leaderboard
                                                │
shared link ──► blinks server ──► unsigned trade ──► wallet
```

All services use the SDK, which mirrors the program's quote exactly (checked
against a fixture dumped from a LiteSVM run, see `sdk/test`).
