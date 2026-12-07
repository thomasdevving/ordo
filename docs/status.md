# Scope and status

What Ordo is today, what it is not, and how far it is from a real-money
launch. Last checked 7 December 2026.

## What runs today

- **Network:** Solana devnet only. Bets use a beta USDC mint handed out by a
  faucet (1,000 a day per wallet). No real money moves anywhere.
- **Markets:** real upcoming NBA, NFL, NHL, Premier League and Champions League
  games from Kalshi's schedule, plus a crypto pool (SOL and BTC year-end
  prices) and the NFL title race. Each pool holds 2 to 8 picks; basketball,
  football and hockey pools listed since the props release also carry up to two
  star-player props.
- **Pricing:** the starting table is fitted to Kalshi's winner, spread, total
  and prop prices off-chain (lister, keeper). Trades are priced on-chain from
  that table plus what trading has added. Before kickoff the keeper keeps each
  pool on Kalshi's current prices, one bounded step every 30 seconds; in play
  it re-fits every few seconds and pauses betting on jumps. Both fit what the
  pool actually quotes, the price impact of earlier trades included (since
  5 December; before, a pool kept its listing price until 15 minutes before
  kickoff, and the [back-test](backtest.md) showed Kalshi arbitrage taking most
  of the LPs' income).
- **Fees:** since 6 December, pools open deep (20 × the deposit) and keep that
  depth to kickoff. A bet pays 2.5% plus a size fee that grows with the bet, plus
  up to 5% more once it would take the pool past 98% of its exposure limit;
  in-play bets pay no extra fee. LPs get 80% of fees. This prices small combos
  below Kalshi's and gives LPs +0.80% per pool in the back-test, down from
  +1.78% ([proof.md](proof.md)). Pools listed before the services were
  redeployed keep the old settings until they settle.
  - **When to revisit:** once there are real bets to measure (the back-test's
    bettors are simulated), or before asking outside LPs to deposit. The first
    levers are moving the fee split to 90/10 for LPs (about +0.96% per pool, paid for by the protocol's share; no
    change for bettors) and a middle setting (the surcharge from 95% and a 3%
    base fee: about +1.0–1.15% per pool, still cheaper than Kalshi before
    kickoff, about level in play). `pnpm --filter @predictorial/backtest sweep` re-runs the
    comparison.
- **Settlement:**
  - Game legs settle from Kalshi's result, proposed by the relayer key onto a
    devnet mirror of a DFlow ledger. Anyone can finalize after a 30-minute
    window in which the program's upgrade authority can strike a wrong
    proposal. This trusts the operator; see [security.md](security.md).
  - The NFL title race settles from real mainnet DFlow ledgers, copied by the
    relayer.
  - Crypto legs (SOL and BTC year-end prices) settle the same way, from their
    Kalshi markets' DFlow ledgers, on 1 January 2027. The program can settle
    from a verified Pyth price instead, but Pyth's price service now needs a
    paid API key, so that path is switched off.
- **Liquidity:** every pool is funded by the operator's services key. The
  program lets anyone deposit while a pool is funding, but in practice the
  operator is the only LP. How LPs would do is measured by a back-test on every
  NBA, NHL and NFL game Kalshi settled since 1 October ([backtest.md](backtest.md),
  summary in [proof.md](proof.md)); the indexer's `/vaults` shows the settled
  devnet pools.
- **Integrations:** any app can quote a combo through the indexer's `/quote`,
  send the bet with its own token account and receive 10% of the fee in the
  same transaction; `/integrators` lists every app that has. One routed bet on
  devnet so far, our own test ([integrate.md](integrate.md)).
- **Hedging:** when one outcome's payout reaches 60% of a vault's cash, the
  keeper buys single-pick YES/NO tokens for it. The exposure limit stops bets
  at 35%, so in the back-test this never fires; hedging from 25% instead cost
  LPs money, because the hedges pay Kalshi's price plus a spread. On devnet the tokens come from
  a stand-in exchange in the ledger-mirror program, quoted at Kalshi's price
  plus 1.5¢ and fully collateralised by the operator. On mainnet this would be
  DFlow's tokenized Kalshi markets; that integration is not built.
- **Security:** internal review of both programs, the services and the app
  on 4 December 2026; every finding is fixed or listed as a known limitation
  in [security.md](security.md). No external audit.
- **Sports data:** live scores, play-by-play, team and player statistics,
  recent form, injuries and standings come from ESPN's public site API through
  the indexer, matched to each pool by its teams and kickoff. It's free and
  unofficial; a real launch would license a feed. Crypto pools show Coinbase's
  spot price. None of this feeds pricing or settlement.
- **Price history:** the indexer samples every open pool's prices on each
  market-list rebuild and charts them next to Kalshi's hourly (and, near
  kickoff, minute) candles for the same markets.
