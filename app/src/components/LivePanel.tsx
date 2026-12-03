import { useState } from "react";
import { listClusters, simFromLive, type LiveCluster } from "../sim/live";
import type { Sim } from "../sim/engine";
import { shortAddr, usdc } from "../format";

interface Props {
  rpc: string;
  onRpc: (url: string) => void;
  onLoad: (sim: Sim) => void;
}

export function LivePanel({ rpc, onRpc: setRpc, onLoad }: Props) {
  const [rows, setRows] = useState<LiveCluster[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="live">
      <div className="import">
        <label className="field">
          <span>RPC URL</span>
          <input value={rpc} onChange={(e) => setRpc(e.target.value)} spellCheck={false} />
        </label>
        <button type="button" className="ghost" disabled={busy || !rpc} onClick={async () => setRows(await run(() => listClusters(rpc)))}>
          {busy ? "Loading…" : "Load clusters"}
        </button>
      </div>
      {error && <p className="hint warn">{error}</p>}
      {rows && rows.length === 0 && <p className="muted">No clusters found on this RPC.</p>}
      {rows && rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Cluster</th>
              <th className="num">Legs</th>
              <th>Status</th>
              <th className="num">Cash</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.address}>
                <td>
                  <code>{shortAddr(r.address)}</code>
                </td>
                <td className="num">{r.cluster.numLegs}</td>
                <td>{r.cluster.statusName}</td>
                <td className="num">{usdc(r.cluster.cash)}</td>
                <td className="num">
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy}
                    onClick={async () => {
                      const sim = await run(() => simFromLive(rpc, r.address, r.cluster));
                      if (sim) onLoad(sim);
                    }}
                  >
                    Open
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">Live mode reads cluster accounts from the RPC. The combo slip still trades a local copy for what-ifs; the Onchain card signs real transactions with your wallet.</p>
    </div>
  );
}
