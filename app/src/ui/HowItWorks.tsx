import { HeatMap } from "../components/HeatMap";
import { LpPanel } from "../components/LpPanel";
import { Solvency } from "../components/Solvency";
import { selectionForState, selectionSet, type Selection } from "../sim/combo";
import type { Sim } from "../sim/engine";

interface Props {
  sim: Sim;
  selection: Selection;
  onSelection: (s: Selection) => void;
  onRestart: (deposit: bigint) => void;
}

const STEPS = [
  {
    t: "One pool per game",
    d: "Each pool holds up to eight yes/no picks on one game or one title race, all taken from Kalshi markets. Every way those picks can land together is one outcome; a game with four picks has sixteen.",
  },
  {
    t: "One price table",
    d: "The pool keeps a price for every outcome, starting from Kalshi's own winner, spread and total lines. Outcomes that can't happen (both teams winning) are priced at zero.",
  },
  {
    t: "A combo is a set of outcomes",
    d: "“Nashville win + Over 5.5” is every outcome where both are true. Its price is the sum of those outcomes, so picks that move together cost what they are really worth instead of the product of their odds.",
  },
  {
    t: "One vault pays every bet",
    d: "Liquidity providers fund one USDC vault per pool. It only has to cover the single worst outcome, not every bet on its own, and every trade is checked against that before it fills.",
  },
  {
    t: "The vault hedges what piles up",
    d: "When bets crowd onto one outcome, the keeper buys single-pick tokens that pay $1 if that pick lands, at the market price plus a small spread. The program only accepts a hedge that shrinks the vault's worst case. On devnet the tokens come from a stand-in for DFlow's outcome markets.",
  },
  {
    t: "Settled from the results",
    d: "At kickoff the pool closes. After the game, anyone can settle it from the result ledgers on Solana; winners claim $1 a share, and a pool that can't be settled refunds everyone.",
  },
];

export function HowItWorks({ sim, selection, onSelection, onRestart }: Props) {
  const c = sim.cluster;
  const set = selectionSet(selection, c.numLegs, c.valid);
  return (
    <div className="how">
      <h1 className="page-title">How it works</h1>
      <ol className="steps">
        {STEPS.map((s, i) => (
          <li key={s.t}>
            <span className="step-n" aria-hidden>
              {i + 1}
            </span>
            <div>
              <h2>{s.t}</h2>
              <p>{s.d}</p>
            </div>
          </li>
        ))}
      </ol>

      <h2 className="section-title">Inside the practice game</h2>
      <p className="section-note">These views run on the practice game ({sim.title}), so bets you place in Practice show up here.</p>
      <div className="how-grid">
        <section className="panel">
          <h3>Outcome map</h3>
          <p className="fine">Every joint outcome and its price. Click one to bet on exactly that outcome.</p>
          <HeatMap sim={sim} selected={set} onPick={(w) => onSelection(selectionForState(w, c.numLegs))} />
        </section>
        <section className="panel">
          <h3>Vault solvency</h3>
          <p className="fine">What the vault owes on each outcome against the cash it holds.</p>
          <Solvency sim={sim} />
        </section>
        <section className="panel span">
          <h3>Liquidity providers</h3>
          <LpPanel sim={sim} onRestart={onRestart} />
        </section>
      </div>
      <p className="fine">
        Quotes use the SDK's exact mirror of the onchain fill: LMSR cost, a 2.5% fee plus a size fee of up to 6.25%, a surcharge of up to 5% near the exposure cap, at most 25% of depth per bet and a 35% exposure cap. Source:{" "}
        <a href="https://github.com/thomasdevving/ordo" target="_blank" rel="noreferrer">
          github.com/thomasdevving/ordo
        </a>
      </p>
    </div>
  );
}
