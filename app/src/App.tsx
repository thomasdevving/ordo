import { useMemo, useState, type ReactNode } from "react";
import type { ComboLink, OutcomeSet, Quote } from "@predictorial/sdk";
import { ComboSlip } from "./components/ComboSlip";
import { ClockBar, SettlePanel } from "./components/Controls";
import { HeatMap } from "./components/HeatMap";
import { LegPicker } from "./components/LegPicker";
import { LivePanel } from "./components/LivePanel";
import { OnchainPanel } from "./components/OnchainPanel";
import { WalletButton } from "./components/WalletButton";
import { DEFAULT_RPC, simFromLive } from "./sim/live";
import { LpPanel } from "./components/LpPanel";
import { Positions } from "./components/Positions";
import { SharePanel } from "./components/SharePanel";
import { Solvency } from "./components/Solvency";
import { emptySelection, hasPicks, selectionForState, selectionFromSet, selectionLabel, selectionSet, type Selection } from "./sim/combo";
import { createDemoSim } from "./sim/demo";
import { applyQuote, cashOut, crowdFlow, marginals, setClock, settle, walletOf, YOU, type Sim } from "./sim/engine";
import { parseUsdc, shares, shortAddr, usdc } from "./format";

type Mode = "sim" | "live";

export function Card({ title, aside, children, className }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className ?? ""}`}>
      <header className="card-head">
        <h2>{title}</h2>
        {aside && <div className="card-aside">{aside}</div>}
      </header>
      {children}
    </section>
  );
}

export function App() {
  const [mode, setMode] = useState<Mode>("sim");
  const [origin, setOrigin] = useState<Sim>(() => createDemoSim());
  const [sim, setSim] = useState<Sim>(origin);
  const [selection, setSelection] = useState<Selection>(() => ({ picks: ["yes", "yes", null, null] }));
  const [stake, setStake] = useState("25");
  const [message, setMessage] = useState<string | null>(null);
  const [rpcUrl, setRpcUrl] = useState(DEFAULT_RPC);

  const c = sim.cluster;
  const legPrices = useMemo(() => marginals(sim), [sim]);
  const set: OutcomeSet | null = hasPicks(selection) ? selectionSet(selection, c.numLegs, c.valid) : null;
  const stakeNum = parseUsdc(stake);

  const load = (next: Sim) => {
    setOrigin(next);
    setSim(next);
    setSelection(emptySelection(next.cluster.numLegs));
    setMessage(null);
  };

  /** Reload the open cluster from the chain after a confirmed transaction, keeping the selection. */
  const refreshLive = async () => {
    if (sim.source !== "live") return;
    try {
      const next = await simFromLive(rpcUrl, sim.address);
      setOrigin(next);
      setSim(next);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const buy = (q: Quote) => {
    if (!set) return;
    const r = applyQuote(sim, YOU, set, "buy", q);
    if (r.ok) {
      setSim(r.sim);
      setMessage(`Bought ${shares(q.shares)} shares of ${selectionLabel(selection, sim.legs, set, c.valid)} for ${usdc(q.total)} USDC.`);
    } else setMessage(r.reason);
  };

  const sellAll = (s: OutcomeSet) => {
    const r = cashOut(sim, YOU, s);
    if (r.ok) {
      setSim(r.sim);
      setMessage(`Sold ${shares(-r.quote.shares)} shares for ${usdc(r.quote.total)} USDC.`);
    } else setMessage(r.reason);
  };

  const importLink = (link: ComboLink): string | null => {
    if (link.cluster !== sim.address) return `That link is for cluster ${shortAddr(link.cluster)}; this page shows ${shortAddr(sim.address)}.`;
    setSelection(selectionFromSet(link.set, c.numLegs, c.valid));
    if (link.amount) setStake(String(link.amount));
    return null;
  };

  const wallet = walletOf(sim, YOU) ?? 0n;

  return (
    <>
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>
            ◆
          </span>
          Predictorial
        </div>
        <div className="seg" role="tablist" aria-label="Data source">
          <button type="button" role="tab" aria-selected={mode === "sim"} className={mode === "sim" ? "on" : ""} onClick={() => {
            setMode("sim");
            if (sim.source !== "sim") load(createDemoSim());
          }}>
            Simulation
          </button>
          <button type="button" role="tab" aria-selected={mode === "live"} className={mode === "live" ? "on" : ""} onClick={() => setMode("live")}>
            Live
          </button>
        </div>
        <div className="top-wallet">
          <span className="muted">Demo wallet</span> <b>{usdc(wallet)}</b> <span className="muted">USDC</span>
        </div>
        <WalletButton />
      </header>

      <main className="page">
        {mode === "live" && (
          <Card title="Live clusters">
            <LivePanel rpc={rpcUrl} onRpc={setRpcUrl} onLoad={load} />
          </Card>
        )}

        <section className="card match">
          <div className="match-head">
            <div>
              <h1>{sim.title}</h1>
              <div className="muted">{sim.subtitle}</div>
            </div>
            <div className="match-meta">
              <span className={`status ${sim.settlement ? "settled" : c.status === 1 ? "open" : ""}`}>{sim.settlement ? "settled" : c.statusName}</span>
              <span className="muted small">
                {c.numLegs} legs · {c.valid.count()} of {c.numStates} outcomes possible
              </span>
            </div>
          </div>
          <ClockBar
            sim={sim}
            onClock={(now) => setSim(setClock(sim, now))}
            onCrowd={(n) => setSim(crowdFlow(sim, n))}
            onReset={() => load(origin.source === "sim" ? createDemoSim(origin.lpDeposit) : origin)}
          />
        </section>

        <div className="cols">
          <div className="col">
            <Card title="Market board" aside={<span className="muted small">single legs · Yes price</span>}>
              <LegPicker legs={sim.legs} marginals={legPrices} selection={selection} onChange={setSelection} showTickers />
            </Card>
            <Card title="Make it a combo">
              <ComboSlip
                sim={sim}
                selection={selection}
                onSelection={setSelection}
                stake={stake}
                onStake={setStake}
                onBuy={buy}
                message={message}
              />
            </Card>
            {mode === "live" && sim.source === "live" && (
              <Card title="Onchain" aside={<span className="muted small">signed by your wallet</span>}>
                <OnchainPanel
                  rpcUrl={rpcUrl}
                  clusterAddress={sim.address}
                  set={set}
                  comboLabel={set ? selectionLabel(selection, sim.legs, set, c.valid) : ""}
                  stake={stakeNum}
                  legNames={sim.legs.map((l) => l.name)}
                  onConfirmed={() => void refreshLive()}
                />
              </Card>
            )}
            <Card title="Share">
              <SharePanel sim={sim} set={set} stake={stakeNum !== null ? Number(stakeNum) / 1e6 : null} onImport={importLink} />
            </Card>
          </div>
          <div className="col">
            <Card title="Outcome map" aside={<span className="muted small">{c.numStates} joint outcomes</span>}>
              <HeatMap sim={sim} selected={set} onPick={(w) => setSelection(selectionForState(w, c.numLegs))} />
            </Card>
            <Card title="Your positions">
              <Positions sim={sim} onCashOut={sellAll} />
            </Card>
            <Card title="Resolve">
              <SettlePanel key={sim.address + String(sim.settlement?.state ?? "")} sim={sim} onSettle={(w) => setSim(settle(sim, w))} />
            </Card>
          </div>
        </div>

        <div className="cols">
          <Card title="Vault solvency">
            <Solvency sim={sim} />
          </Card>
          <Card title="Liquidity providers">
            <LpPanel sim={sim} onRestart={sim.source === "sim" ? (d) => load(createDemoSim(d)) : undefined} />
          </Card>
        </div>
      </main>
      <footer className="foot muted small">
        Quotes use the SDK's mirror of the onchain fill: LMSR cost, 2.5% + size fee capped at 10%, exposure surcharge, 25% of depth per trade and a 35% exposure cap.
      </footer>
    </>
  );
}
