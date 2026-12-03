# Settlement replay: Wolves 2–2 Arsenal

Surfpool 1.8.0 forking mainnet, program built from this repo, mainnet USDC.
Ledgers built in DFlow's 568-byte layout with the match result (`Y` for the
draw, `N` for both wins); run with `--ledgers` to use the live mainnet
accounts instead.

```
== deploy
Program Id: 3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD
program 3mM5F89kY5tUsziz8gDmAro3JVPH6e1UA1xSdkxMBpPD config ready, ledgers owned by pReDicTmksnPfkfiz33ndSdbe2dY43KYPg4U2dbvHvb

== ledgers
WOL 7xKDGWzDTwnyjSGgsHPnLKtKE9YC55qzyZXKRrQXTYcP layout copy, result N
TIE CFSZ9JjU3DcuQdzMPMtaMHd2LTnmJynu7uCChCfo7YoZ layout copy, result Y
ARS 3VyB8KjAfEpG3FKZyRe2zPC6wbHiuhgZPV9pmxffeNjC layout copy, result N

== cluster
open: Wolves win 17.0%, Draw 22.0%, Arsenal win 61.0% | cash $5000.00, max owed $0.00

== trading
Arsenal backer: $412.94 for 637.69 shares at 64.8c
Draw at the open: $61.70 for 291.13 shares at 21.2c
Wolves or draw: $154.44 for 399.71 shares at 38.6c
Late Arsenal money: $258.19 for 397.41 shares at 65.0c
Late draw: $41.12 for 188.93 shares at 21.8c
pre-kickoff: Wolves win 14.7%, Draw 21.7%, Arsenal win 63.6% | cash $5922.71, max owed $1035.10

== settlement
status settled, realized state 2 (not Wolves win AND Draw AND not Arsenal win)

== payouts
Arsenal backer: claimed $0.00
Draw at the open: claimed $291.13
Wolves or draw: claimed $399.71
Late Arsenal money: claimed $0.00
Late draw: claimed $188.93
LP: deposited $5000.00, withdrew $5042.93 ($42.93)
protocol fees to treasury: $5.68
vault left: $0.00

replay ok
```

The same fork was used to check the beta path: the ledger mirror was deployed,
`scripts/src/devnet-beta.ts` initialised it, and one relayer pass copied a live
mainnet DFlow ledger (`DQ8FauZKp3e4mensR5iCythHAqc4fcNiFjUwusTXc4bz`) into its
mirror PDA byte for byte. The keeper and indexer ran against the settled
cluster above; the indexer picked up all 21 transactions and 5 trades.
