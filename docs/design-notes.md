# Design notes

Places where the implementation goes beyond, or departs from, spec v0.1.

## Prices come from a lean vector, not from L / b(t)

The spec computes prices from the liability vector divided by the current
depth, `p_w ∝ base_w · e^(L_w / b(t))`. Because `b(t)` shrinks toward kickoff,
that rule moves prices with no trade at all: whatever the pool owes most on
gets more expensive every block. The reference model showed the consequence:
buy at the open, do nothing, sell just before kickoff, and the round trip is a
riskless profit paid by LPs (+$134 on a $647 "home win and over 2.5" position,
see `reference/results/benchmarks_synthetic.md`, section 5). It also broke the
per-state loss bound `b0 · ln(1/p0(ω))` in a few fuzz runs.

The program keeps a separate `lean` vector instead. Each trade adds
`x / b(t)` (at the depth in force at that moment) to the lean of every state
in the set, and prices are `p_w ∝ base_w · e^(lean_w)`. This is the "stretch"
model from appendix A3:

- prices only move when someone trades or the keeper moves the base;
- later trades still move prices more, because they divide by a smaller b;
- the round trip above now loses money in every configuration tested, with or
  without fees;
- `L` is unchanged in meaning and still drives exposure, solvency and payouts.

With a fixed `b` the two rules are identical (lean = L / b).

## Selling a large position near kickoff

The size cap (0.25 b) and the $1 minimum interact: a position bigger than one
chunk on a cheap state can end up with every allowed chunk worth under $1.
A sell that asks for the whole position is therefore exempt from the minimum
even when the size cap or the solvency check cuts it, so any position can be
wound down.

## Base updates while open

The keeper may move each base entry by at most ±20% per call (ratio bound,
`max_base_move_bps`), and the floor is re-checked after every chunk. The base
need not sum to exactly 2^63 once open; only ratios matter, so the keeper
scales its target to the current total before clipping, which keeps moves as
small as possible.

## Devnet beta

Kalshi's markets only exist on mainnet. The beta runs on devnet against a
small mirror program: the relayer copies each DFlow ledger byte for byte into
a PDA owned by the mirror, writing the settlement bytes last. `Config` on
devnet names the mirror as its ledger program, so `register_leg` and
`resolve_cluster` run the same checks as on mainnet.

## Settlement replay

`register_leg` refuses a ledger that has already settled, so the Surfpool
replay writes the real ledgers back with their settlement bytes cleared,
trades on a timeline relative to the fork's clock, then restores the exact
mainnet bytes before `resolve_cluster` reads them.
