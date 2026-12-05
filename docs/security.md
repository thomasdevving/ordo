# Security review

An internal review of both programs, the off-chain services and the app,
done on 4 December 2026 before the fixes below were deployed to devnet. It is
not an external audit. Nobody outside the team has reviewed this code, and
Ordo holds no real money: devnet only, test USDC only.

## Trust model

| Role | Key | What it can do |
|---|---|---|
| Upgrade authority | deployer `74wFYp5K…` | Replace either program; replace the mirror's relayer; strike a proposed result inside its 30-minute window; remove a leg's Pyth oracle so it settles from proposals. Kept off every server. |
| Admin | services key `GFsQKMzb…` | Register legs, set the treasury, set the protocol fee within its cap. |
| Relayer | services key | Propose game results from Kalshi, register crypto strikes, quote and fund the devnet outcome exchange. |
| Keeper | services key | Post price updates to open pools (each move bounded), run the live loop, hedge, close and resolve pools. |
| Pool creator and LP | services key | Creates and funds every pool today. The program allows any LP, but nobody else deposits yet. |
| Faucet | services key | Hands out 1,000 test USDC a day per wallet, plus 0.01 SOL for fees to wallets that have almost none. |

So one hot key on Railway runs everything except upgrades. On devnet that is
fine; for anything real it would be split, and the keeper and relayer would
need limits that don't depend on trusting them (see below).

What a bettor does **not** have to trust: the vault's maths. Every trade is
priced on-chain, the program checks after each trade that the vault can pay
every outcome, payouts only go to the position's owner, and a pool that never
gets a result refunds everyone after its deadline.

## Findings and fixes

Severity is for a mainnet deployment with outside money. Everything listed as
fixed is in the programs deployed on 4 December and covered by a test.

### combo-amm

| Finding | Severity | Fix |
|---|---|---|
| The keeper could buy hedge tokens at any price the exchange quoted, so a bad quote moved vault cash to the exchange. | High | A hedge may cost at most the pool's own price for that side plus 5¢; the cost is measured from the vault's balance change, not taken from the instruction. |
| A pool could settle while it still held hedge tokens, so LPs withdrew before the hedges paid back and later claimants got the hedge income. | High | Settling now waits until every hedge is redeemed. After a void, claims and LP withdrawals wait for the hedges, with a 30-day fallback so a stuck hedge can't lock the vault forever. |
| Hedges could be redeemed while the pool was still trading. | Medium | Refused while the pool is funding or open. |
| The keeper could void an open or closed pool at any time, cancelling bets that were winning. | Medium | Only a pool that never opened can be voided; anything else voids through the resolve timeout. |
| An outcome mint with different decimals than USDC would misprice hedges. | Low | Decimals must match. |
| A trader could name their own account as the referrer and pay themselves the referral share. | Low | The referrer must be someone else. |

### ledger-mirror

| Finding | Severity | Fix |
|---|---|---|
| A leg with both a Kalshi proposal and a Pyth oracle could be settled by either path, and the two could disagree. | High | A leg settles one way only: finalizing a proposal requires no oracle, and registering an oracle requires no pending proposal. |
| Any Pyth update after the settle time counted, so the relayer could pick a later price. | High | Only the first update after the settle time counts: its previous publish time must be before the settle time, and it must land within 15 minutes. |
| The relayer could rewrite the mirror's layout fields after creation. | Medium | The discriminator and the token fields are write-once. |
| The relayer could replace itself. | Medium | Only the upgrade authority can set the relayer. |
| Anyone could block a mirror by sending lamports to its address first. | Medium | A pre-funded address is topped up and allocated instead of failing. |
| Strikes with a floor above the cap, or exponents large enough to overflow, settled as NO. | Medium | Rejected when registered; an overflow at settle time is an error, never a NO. |
| The devnet exchange sold outcome tokens to any wallet. | Low | Only a pool vault can buy. |
| A token amount above `u64` silently truncated. | Low | Checked conversion. |

### Services and app

