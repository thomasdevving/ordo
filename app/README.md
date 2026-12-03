# Predictorial demo app

Single-page demo of the combo AMM. It runs fully offline against a simulated cluster
(Wolves vs Arsenal: Arsenal win, Over 2.5, Both teams score, Saka scores; 5,000 USDC of LP
money) and can also read real clusters from an RPC.

Quotes come from the SDK's `quoteTrade`, and trades are applied the way the program's `trade`
instruction applies them: liability += shares and lean += (x << 40) / b (rounded away from zero)
on every state in the set, cash += cost + the vault's fee share. So the numbers on screen are
the numbers the program would produce.

## What's on the page

- **Market board**: each leg on its own with its Yes/No price, read from the cluster's marginals.
- **Make it a combo**: pick Yes/No on any legs, see the joint price next to the product of the
  single prices (the correlation effect), enter a stake and get shares, average price, fee,
  price impact, slippage and payout. Buys debit a mock wallet (1,000 USDC).
- **Outcome map**: all 2^k joint outcomes coloured by probability. Impossible ones are hatched.
  Hover for the outcome, the house liability on it and what LPs keep; click to bet on it.
- **Your positions**: shares, net paid, live cash-out value (a sell quote for the whole
  position), P&L and a Cash out button.
- **Resolve**: settle on any valid outcome; winning sets pay 1 USDC per share and the rest goes
  to LPs.
- **Clock**: a slider from market open to kickoff. Depth b(t) decays with √(time left) to 35% of
  b₀, so the same stake moves prices further late on. "Simulate crowd trades" adds random flow.
- **Vault solvency**: cash against the payout owed on each outcome, with the 35% exposure cap.
- **Liquidity providers**: max loss for a deposit before making it (`maxLossForDeposit`), fees
  earned, and the LP pool's value and P&L if the cluster settled on each outcome now.
- **Share**: Blink and action URLs for the current combo (`https://combos.example` as the base),
  and an import box that loads a pasted Blink, action URL or `solana-action:` link.
- **Live**: enter an RPC URL, list clusters with `fetchAllClusters` and open one. Trades in live
  mode apply to a local copy; the Blink is the way to trade onchain.

## Embeddable widget

`widget.html` renders only the combo builder, sized for an iframe:

```html
<iframe src="https://your-host/widget.html?set=<64-hex outcome set>&amount=25" width="420" height="720"></iframe>
```

Query params: `set` (outcome set hex), `amount` (stake in USDC), `cluster` and `rpc` (read a
live cluster), `ref` (partner wallet: quotes include the integrator fee share and the Blink
carries the ref). The widget posts `{ type: "predictorial:height", height }` to its parent when
its height changes.

## Running

From the workspace root:

```
pnpm install
pnpm --filter @predictorial/app dev        # http://localhost:5173, widget at /widget.html
pnpm --filter @predictorial/app test
pnpm --filter @predictorial/app build      # typecheck + dist/ with index.html and widget.html
```

## Layout

```
src/sim/engine.ts   cluster state, trade application, settlement, LP values, crowd flow
src/sim/demo.ts     the demo match: prior from the Poisson score grid plus a Saka-scores leg
src/sim/combo.ts    leg picks <-> outcome sets, share links
src/sim/live.ts     RPC loading
src/components/     the panels above
src/widget.tsx      widget entry
test/               engine tests
```
