# Devnet receipts

The instructions of both programs, run on Solana devnet on 4 December 2026. These runs
used the programs as deployed that morning; the [security fixes](security.md) were deployed
later the same day. They change the accounts some instructions take and refuse a few things
these runs didn't do (voiding an open pool, settling with hedges outstanding). Not shown here: one-time setup (`init_config`, `init_mirror_config`), key
changes (`set_admin`, `set_relayer`), `withdraw_exchange`, and `settle_from_pyth`, which can't
run before a real settle time and is covered by LiteSVM (last section).

- combo-amm [`3mM5F89k…`](https://explorer.solana.com/address/3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD?cluster=devnet)
- ledger-mirror [`6wGrPDQS…`](https://explorer.solana.com/address/6wGrPDQSWTPToFXg4fTUTqbbyoQM7J8cojmroqMFoZYk?cluster=devnet)

The pools below are throwaway pools made for this run by `scripts/src/devnet-lifecycle.ts`;
the live pools in the app go through the same instructions. Combo-amm events are carried by
`emit_cpi`, so each transaction shows its event as an inner instruction, not a log line.

## Trading on a live pool

The app's own transaction code (`scripts/src/devnet-e2e.ts`) on the SOL and BTC pool [`EHAoVJYd…`](https://explorer.solana.com/address/EHAoVJYdBHSYyXfXLNtyFcWbwh2M8dUQnBUV37duCUKq?cluster=devnet):

| Instruction | What happened | Transaction |
|---|---|---|
| `trade` (buy) | Bought "SOL ≥ $100 and BTC $60–65k" for $10.31 | [`3gH8Tx5U…`](https://explorer.solana.com/tx/3gH8Tx5UhtesZBYtoJsAXcywuKtQUUnQckKrGBg6esyoXfqWHEPzhrF7o3jL59rJ6QMdRHdfRZ7dPMosM7PdudBH?cluster=devnet) |
| `trade` (sell) | Cashed the whole position out for $9.69 | [`2FvJakD3…`](https://explorer.solana.com/tx/2FvJakD3iRQa1MqRyQKKXXAJF5eLxQSpFatyqd5SptRg5q2ZWx4LeRiLTAKNyZuDfRC6WwDqpqf5h5xZWB5oQ2gS?cluster=devnet) |

## A full lifecycle

Pool A [`GVQpRmH2…`](https://explorer.solana.com/address/GVQpRmH2Zq3T8fMfHnS6jeQSw1n8ryvWLUtvoVyJqvp7?cluster=devnet) settles. Pool B [`8z9yvcYf…`](https://explorer.solana.com/address/8z9yvcYfQFzCWDnKW3w3TXWG7rbnMkAbcycxMAbos9Vz?cluster=devnet) voids because one leg ends scalar.
Pool C [`G8FWSXxt…`](https://explorer.solana.com/address/G8FWSXxtP2GCbzuHhZMLHYGdem7zR25hzeqJb9EHuHf5?cluster=devnet) is created and never funded.

| Instruction | What happened | Transaction |
|---|---|---|
| `create_cluster / deposit_liquidity / open_cluster` | Pool A created, seeded and opened | [`3at2Lhsw…`](https://explorer.solana.com/tx/3at2LhswdrV4M6KUej1EoqMvNzcvqMAaDfSGHVQ3pFL5geoiYWZJ86XCMjv3D7sP7N4XTgugB17qwrFFAE667SsD?cluster=devnet) |
| `create_cluster / deposit_liquidity / open_cluster` | Pool B created, seeded and opened | [`22eu9m39…`](https://explorer.solana.com/tx/22eu9m392bFJ7KcqApZZrEE9vyNhTCipT4fApzY59L3nBMs9QXFkFvW26Ps1XbrKN8mGRRechD52gYsERX6215DN?cluster=devnet) |
| `trade (buy)` | Buy a combo in pool A | [`4XZ7t1AH…`](https://explorer.solana.com/tx/4XZ7t1AHSiLcAgmtdGvuNVo4q3TcM6JvoE1iNR8hPRSxavjCM63HcaZ49hP2kPy83VgxERyJAJGJnbWk5MgWMacm?cluster=devnet) |
| `trade (buy)` | Buy a combo in pool B | [`4shSPuYK…`](https://explorer.solana.com/tx/4shSPuYKyyaERi5NPkmDAB3aZs6iDpsP6h1bQdzHtjBWtdMzBRHySPGjyzTkzEmSBWYbwymHqfKcKtgMznfueAFF?cluster=devnet) |
| `create_mirror / write_mirror` | Mirror ledger created for a leg | [`65GqZUEM…`](https://explorer.solana.com/tx/65GqZUEMhApLun4Ga8GadJ2ELnsnjTcneo4uWPUX6jJxWavBJoisskLU264JZKuQwApuiTi5ydfmVWvuNTJDahJE?cluster=devnet) |
| `register_leg` | Leg registered | [`291gZfbo…`](https://explorer.solana.com/tx/291gZfboN3dZ1V82gasGugbYF4ycEb8s1jTwMGLQ18ftXG2GQnvXMVcvD4Vqr6Tqskomx8F1VauW4FcsTYtxXXTq?cluster=devnet) |
| `create_mirror / write_mirror` | Mirror ledger created for a leg | [`4eC2vsM7…`](https://explorer.solana.com/tx/4eC2vsM7P9BDdLMn1rewsJs5unrae2wtdgUPSHLq94hamAXMzGp4P6nLJAJ2r64KfhuAvfzdFnuF5cKyoqJ8v2su?cluster=devnet) |
| `register_leg` | Leg registered | [`4W498pAN…`](https://explorer.solana.com/tx/4W498pANuwJZJDZ4bbNfviaXqvUJ3FT9hAgy8RCrcVpAPEeB3gR9C9d7QituBwpJXvmE5n16zHFdMe7qyMWavY6F?cluster=devnet) |
| `create_cluster` | Pool C created, never funded | [`3RFUAPcE…`](https://explorer.solana.com/tx/3RFUAPcEqZ2i7Uy4qmrfpoAeg9vfKxxfmy6rCK64gTBmxZGwuH9LdjSU2K6JyqM1ptFzBeiWw4uzjobm5FUQT4ff?cluster=devnet) |
| `close_cluster` | Pool A closed at kickoff | [`4iWrKyx7…`](https://explorer.solana.com/tx/4iWrKyx7MorWdeEdCxr9H5Grs1SkvsjeX36vZx3QyfYvicLfVzb6z7qKRwCMamHzLmNk1QE7bnxjsp5w3ebbBqqs?cluster=devnet) |
| `close_cluster` | Pool B closed at kickoff | [`31sPEhLU…`](https://explorer.solana.com/tx/31sPEhLUDnungH3NLbmXnMfEXc9GPpdE4yDGr7ysSiZw91AtTGXyYzB17nDZXDLxiiosz453vbdwPqp2Gung12NP?cluster=devnet) |
| `propose_result` | Result proposed: A leg 1 = YES | [`g68qXLyx…`](https://explorer.solana.com/tx/g68qXLyxDw3McnNrbT93SbtWzmAtZB2QzWjZn9ZHv3y91GwNhRM4pyNpDc6rvGYx1mZG2ac46hQjZqr6QYMpZdb?cluster=devnet) |
| `propose_result` | Wrong result proposed: A leg 2 = YES | [`4MXRnH9P…`](https://explorer.solana.com/tx/4MXRnH9PZS2FQvrjXax14ueki5Fakxr9UMukTQ7gZdA9xgV35AFU1A2zJtVJMhzPfhswENzt5pXskUq4TtNQ5QSs?cluster=devnet) |
| `challenge_result` | Upgrade authority strikes the wrong proposal | [`6LJL2amb…`](https://explorer.solana.com/tx/6LJL2ambL5kvN9pSh5ghYvfHUNk82LeUSJkRDPEAPE2stBxQgFf8vBQZYTNVFWMQWZedv2qBAz765S9NDK2SA9z?cluster=devnet) |
| `propose_result` | Result proposed again: A leg 2 = NO | [`4FMJy2R2…`](https://explorer.solana.com/tx/4FMJy2R22qhMmw4tTfedxL9JmBtjSHojxehB2eefeVWehQJ3H8V5PpG6GCQ1vHGFi4kkTtAYjsuPh3j6bFFxejRu?cluster=devnet) |
| `propose_result` | Result proposed: B leg 1 = YES | [`4kUeWehp…`](https://explorer.solana.com/tx/4kUeWehpY2cxzjwCbq1TMcbhWTDVNEXZNkPUFDgUtuEycsNghcyZZzCR2RnkGbga4oJBpqQj3fv22DMqtBmCz9DS?cluster=devnet) |
| `propose_result` | Result proposed: B leg 2 = scalar (void) | [`43VN6LVS…`](https://explorer.solana.com/tx/43VN6LVS83V1U3RbAL78B75Qh4ysrgbtPq83CyDNTF25kou5Ldd9onaLoZyFQFodcFoyS9GhsXVKAnbaWaLRnbK9?cluster=devnet) |
| `finalize_result` | Result finalized after the window: A1 = Y | [`5xyEqZJF…`](https://explorer.solana.com/tx/5xyEqZJFqKoLsGvhJJyJ7KSmCsduyiVLXKyVV5ZPw5TJqFCCLyQSbGMfx3mSRgfygUDhX5aJxoqkJeweJetUz897?cluster=devnet) |
| `finalize_result` | Result finalized after the window: A2 = N | [`tTLPm22a…`](https://explorer.solana.com/tx/tTLPm22aGEnvJSMGa3irABnAYcvMMY4D8NhnodQDg4krdmiYXMFSiK3pB2ynaetyR9rZZ9CNZMUgh57zkiQKeHD?cluster=devnet) |
| `finalize_result` | Result finalized after the window: B1 = Y | [`re986mxo…`](https://explorer.solana.com/tx/re986mxoJEE7Ds9AGnShg4bCVKiksY5wgfqigjAi3tnZbER5Ryi9CdkduX8wAkj7XhvBcjc2cADv7C5NhscVHeG?cluster=devnet) |
| `finalize_result` | Result finalized after the window: B2 = S | [`2jeLsF2k…`](https://explorer.solana.com/tx/2jeLsF2k2b76BhAJPwxgvPDMuk9yZtaotHvE3rrBFEwTnJXjyxSwcUXJdSoqUhfbhezSiTzni1LxoCcg6yjborK5?cluster=devnet) |
| `resolve_cluster` | Pool A resolved from the ledgers (sent by the keeper): state 1, leg 1 yes and leg 2 no | [`4ik9icqk…`](https://explorer.solana.com/tx/4ik9icqkhCiky2r7nLjB45kZ4UZskmpS3pjnVqmLeRX87J3CLAySuNdJUp4Y1azi8AdbTbVCv7tZTZWw447zWWDj?cluster=devnet) |
| `claim` | Winning combo claimed | [`2xLjSfuC…`](https://explorer.solana.com/tx/2xLjSfuCftCVhzvLC1ueXk8RrmKJkVGatV2E1fUryJ8JhE84GZUuKh2xdGvXSbApttqAzGQYaLMiSV8x1PyYUUMB?cluster=devnet) |
| `withdraw_lp` | LP withdrawn from pool A | [`2prpvwHc…`](https://explorer.solana.com/tx/2prpvwHc2oR8UKY4zc7qy1TAZZThkn7SFpRSz4Tr9dEAk4TsZg2YhWDvWfDMspHME3ta6WaSVWYzRQER1PwZJ8KJ?cluster=devnet) |
| `resolve_cluster` | Pool B voided at resolve (scalar leg) | [`2ZDGJ48d…`](https://explorer.solana.com/tx/2ZDGJ48dAbtUga62StrgebmMPChAM9x21ZoDbxNqZWXtU36wteSiYniHtLKBJ1Tguq7qv6qyL12FVMB4ydPjsgnp?cluster=devnet) |
| `claim` | Refund claimed from the voided pool | [`55wCJvUz…`](https://explorer.solana.com/tx/55wCJvUzTgHJGrSBUWd5dLtodDLunB27LUd3bjVgdhBA6Ts6bct3SBwb1byLWsMrG2qRWPSBVNEQKXfHpcF4u6qj?cluster=devnet) |
| `withdraw_lp` | LP withdrawn from pool B | [`5mHdWjC1…`](https://explorer.solana.com/tx/5mHdWjC1kdRBqNCU7qgiqF8BQT6yoQt94UCi9JtHivZPcd2Yg7UyE2uYAydbe3agqVFdriiMDyyaJJzeVFw3gbST?cluster=devnet) |
| `void_cluster` | Pool C voided after close: never opened (sent by the keeper) | [`5UbdXXrn…`](https://explorer.solana.com/tx/5UbdXXrnzoBov6TBvmtZBNC8DH89EusQ8YrkWeB3rUEAHRxEQTARCWgMd3Muw3YmxsF5Z1McXZmF4pciiQQhdVUv?cluster=devnet) |

Outcome: pool A's winning combo paid $23.41 to the trader. Pool B refunded the trader's stake.
Both pools returned the liquidity to the LP. Pool C closed with nothing in it.

## In play

`scripts/src/devnet-live.ts` on pool [`DT7fFj8p…`](https://explorer.solana.com/address/DT7fFj8pNQMaYrcK8pCs9eddGnPrBbo21hmNNJnbzAfd?cluster=devnet): the keeper turns the pool live before kickoff, keeps its price fresh, reprices, pauses on a jump and ends the window; the deployed keeper then closes and resolves it.

| Instruction | What happened | Transaction |
|---|---|---|
| `trade (buy)` | Pre-match bet before the pool went live | [`3wy9iDr8…`](https://explorer.solana.com/tx/3wy9iDr8A97p1UMxtTxKvYvAFeFPYCE6Wpe8qNoYB9hH8saYADuiwjxHrNJWZR8eBBhwrChtCbCYyJ4xjCmUQY1Y?cluster=devnet) |
| `set_live` | Keeper turns live trading on before kickoff | [`3jHC11nB…`](https://explorer.solana.com/tx/3jHC11nBEwzPSKQQeMxMz2t6VodxWMjdbu5UMoPgDSzFCsyXYTXU1T8PaTxsWN58BipuYXhr3d2g2mfCNfQ2tPVv?cluster=devnet) |
| `trade (buy)` | Pre-match bet on a live pool (no live fee yet) | [`24yUZ4n8…`](https://explorer.solana.com/tx/24yUZ4n8V66crwxrgV28UUTgQ534QzdyqeD7R6fUT8qX7icXyWfwWLhSzzzfg9uEtJGTc5fe2dFsaKqYeYqZwExK?cluster=devnet) |
| `set_live` | Keeper heartbeat: price marked fresh | [`QqzwFj9g…`](https://explorer.solana.com/tx/QqzwFj9g2T1GZRwwwCn49AadhVCbY91MmhhiT7ZzXQvpfgU1A3H6aUmrWNZYRyycMwV968ekGUpk6KKoxCydkQE?cluster=devnet) |
| `trade (buy)` | In-play bet, live fee included | [`4UhMB1jb…`](https://explorer.solana.com/tx/4UhMB1jbEgGZpDxk8wVp4wxzY9GpPwK7qxpizLU3hxXcqTGSvsWnNqSJJw4wmNzjnXsN5enhTPH3N7mPHTE9mLiK?cluster=devnet) |
| `update_base` | Keeper reprices from new leg prices | [`4n2B3k5S…`](https://explorer.solana.com/tx/4n2B3k5SoCSSJ9iz5DekqQ4jXSoG1EzcaMCrRmXhKnt9c2KxpE4ZtcAbuWwCD5bfX4hEq3Y9wtojjvRSgzyGvDiG?cluster=devnet) |
| `trade (buy)` | In-play bet at the new price | [`42B7wDWh…`](https://explorer.solana.com/tx/42B7wDWhLJCp29vrckBKRdJJbsADVFqx6gTYo2WgnmF2tJNNxn9PzaGk4DwhN5jr5E1ZV9uKCjBsCW2hLRVSzQ2Z?cluster=devnet) |
| `trade (buy)` | In-play bet on Leg 1 YES, held to settlement | [`2MUAFB73…`](https://explorer.solana.com/tx/2MUAFB73Kwnx867WsBd7WRfAY9Sv9HEdUhdW623GvXjwkMWmGXh1A1Fo49LuJWVd4PgMufS5NQN9XGqtTCgcD3CC?cluster=devnet) |
| `trade (sell)` | Cash out in play | [`BdHPM3oh…`](https://explorer.solana.com/tx/BdHPM3ohzeiibuKGfVgXSQGECGKcghiCWaDztbG8FTTK2fpJaXHLw7Tk7xC9vGZEKwiXTWaHRr8VQGkFW8qSyWH?cluster=devnet) |
| `set_live` | Keeper pauses betting (price jump) | [`55RVxf9s…`](https://explorer.solana.com/tx/55RVxf9sAmaRZvp5bbCSbjVXJfiYssN8hcx6XMioXNrY9nt8NveatpaE7Q693Ra4CRsxPLWBeNqaq3KFEDWk2Kqe?cluster=devnet) |
| `set_live` | Keeper resumes betting | [`2z1gbGxe…`](https://explorer.solana.com/tx/2z1gbGxezZXPkSu8dmxTo3eo37jxwTntNZDfS4zAQNXn63NPJNAueGB8nCYVJbpJWBDyzL32ZJ6qJH15X18f8u9K?cluster=devnet) |
| `set_live` | Keeper heartbeat: price fresh again | [`3fVmaKre…`](https://explorer.solana.com/tx/3fVmaKrejRaeqT8pbB4tx4sayg1hRrQMScKFRYCSTaVvCaSooKSjGNujJwfoE7Cg1vx64CU3HZqeU5D9st55szWT?cluster=devnet) |
| `set_live` | Keeper ends live betting (leg decided) | [`dKLt4KGG…`](https://explorer.solana.com/tx/dKLt4KGG2QS9427UU9UM7DdgSjwJsWoJhWDgPXkmxeE2tyJkK5bgJegvyEh1RZUwoFvEhbADrx6KmbHTw9NWTY5?cluster=devnet) |
| `claim` | Winning in-play bet claimed | [`4UKfD8u7…`](https://explorer.solana.com/tx/4UKfD8u7TMEcU1V4CMzP2qV7S8wymhLKSqvDkMuEmDDzxTcG1cDDUX8rW3zR7LZ8nPBoeADysAg4YFF2jVuGtsRj?cluster=devnet) |
| `claim` | Losing bet closed, nothing paid | [`4Vt1xmtV…`](https://explorer.solana.com/tx/4Vt1xmtVVpkpdnuMLMeYZwshmxYHj8vKXfG3HZ1Jcnp5HJaVYqHShqRMLhoW9Mf8RTgcHSaajFHforSZKSiS25Df?cluster=devnet) |

Also checked on the way: bets are refused while paused (`LiveSuspended`), on a stale price (`PriceStale`), without the live account (`LiveAccountMissing`) and after the window (`TradingClosed`); only the keeper can post live state; the pool can't be closed while the window runs; the in-play bet was charged within 0.01% of the SDK's quote, live fee included; the winning in-play bet paid 5.593854 USDC.

## Edit a bet, roll a win

`scripts/src/devnet-carry.ts` on pools [`39qRGRpd…`](https://explorer.solana.com/address/39qRGRpdncMYQxUnA7SkW4GAQSUGA4h81ex8dRD9narf?cluster=devnet) and [`BEtxTCG9…`](https://explorer.solana.com/address/BEtxTCG9Kz67RASoSU5614xeFoxKCwpcEvgKhsz8MrQd?cluster=devnet). An edit sells the old bet and buys the new one in one transaction; a roll claims a settled win and bets it on the next pool in one transaction.

| Instruction | What happened | Transaction |
|---|---|---|
| `trade (buy)` | Bet to edit later | [`4MtBY2xg…`](https://explorer.solana.com/tx/4MtBY2xgqz5nntQr9NehQJix1p8FnvSDRTGkD3uUNpug5HGNY8rugyEoiCrnuQDR3EE5YDSAwDEZJ3yQ9Wb5anbJ?cluster=devnet) |
| `trade (sell) + trade (buy)` | Edit: swap the bet for Leg 1 YES | [`5AWNWx7k…`](https://explorer.solana.com/tx/5AWNWx7kMvmKHPb3hpvf48EMCkQs82p5TZFn5mqhVtvb7YM5WA7UrguWCrELx5BnD5JnBMQ4BX7cMqadMvXufdk6?cluster=devnet) |
| `claim + trade (buy)` | Roll: claim the win and bet it on pool B | [`5Ei74VdG…`](https://explorer.solana.com/tx/5Ei74VdG9nMXmHBiqUeyfGgDS2tfZHdXeo9QWaeqryPjNrAPWqNkWPW1QShGmj4AVFok1497HheLGust5vwu5mz7?cluster=devnet) |

An edit that changes nothing is refused, edits stop at kickoff, and the new bet held exactly the quoted shares.

## Hedging

`scripts/src/devnet-hedge.ts` on pool [`Gz2HX4aQ…`](https://explorer.solana.com/address/Gz2HX4aQv53s5y5c4FmMdvheXF1EkFEbTgsMMS8gWJDa?cluster=devnet). A bettor backs both picks, so the vault's exposure sits on one outcome; the keeper's planner then buys cover through the devnet outcome exchange.

| Instruction | What happened | Transaction |
|---|---|---|
| `trade (buy)` | Bettor backs both legs | [`56mWi1ZS…`](https://explorer.solana.com/tx/56mWi1ZS1GhSxHFqbUWAXiVkokJcnVnjyHKH39RM76Bd5iYegBdtCYK2Gi2uuQcVRhjvwdbRT7h2L7Dqyc4T9QZC?cluster=devnet) |
| `open_exchange` | Open the leg's outcome exchange | [`64UnySa5…`](https://explorer.solana.com/tx/64UnySa5BaggCzaFPAMB54TSdZfrZSGPgBjfR1DgWLDb7oKwctymoUTLcAE2dQeyptejU8tp9nT52josxhjwnYeg?cluster=devnet) |
| `open_exchange` | Open the leg's outcome exchange | [`rsef79My…`](https://explorer.solana.com/tx/rsef79Myb1DyDs8RbnBcbHihGjuqBcijp6YwS2uGjXiqJchFVxU4LBm734Q8zKW34h59kBBL365vt3SYxXNqRkV?cluster=devnet) |
| `quote_exchange / hedge` | Keeper hedges Leg 2 YES | [`281Kxt1V…`](https://explorer.solana.com/tx/281Kxt1VfF6wvJqj52RK7ihBsmusog7qAD9Ex86PP91taKWnZAnofrHsnDw1Egce19Abtcnw8Ufsw9JzyXfz7ix7?cluster=devnet) |
| `redeem_hedge` | Both legs settle YES; the pool is closed, so the hedge pays back into the vault | [`5yuU3rBi…`](https://explorer.solana.com/tx/5yuU3rBi634oPNjz6kBeVJU9TKknag6YiNqwK65VQaMwLR3a9qVtg98sALSggX7wwJJBkpvC2F5jzp7Ft957jAXA?cluster=devnet) |
| `resolve_cluster` | Settles YES/YES with the hedge book empty | [`2xVtkLiS…`](https://explorer.solana.com/tx/2xVtkLiSsEHyXkLRPQdyLL8xjWrpj9osrLBbProxsoWLadfPBT5cvDSd6oHXgWMQYRo9TMKCNihgeZuZqGUZgeAS?cluster=devnet) |
| `claim` | The bettor is paid | [`JpqJ4swK…`](https://explorer.solana.com/tx/JpqJ4swKZGRVYkLhBcvMQUwYyjgTvuUQBnXA4SiTD9aQCJH9R9nXSUMzaGkjEs4on58rFthPM71Em2FWMm5nALu?cluster=devnet) |

What the run checked:

- a hedge that doesn't lower the vault's worst case is refused (`HedgeDoesNotHelp`);
- the keeper chose Leg 2 YES at an ask of 0.465 (Kalshi mid plus 1.5¢);
- vault cash paid 2.999999 USDC for 6.45161 tokens;
- the tokens lowered the liability on every outcome where Leg 2 is YES, and nowhere else;
- the vault's surplus over its worst outcome grew from 183.12 to 186.57 USDC;
- the hedge book holds the tokens and their cost, and the indexer reports them on `/markets`.
- once the pool closed and both legs settled YES, redeeming paid 6.45161 USDC back into the vault and cleared the hedge book;
- the pool then settled YES/YES with 25.092828 USDC reserved for 25.092828 owed, and the bettor was paid all of it.

This run used the program as it was before the [security fixes](security.md) of
4 December. Its order (redeem after close, then resolve, then claim) is the one
the program now enforces: resolving refuses while hedges are outstanding, and
redeeming refuses while the pool is still trading.

## Crypto legs settle from Pyth

The SOL and BTC legs have an oracle spec, so the relayer can't propose a result for them.

| Instruction | What happened | Transaction |
|---|---|---|
| `register_oracle` | SOL/USD feed, YES if above $99.99 at 2027-01-01 05:00 UTC | [`4LgW7FFm…`](https://explorer.solana.com/tx/4LgW7FFm7pyFRpdYaGiHmyc8widuHZJqY3xi3EXpv3vC3hcC86TmMztU5gwdMLEFtUos7zrcL8AbCxPYtBNJDtkE?cluster=devnet) |
| `register_oracle` | BTC/USD feed, YES if between $60,000 and $64,999.99 at the same time | [`3k7cd3ur…`](https://explorer.solana.com/tx/3k7cd3urMcaKKRGE3kv9gFLmXDw7XmeVrFMyHGPLsuNWRgD1AXGtTc987PQ565f2j3zxjJrcMc6MXXAw4f8pxkgz?cluster=devnet) |

`settle_from_pyth` only takes the first Pyth update at or after the settle time, so the real
legs can't settle before 1 January 2027. When they are due, the relayer fetches that update
from Hermes, has Wormhole verify it, posts it and settles the leg in one transaction
(`services/relayer/src/pyth.ts`). Hermes needs a Pyth API key, so the full settlement hasn't
run on devnet yet. `scripts/src/devnet-pyth.ts` runs everything up to it without a key: it
rebuilds the latest update Pyth's own pusher posted to devnet from its transactions and posts
it through the relayer's instructions.

| Instruction | What happened | Transaction |
|---|---|---|
| `init_encoded_vaa / write_encoded_vaa` | Create the VAA account and write the first 721 bytes | [`P9byf7Fw…`](https://explorer.solana.com/tx/P9byf7FwW4XupUoQdKhoZYr6F24asiZ892NKyzPQPYRbSTZktHXTnyEtkhFgrXqFt4k3D8tPNdpSqM9QCr4XeK6?cluster=devnet) |
| `verify_encoded_vaa_v1` | Wormhole checks every guardian signature | [`2yUYcVfi…`](https://explorer.solana.com/tx/2yUYcVfigfPKZr1FJstCs7cNMd5maqcKUTCtKSpayvgUvUoTVt3ksJ4LcezzRL997ueSDsYXD7AFh3Jhxs462eiv?cluster=devnet) |
| `post_update / close_encoded_vaa` | Pyth's receiver writes a fully verified price update | [`4DNAtkNb…`](https://explorer.solana.com/tx/4DNAtkNbrDNw2nkNnY6mHo4enJPiKQiCuRe3ZkEZ2n6yYT18cE1GwDYxdKDhKs3WsMFps1k1BYSQzxKcZmdCfey1?cluster=devnet) |
| `reclaim_rent` | Close the price update, rent back | [`5wkSSP4S…`](https://explorer.solana.com/tx/5wkSSP4SssGzAt3fcMLfizTDBUrKx3LYi8E4a25Epnj3NVM9kapoTbFwwoYs2Ps9L5adnb5LCHbPobdR3358RpQ4?cluster=devnet) |
| `register_oracle` | A throwaway leg settling ten minutes later | [`5WxhoXTp…`](https://explorer.solana.com/tx/5WxhoXTpVnpDWuaE7zq5agQnbVWnP21dbJZwruYqDmaLAB9uuQ1VjnfZpuJUDy9BAz1WeALE2xqGbKAmpzJJyVgB?cluster=devnet) |

What the run checked:

- the posted account belongs to Pyth's receiver, is fully verified, and holds the same feed,
  price and publish time as Pyth's own push;
- `settle_from_pyth` takes that account's verification and feed, then refuses it with
  `OutsideWindow`, since it was published before the throwaway leg's settle time;
- after that failure the encoded VAA account is closed again and the leg is still pending.

With `PYTH_API_KEY` set, the script also settles a throwaway leg 40 seconds after
registering it, the same way the relayer will. LiteSVM covers the program side in
`programs/ledger-mirror/tests/mirror.rs`:

- a full-verified update settles the leg;
- refused: an update not owned by Pyth's receiver, one with partial verification or the
  wrong feed, one published before settle time or more than 15 minutes after it, and one
  with a confidence band over 1% of the price.
