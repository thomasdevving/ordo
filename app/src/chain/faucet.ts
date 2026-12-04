import { useState } from "react";
import { FAUCET_URL } from "../config";
import { chainChanged } from "./useTx";

export type FaucetState = { status: "idle" | "sending" | "done" | "error"; message: string | null };

/** Ask the devnet faucet for test USDC (and a little SOL for fees). */
export function useFaucet() {
  const [state, setState] = useState<FaucetState>({ status: "idle", message: null });
  const claim = async (address: string) => {
    if (!FAUCET_URL) {
      setState({ status: "error", message: "The test USDC faucet isn't switched on for this site yet." });
      return;
    }
    setState({ status: "sending", message: null });
    try {
      const res = await fetch(`${FAUCET_URL}/faucet`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) throw new Error(body.error ?? "The faucet is offline right now. Try again later.");
      setState({ status: "done", message: body.message ?? "Test USDC is on its way." });
      chainChanged();
      // Devnet can lag a few seconds behind the faucet's confirmation.
      window.setTimeout(chainChanged, 4000);
      window.setTimeout(chainChanged, 10000);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setState({ status: "error", message: /fetch/i.test(m) ? "The faucet is offline right now. Try again later." : m });
    }
  };
  return { ...state, claim, clear: () => setState({ status: "idle", message: null }) };
}
