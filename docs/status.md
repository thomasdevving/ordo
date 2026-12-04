# Scope and status

What Ordo is today, what it is not, and how far it is from a real-money
launch. Last checked 4 December 2026.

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
  that table plus what trading has added. In play, the keeper re-fits the table
  to Kalshi's live prices every few seconds and pauses betting on jumps.
- **Settlement:**
  - Game legs settle from Kalshi's result, proposed by the relayer key onto a
    devnet mirror of a DFlow ledger. Anyone can finalize after a 30-minute
    window in which the program's upgrade authority can strike a wrong
    proposal. This trusts the operator; see [security.md](security.md).
  - The NFL title race settles from real mainnet DFlow ledgers, copied by the
    relayer.
  - Crypto legs settle from the first Pyth price update after the settle
    time, checked on-chain, so nobody can choose the price. Someone still has
    to post that update within 15 minutes; the relayer doesn't do this yet, so
    without it the crypto pool voids and refunds (it settles 1 January 2027).
- **Liquidity:** every pool is funded by the operator's services key. The
  program lets anyone deposit while a pool is funding, but in practice the
  operator is the only LP.
- **Hedging:** when one outcome's payout reaches 60% of a vault's cash, the
  keeper buys single-pick YES/NO tokens for it. On devnet the tokens come from
  a stand-in exchange in the ledger-mirror program, quoted at Kalshi's price
  plus 1.5¢ and fully collateralised by the operator. On mainnet this would be
  DFlow's tokenized Kalshi markets; that integration is not built.
- **Security:** internal review of both programs, the services and the app
  on 4 December 2026; every finding is fixed or listed as a known limitation
  in [security.md](security.md). No external audit.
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
| Market rules and risk disclosures | 🟡 | "How it works" page and a devnet/test-money notice in the header and footer. No per-market rules page (settlement source, void rules, timing) and no risk disclosure text. |

### Phase 2: platform maturity

| Item | Status | Notes |
|---|---|---|
| Real-time sports data | 🟡 | Kalshi prices refresh every few seconds in play. No live scores, clock or play-by-play. |
| Historical odds charts | ❌ | The indexer keeps every trade, but nothing charts prices over time. |
| Player and team statistics | ❌ | Team badges and names only. |
| Favorites and search | 🟡 | Search works; no favourites. |
| Portfolio analytics | 🟡 | Public profile: return on settled bets, won/lost, open value. No charts or breakdown by sport. |
| Mobile optimization | 🟡 | Responsive layout; not a native or installable app; not tested on devices. |
| Transaction history | ✅ | Every bet links to its transactions on Solana Explorer, in My bets and on profiles. |
| Settlement verification | 🟡 | Results are on-chain and every step has a transaction, but the app doesn't show which ledger or proposal a pool settled from. |

### Phase 3: real-money launch readiness

| Item | Status | Notes |
|---|---|---|
| Applicable licences and legal review | ❌ | None. Real-money sports betting or event contracts need a licence or a regulated partner in every market. |
| Age verification, KYC and AML | ❌ | None; any wallet can bet on devnet. |
| Responsible gambling controls | ❌ | No limits, self-exclusion or cool-off. |
| Secure payments and financial ledger | 🟡 | Funds move only through the on-chain vault with solvency checked on every trade; no fiat rails, no off-chain books or reconciliation. |
| Independent security audits | ❌ | Internal review only ([security.md](security.md)). |
| Risk management and admin tools | 🟡 | On-chain exposure cap per outcome, worst-case solvency check, bounded price moves, keeper hedging. No admin dashboard, manual pause, or limits per user. |
| Regulatory integrations | ❌ | None (geofencing, reporting, data retention). |
| Operational and customer support procedures | ❌ | Feedback form on GitHub only; no runbooks, on-call or support. |
