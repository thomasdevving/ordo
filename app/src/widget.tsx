/**
 * Embeddable combo builder. Query params:
 *   set     64-char hex outcome set to preload
 *   amount  suggested stake in USDC
 *   cluster cluster address (required with rpc)
 *   rpc     RPC URL; when set, the cluster is read live
 *   ref     partner wallet; trades are quoted with the integrator fee share
 */
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { OutcomeSet, type Quote } from "@predictorial/sdk";
import { ComboSlip } from "./components/ComboSlip";
import { LegPicker } from "./components/LegPicker";
import { emptySelection, hasPicks, selectionFromSet, selectionSet, shareLinks, type Selection } from "./sim/combo";
import { createDemoSim } from "./sim/demo";
import { applyQuote, marginals, YOU, type Address, type Sim } from "./sim/engine";
import { simFromLive } from "./sim/live";
import { parseUsdc, shares, usdc } from "./format";
import "./styles.css";

const params = new URLSearchParams(window.location.search);

function initialSelection(sim: Sim): Selection {
  const hex = params.get("set");
  if (hex && /^[0-9a-fA-F]{64}$/.test(hex)) return selectionFromSet(OutcomeSet.fromHex(hex), sim.cluster.numLegs, sim.cluster.valid);
  return emptySelection(sim.cluster.numLegs);
}

function Widget() {
  const [sim, setSim] = useState<Sim | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [stake, setStake] = useState(params.get("amount") ?? "10");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const integrator = !!params.get("ref");

  useEffect(() => {
    const rpc = params.get("rpc");
    const cluster = params.get("cluster") as Address | null;
    const ready = (s: Sim) => {
      setSim(s);
      setSelection(initialSelection(s));
    };
    if (rpc && cluster) {
      simFromLive(rpc, cluster)
        .then(ready)
        .catch((e) => {
          setError(`Could not load the live cluster (${e instanceof Error ? e.message : e}); showing the demo market.`);
          ready(createDemoSim());
        });
    } else {
      const demo = createDemoSim();
      if (cluster && cluster !== demo.address) setError("Unknown cluster without an RPC URL; showing the demo market.");
      ready(demo);
    }
  }, []);

  const legPrices = useMemo(() => (sim ? marginals(sim) : []), [sim]);

  useEffect(() => {
    const post = () => window.parent?.postMessage({ type: "predictorial:height", height: document.body.scrollHeight }, "*");
    post();
    const ro = new ResizeObserver(post);
    ro.observe(document.body);
    return () => ro.disconnect();
  }, []);

  if (!sim || !selection) return <div className="widget-shell muted">Loading…</div>;

  const set = hasPicks(selection) ? selectionSet(selection, sim.cluster.numLegs, sim.cluster.valid) : null;
  const amount = parseUsdc(stake);
  const links = set && !set.isEmpty() && !sim.cluster.valid.andNot(set).isEmpty() ? shareLinks(sim.address, set, amount ? Number(amount) / 1e6 : undefined, (params.get("ref") as Address | null) ?? undefined) : null;

  const buy = (q: Quote) => {
    if (!set) return;
    const r = applyQuote(sim, YOU, set, "buy", q);
    if (r.ok) {
      setSim(r.sim);
      setMessage(`Bought ${shares(q.shares)} shares for ${usdc(q.total)} USDC (demo wallet).`);
    } else setMessage(r.reason);
  };

  return (
    <div className="widget-shell">
      <div className="widget-head">
        <div>
          <div className="eyebrow">Build a combo</div>
          <div className="widget-title">{sim.title}</div>
        </div>
        {links && (
          <a className="ghost button" href={links.blink} target="_blank" rel="noreferrer">
            Open in wallet
          </a>
        )}
      </div>
      {error && <p className="hint warn">{error}</p>}
      <LegPicker legs={sim.legs} marginals={legPrices} selection={selection} onChange={setSelection} />
      <ComboSlip
        sim={sim}
        selection={selection}
        onSelection={setSelection}
        stake={stake}
        onStake={setStake}
        onBuy={buy}
        integrator={integrator}
        message={message}
      />
      <div className="widget-foot muted small">Prices from the Predictorial combo AMM</div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Widget />
  </StrictMode>,
);
