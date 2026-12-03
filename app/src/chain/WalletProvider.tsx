/**
 * Wallet Standard connection for the app.
 *
 * Discovery comes from @wallet-standard/react; @solana/react keeps the selected
 * account and turns it into a kit TransactionSendingSigner (see OnchainPanel).
 * Only wallets that can sign and send Solana transactions are offered.
 */
import type { ReactNode } from "react";
import { SelectedWalletAccountContextProvider } from "@solana/react";
import { SolanaSignAndSendTransaction } from "@solana/wallet-standard-features";
import type { UiWallet } from "@wallet-standard/react";

const STORAGE_KEY = "predictorial:wallet-account";

// Storage can be unavailable (private windows, blocked site data); never let that break the app.
const stateSync = {
  getSelectedWallet: (): string | null => {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  },
  storeSelectedWallet: (key: string) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, key);
    } catch {
      /* not persisted */
    }
  },
  deleteSelectedWallet: () => {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* nothing to delete */
    }
  },
};

export function supportsSolana(wallet: UiWallet): boolean {
  return wallet.chains.some((c) => c.startsWith("solana:")) && wallet.features.includes(SolanaSignAndSendTransaction);
}

export function WalletProvider({ children }: { children: ReactNode }) {
  return (
    <SelectedWalletAccountContextProvider filterWallets={supportsSolana} stateSync={stateSync}>
      {children}
    </SelectedWalletAccountContextProvider>
  );
}