| Finding | Severity | Fix |
|---|---|---|
| The Blink share page put the link's own parameters into an inline redirect script without escaping them, so a crafted share link could run script on the share domain. | High | Parameters are validated (the referrer must be an address), the redirect is escaped for script context, and the page has a nonce-based Content Security Policy that also forbids framing. |
| Buys sent a stake and capped the total, which the program always meets, so a price move cost shares with no slippage protection. | High | The app, edits, rolls and Blinks buy a quoted number of shares and cap what they cost. |
| Indexer endpoints could be hammered to exhaust the shared RPC queue and stall indexing. | Medium | Per-IP rate limits on reads and writes, cached responses for the costly endpoints, a short negative cache for unknown addresses, and the API uses its own RPC queue. |
| Faucet limits keyed on a spoofable forwarded IP, could drain the operator's SOL, and undid the wrong entry after a failed send. | Medium | Uses the IP set by Railway's edge, keeps a 2 SOL floor, and undoes exactly the failed claim. |
| A signed social message (name, group join) could be replayed within its validity window. | Medium | Each signature is accepted once. |
| Blinks accepted any request body size and any `account` value. | Medium | Bodies capped at 2 KB, `account` must be a Solana address, per-IP rate limit. |
| A malformed referrer in a shared link could break the bet slip. | Low | Validated as an address; anything else just means no referral. |
| An app routing bets could take the indexer's `/quote` as binding, so a stale or wrong quote would fill at a worse price. | Low | Quotes are advisory: the integration guide and example cap what the trade may cost (`limit`, 2% over the quote), and the program enforces that cap. |
| The app could be framed by another site (clickjacking). | Low | `frame-ancestors 'none'` and `X-Frame-Options: DENY` on every page except the embeddable widget. |
| Account reads didn't check the owner program. | Low | Pool and leg reads check the owner. |
| The keeper could plan a hedge above the program's price cap and redeem too early. | Low | Matches the program: skips over-priced cover, redeems only once trading has stopped. |

## Known limitations

These are trust assumptions or gaps that remain. None of them can take a
bettor's funds on devnet today, because the operator is the only LP and
nothing has real value, but each would have to be dealt with first.

- **The keeper is the price oracle for LPs.** Each price update can move a
  state's base weight by up to 20%, and nothing limits how many updates follow
  each other. A malicious keeper could walk prices to a level where it then
  trades against the pool. LPs trust their pool's keeper; today the operator
  is both. A fix would cap the total move per time window, or anchor updates
  to a signed external price.
- **Stale prices.** Between keeper updates, a trader who knows the real-world
  price moved can trade at the old one. The live loop pauses betting on jumps
  and the exposure cap (35% of cash per outcome) bounds the damage, but
  pre-game pools rely on the keeper posting in time.
- **Game results come from the operator.** Kalshi results are proposed by the
  relayer key. The only check is the 30-minute window in which the upgrade
  authority can strike a wrong proposal, and that is the same operator. On
  mainnet these legs would read DFlow's ledgers directly (the NFL title race
  already does).
- **Crypto results come from the operator too.** The SOL and BTC legs were
  meant to settle from a verified Pyth price, which needs nobody's trust.
  Pyth's price service now needs a paid API key, so the upgrade authority
  removed their oracle specs (`remove_oracle`) and they settle from Kalshi
  through relayer proposals, like the game legs. The Pyth path stays in the
  program, tested, for a mainnet version.
- **`config.ledger_program` is trusted completely.** combo-amm reads leg results
  from whichever program the config names. Today that is ledger-mirror;
  replacing it is an upgrade-authority action.
- **Token-2022 mints.** Pools accept Token-2022 USDC. Extensions such as
  transfer fees or a freeze authority on the mint would break the vault's
  accounting; only plain mints are used.
- **A layout change voids immediately.** If a mirrored ledger's layout no
  longer reads as expected, its pools void rather than settle on bad data.
- **Faucet key.** The faucet signs with the operator's services key. A bug in
  the faucet could spend that key's SOL and test USDC, though not move vault
  funds.
- **Social messages.** Signed messages bind the wallet, the action and a
  timestamp, but not the site's domain, so a message signed for Ordo could in
  principle be reused by a copy of Ordo's API.
- **The widget's `?rpc=` parameter** lets an embedder choose the RPC the
  widget reads prices from. Transactions are still built and signed in the
  user's wallet, so a hostile RPC can show wrong prices but can't spend.
- **Sports data is unofficial.** Scores, plays and statistics come from
  ESPN's public site API, which has no service guarantee. They are shown for
  information only and never feed prices or settlement; a wrong score can't
  move funds. Spot prices on crypto pools come from Coinbase on the same terms.
- **No external audit, no bug bounty, no monitoring or alerting.**

## Tests

- combo-amm: 71 tests (unit, guards, hedging, lifecycle, live, fuzz,
  compute), including one per fix above.
- ledger-mirror: 16 tests, including layout write-once, pre-funded addresses,
  relayer replacement, one-way settlement, strike checks, first-update-only
  and handing a price leg back to proposals.
- TypeScript: SDK 55, app 47, indexer 31, keeper 29, lister 18, blinks 10,
  common 6, relayer 2.
