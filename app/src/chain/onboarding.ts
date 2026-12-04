import { useEffect, useRef } from "react";
import { useFaucet } from "./faucet";
import { useDevnetAccount, useUsdcBalance } from "./useTx";

/** Enough test USDC to place a first bet. */
export const STARTER_BALANCE = 5_000_000n;

export type OnboardingStep = "connect" | "wrong-chain" | "checking" | "funding" | "funded" | "ready" | "empty" | "faucet-error";

const today = () => new Date().toISOString().slice(0, 10);
const claimKey = (address: string) => `predictorial:faucet:${address}`;
function claimedToday(address: string): boolean {
  try {
    return localStorage.getItem(claimKey(address)) === today();
  } catch {
    return false;
  }
}
function markClaimed(address: string) {
  try {
    localStorage.setItem(claimKey(address), today());
  } catch {
    // Private mode: the faucet's own daily limit still applies.
  }
}

/**
 * First-run flow: connecting a wallet that holds no test USDC claims from the
 * faucet straight away, then calls `onFunded` once so the app can put a
 * starter combo in the slip. Connecting is the only thing a new user does.
 */
export function useOnboarding(onFunded: () => void) {
  const { account, wrongChain } = useDevnetAccount();
  const { balance, checked } = useUsdcBalance(account?.address);
  const faucet = useFaucet();
  const asked = useRef<string | null>(null);
  const funded = useRef<string | null>(null);
  const address = account?.address ?? null;
  const read = !!address && checked === address;
  const low = balance === null || balance < STARTER_BALANCE;

  useEffect(() => {
    if (!address || !read || !low || asked.current === address || claimedToday(address)) return;
    asked.current = address;
    markClaimed(address);
    void faucet.claim(address);
  }, [address, read, low]);

  // Once a claim we made lands, hand over to the slip exactly once per wallet.
  useEffect(() => {
    if (!address || asked.current !== address || funded.current === address) return;
    if (faucet.status === "done" && balance !== null && balance >= STARTER_BALANCE) {
      funded.current = address;
      onFunded();
    }
  }, [address, faucet.status, balance, onFunded]);

  let step: OnboardingStep;
  if (wrongChain) step = "wrong-chain";
  else if (!address) step = "connect";
  else if (!read) step = "checking";
  else if (faucet.status === "error") step = "faucet-error";
  else if (faucet.status === "sending" || (faucet.status === "done" && low)) step = "funding";
  else if (faucet.status === "done") step = "funded";
  else if (low) step = asked.current === address ? "funding" : "empty";
  else step = "ready";

  return { step, address, balance, faucet };
}
