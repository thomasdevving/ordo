import { useCallback, type ReactNode } from "react";
import { useSignMessage } from "@solana/react";
import type { UiWalletAccount } from "@wallet-standard/react";
import type { SignText } from "../data/social";

/** Whether the wallet can sign a plain message (names and groups need it; bets don't). */
export const canSignText = (account: UiWalletAccount) => account.features.includes("solana:signMessage");

function WithSigner({ account, children }: { account: UiWalletAccount; children: (sign: SignText) => ReactNode }) {
  const signMessage = useSignMessage(account);
  const sign = useCallback<SignText>(async (text) => (await signMessage({ message: new TextEncoder().encode(text) })).signature, [signMessage]);
  return <>{children(sign)}</>;
}

/**
 * Hands `children` a message signer for the account. @solana/react throws on
 * wallets without signMessage, so those get `fallback` instead.
 */
export function Signer({ account, children, fallback = null }: { account: UiWalletAccount; children: (sign: SignText) => ReactNode; fallback?: ReactNode }) {
  if (!canSignText(account)) return <>{fallback}</>;
  return <WithSigner account={account}>{children}</WithSigner>;
}

/** A wallet's refusal reads better than its error class. */
export function signError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return /reject|denied|cancel/i.test(msg) ? "You cancelled the signature in your wallet." : msg;
}
