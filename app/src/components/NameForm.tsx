import { useState } from "react";
import type { UiWalletAccount } from "@wallet-standard/react";
import { NAME_RULE, rememberName, saveName, type SignText } from "../data/social";
import { signError, Signer } from "./Sign";

interface Props {
  account: UiWalletAccount;
  current?: string | null;
  onDone: (name: string | null) => void;
  /** Label of the button that closes the form without saving. */
  cancel: string;
}

/** Choose or change a username: the wallet signs a short message, nothing goes onchain. */
export function NameForm(props: Props) {
  return (
    <Signer account={props.account} fallback={<NoSign onDone={props.onDone} cancel={props.cancel} />}>
      {(sign) => <Form {...props} sign={sign} />}
    </Signer>
  );
}

function NoSign({ onDone, cancel }: { onDone: (n: null) => void; cancel: string }) {
  return (
    <div className="name-form">
      <p className="note">This wallet can't sign messages, so it can't set a username. Your bets still show under your wallet address.</p>
      <button type="button" className="btn ghost" onClick={() => onDone(null)}>
        {cancel}
      </button>
    </div>
  );
}

function Form({ account, current, onDone, cancel, sign }: Props & { sign: SignText }) {
  const [name, setName] = useState(current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const valid = NAME_RULE.test(trimmed);

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      const r = await saveName(account.address, trimmed, sign);
      rememberName(account.address, r.name);
      onDone(r.name);
    } catch (e) {
      setError(signError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="name-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="name-input">
        <span>Username</span>
        <input
          autoFocus
          value={name}
          maxLength={20}
          autoComplete="off"
          spellCheck={false}
          placeholder="e.g. sunday_parlays"
          onChange={(e) => setName(e.target.value)}
          aria-describedby="name-help"
          aria-invalid={trimmed.length > 0 && !valid}
        />
      </label>
      <p id="name-help" className={`fine ${trimmed.length > 0 && !valid ? "warn" : ""}`}>
        3 to 20 letters, numbers or underscores.
      </p>
      {error && <p className="note warn">{error}</p>}
      <div className="name-actions">
        <button type="submit" className="btn primary" disabled={!valid || busy || trimmed === current}>
          {busy ? "Check your wallet…" : "Save name"}
        </button>
        <button type="button" className="btn ghost" onClick={() => onDone(null)} disabled={busy}>
          {cancel}
        </button>
      </div>
    </form>
  );
}
