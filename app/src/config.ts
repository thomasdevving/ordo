/** Where the app reads markets, sends transactions and asks for test USDC. Override with VITE_* at build time. */
const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

export const INDEXER_URL = (env.VITE_INDEXER_URL ?? "https://indexer-production-f71773af.up.railway.app").replace(/\/$/, "");
export const RPC_URL = env.VITE_RPC_URL ?? "https://api.devnet.solana.com";
/** POST {address} → test USDC. Empty when no faucet is deployed. */
export const FAUCET_URL = (env.VITE_FAUCET_URL ?? "").replace(/\/$/, "");
/** Beta USDC on devnet (6 decimals). */
export const USDC_MINT = env.VITE_USDC_MINT ?? "6w9qAX6stRSris9znvsyfSsCxM6iWvtzcCyZqgiiyckU";
/** Solana Actions server that turns a shared combo into a Blink. */
export const BLINKS_URL = (env.VITE_BLINKS_URL ?? "https://blinks-production-1a751929.up.railway.app").replace(/\/$/, "");