- **Social:** public bettor profiles, leaderboard, groups and usernames are
  signed messages stored by the indexer (off-chain). Copying a bet from a
  profile pays the original bettor the on-chain referral share of the fee.

## Phase checklist

✅ done · 🟡 partial · ❌ not started

### Phase 1: functional prototype

| Item | Status | Notes |
|---|---|---|
| Responsive application shell | ✅ | Sidebar, top bar, bet slip; breakpoints at 420, 640, 900 and 1240 px. Not tested on physical phones. |
| Sports and match discovery | ✅ | Top, In play and per-sport lists, search box, match cards with odds. |
| Event detail pages | ✅ | Game page per pool: teams, kickoff, live state, every pick with Yes/No odds, player props grouped. |
| Market and odds display | ✅ | Yes/No prices per pick, combined price and payout in the slip. |
| Parlay builder | ✅ | Any mix of picks in one game, priced jointly; impossible combos are refused. |
| Bet slip and payout preview | ✅ | Price, payout, fee and slippage limit shown before signing; the transaction is simulated first. |
| Simulated wallet and settlement | ✅ | Practice mode (1,000 USDC simulated, nothing on-chain) and the devnet beta with test USDC. |
| My Bets dashboard | ✅ | Open, won, lost and refunded bets; cash out, edit picks, claim, roll a win into the next game. |
| Market rules and risk disclosures | ✅ | Every game page has "Rules for this pool": when betting closes, the Kalshi market behind each pick, how a combo pays, where results come from, void and refund rules, fees, limits and cash-out. A Rules and risks page covers the risks of using Ordo and links to gambling help. |

### Phase 2: platform maturity

| Item | Status | Notes |
|---|---|---|
| Real-time sports data | ✅ | Live score and clock on cards and game pages, play-by-play (key events in football), refreshed every 15 seconds while a game is on. From ESPN's public feed; a licensed feed would replace it for a real launch. |
| Historical odds charts | ✅ | Each game page charts every pick's Yes price over time: the pool's own price next to Kalshi's, with 6H/24H/3D/All ranges, a crosshair and a table view. The pool's own line starts on 5 December, when sampling began. |
| Player and team statistics | ✅ | Before the game: records, last five, season leaders, team averages, injuries and the season series. During and after: box-score team stats, leaders and top players. The title race shows NFL standings; crypto pools show spot prices. |
| Favorites and search | ✅ | Star a game or a team; the Favourites page lists followed games in play, upcoming and settled. Kept in the browser. Search matches full team names (e.g. "Cavaliers"), leagues and picks, without accents. |
| Portfolio analytics | ✅ | My bets and every public profile show total P&L, return, win rate, average payout, open value, settled P&L over time and results by sport, plus best, worst and current streak. |
| Mobile optimization | ✅ | Responsive layout, installable as an app (manifest, icons, standalone mode), safe areas for the notch and home indicator. Not yet tested on physical phones. |
| Transaction history | ✅ | Every bet links to its transactions on Solana Explorer, in My bets and on profiles. |
| Settlement verification | ✅ | Each game page shows how its pool settled: the result ledger behind every pick (and the DFlow ledger it mirrors), when each result was proposed and made final, the challenge window, the winning outcome and the settlement transaction, all linked to Solana Explorer. |

### Phase 3: real-money launch readiness

| Item | Status | Notes |
|---|---|---|
| Applicable licences and legal review | ❌ | None. Real-money sports betting or event contracts need a licence or a regulated partner in every market. |
| Age verification, KYC and AML | ❌ | None; any wallet can bet on devnet. |
| Responsible gambling controls | ❌ | No limits, self-exclusion or cool-off. |
| Secure payments and financial ledger | 🟡 | Funds move only through the on-chain vault with solvency checked on every trade; no fiat rails, no off-chain books or reconciliation. |
| Independent security audits | ❌ | Internal review only ([security.md](security.md)). |
| Risk management and admin tools | 🟡 | On-chain exposure cap per outcome, worst-case solvency check, bounded price moves, keeper hedging. No admin dashboard or manual pause. No limits per user, by design: every bet is capped by the pool's own rules, the same for every wallet ([proof.md](proof.md)). |
| Regulatory integrations | ❌ | None (geofencing, reporting, data retention). |
| Operational and customer support procedures | ❌ | Feedback form on GitHub only; no runbooks, on-call or support. |
