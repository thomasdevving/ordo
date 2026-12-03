import { useState } from "react";
import type { ComboLink, OutcomeSet } from "@predictorial/sdk";
import { parseComboLink, shareLinks } from "../sim/combo";
import type { Sim } from "../sim/engine";

interface Props {
  sim: Sim;
  set: OutcomeSet | null;
  stake: number | null;
  onImport: (link: ComboLink) => string | null;
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function SharePanel({ sim, set, stake, onImport }: Props) {
  const [copied, setCopied] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const usable = set && !set.isEmpty() && !sim.cluster.valid.andNot(set).isEmpty();
  const links = usable ? shareLinks(sim.address, set, stake ?? undefined) : null;
  const widgetHref = links ? `widget.html?cluster=${sim.address}&set=${set!.toHex()}${stake ? `&amount=${Math.round(stake)}` : ""}` : null;

  const doCopy = async (key: string, text: string) => {
    setCopied((await copy(text)) ? key : null);
    window.setTimeout(() => setCopied(null), 1500);
  };

  const doImport = () => {
    try {
      const link = parseComboLink(paste);
      const err = onImport(link);
      setStatus(err ? { ok: false, text: err } : { ok: true, text: "Combo loaded into the slip." });
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : "Could not read that link." });
    }
  };

  return (
    <div className="share">
      {links ? (
        <>
          <LinkRow label="Blink" value={links.blink} copied={copied === "blink"} onCopy={() => doCopy("blink", links.blink)} />
          <LinkRow label="Action URL" value={links.action} copied={copied === "action"} onCopy={() => doCopy("action", links.action)} />
          {widgetHref && (
            <p className="small">
              <a href={widgetHref} target="_blank" rel="noreferrer">
                Open as embeddable widget
              </a>
            </p>
          )}
        </>
      ) : (
        <p className="muted">Build a combo to get a link anyone can open in a Blink-aware wallet or feed.</p>
      )}
      <div className="import">
        <label className="field">
          <span>Copy someone's combo</span>
          <input value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Paste a Blink or action URL" />
        </label>
        <button type="button" className="ghost" disabled={!paste.trim()} onClick={doImport}>
          Load
        </button>
      </div>
      {status && <p className={`hint ${status.ok ? "" : "warn"}`}>{status.text}</p>}
    </div>
  );
}

function LinkRow({ label, value, copied, onCopy }: { label: string; value: string; copied: boolean; onCopy: () => void }) {
  return (
    <div className="link-row">
      <span className="k">{label}</span>
      <code title={value}>{value}</code>
      <button type="button" className="ghost" onClick={onCopy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
