/** Rules that hold for every pool, and the risks of using Ordo, in plain words. */
const RISKS: { t: string; d: string }[] = [
  {
    t: "This is a test, with test money",
    d: "Ordo runs on Solana devnet with free test USDC that has no value. Nothing here is an offer to gamble for real money, and test balances can disappear if devnet is reset.",
  },
  {
    t: "You can lose your whole stake",
    d: "A combo pays only if every pick in it lands; one wrong pick and the stake is gone. The more picks, the less likely the combo is to win, however good the price looks.",
  },
  {
    t: "Prices move, and cash-out can be far below your stake",
    d: "Prices follow Kalshi and the bets other people place. The price you see can change before your transaction lands (your slippage limit refuses a bad fill). Selling a bet back gets the current price minus the fee, which can be much less than you paid.",
  },
  {
    t: "You are trusting the operator",
    d: "Ordo's keeper posts the prices and its relayer proposes game results from Kalshi. A wrong result can be struck within 30 minutes, but only by Ordo's own upgrade key, which can also replace the programs. The security review lists every trust assumption.",
  },
  {
    t: "The code has not been audited",
    d: "The programs had an internal security review, not an external audit, and there is no bug bounty. A bug could lock or lose funds in a pool.",
  },
  {
    t: "Results can be late, and pools can void",
    d: "A pool settles only when every pick has a final result. If a pick ends with no clean result, or none arrives within 14 days of kickoff, the pool voids and refunds net stakes; fees are not refunded.",
  },
  {
    t: "Live scores and stats are for information only",
    d: "Scores, plays and statistics come from ESPN's public feed and can be late or wrong. Bets settle on the official result through the result ledgers, never on what the page showed.",
  },
  {
    t: "Your wallet, your keys",
    d: "Bets are Solana transactions signed in your own wallet. They can't be reversed, and nobody at Ordo can recover a lost key or move a bet for you.",
  },
];

const HELP: { name: string; where: string; url: string }[] = [
  { name: "Loket Kansspel", where: "Netherlands", url: "https://www.loketkansspel.nl" },
  { name: "BeGambleAware", where: "United Kingdom", url: "https://www.begambleaware.org" },
  { name: "National Council on Problem Gambling", where: "United States", url: "https://www.ncpgambling.org" },
];

export function Risks() {
  return (
    <div className="how risks">
      <h1 className="page-title">Rules and risks</h1>
      <p className="lede">
        Every pool follows the same rules: it closes at kickoff (or when live betting ends), each pick settles as its Kalshi market does, a combo pays $1 a share only if every pick lands, and a pool that can't be settled refunds net stakes. Each game page lists its own picks, sources, fees and limits under <b>Rules for this pool</b>.
      </p>
      <h2 className="section-title">Before you bet</h2>
      <ol className="steps">
        {RISKS.map((r, i) => (
          <li key={r.t}>
            <span className="step-n" aria-hidden>
              {i + 1}
            </span>
            <div>
              <h2>{r.t}</h2>
              <p>{r.d}</p>
            </div>
          </li>
        ))}
      </ol>
      <section className="panel">
        <h3>The same limits for everyone</h3>
        <p className="fine">
          Ordo never limits anyone for winning. The program keeps no record of who wins, so it can't. Two pool rules cap every bet, the same for every wallet: one bet can move the price by at most a quarter of the pool's depth, and the pool may owe at most 35% of its cash on any one outcome. Your bet slip shows the largest bet the pool takes right now. Deeper pools take bigger bets. <a href="#/proof">See the evidence</a>.
        </p>
      </section>
      <section className="panel">
        <h3>Keep it a game</h3>
        <p className="fine">Decide what you're willing to lose before you start, don't chase losses, and stop if it stops being fun. If betting is causing you trouble, free and confidential help is available:</p>
        <ul className="help-list">
          {HELP.map((h) => (
            <li key={h.name}>
              <a href={h.url} target="_blank" rel="noreferrer">
                {h.name}
              </a>{" "}
              <span className="muted">{h.where}</span>
            </li>
          ))}
        </ul>
      </section>
      <p className="fine">
        The full list of trust assumptions and known gaps is in the{" "}
        <a href="https://github.com/thomasdevving/ordo/blob/main/docs/security.md" target="_blank" rel="noreferrer">
          security review
        </a>
        .
      </p>
    </div>
  );
}
