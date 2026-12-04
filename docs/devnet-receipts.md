# Devnet receipts

Every instruction of both programs, run on Solana devnet on 4 December 2026 against the
deployed programs:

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

## Crypto legs settle from Pyth

The SOL and BTC legs have an oracle spec, so the relayer can't propose a result for them.

| Instruction | What happened | Transaction |
|---|---|---|
| `register_oracle` | SOL/USD feed, YES if above $99.99 at 2027-01-01 05:00 UTC | [`4LgW7FFm…`](https://explorer.solana.com/tx/4LgW7FFm7pyFRpdYaGiHmyc8widuHZJqY3xi3EXpv3vC3hcC86TmMztU5gwdMLEFtUos7zrcL8AbCxPYtBNJDtkE?cluster=devnet) |
| `register_oracle` | BTC/USD feed, YES if between $60,000 and $64,999.99 at the same time | [`3k7cd3ur…`](https://explorer.solana.com/tx/3k7cd3urMcaKKRGE3kv9gFLmXDw7XmeVrFMyHGPLsuNWRgD1AXGtTc987PQ565f2j3zxjJrcMc6MXXAw4f8pxkgz?cluster=devnet) |

`settle_from_pyth` can only run once the settle time has passed, so it has no devnet receipt
yet. The relayer sends it in the 15 minutes after settle time. LiteSVM covers it in
`programs/ledger-mirror/tests/mirror.rs`:

- a full-verified update settles the leg;
- refused: an update not owned by Pyth's receiver, one with partial verification or the
  wrong feed, one published before settle time or more than 15 minutes after it, and one
  with a confidence band over 1% of the price.
