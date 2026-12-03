import { readFileSync } from "node:fs";
import {
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { ix } from "@predictorial/sdk";

export interface Env {
  rpcUrl: string;
  wsUrl: string;
}

export function readEnv(): Env {
  const rpcUrl = process.env.RPC_URL ?? "http://127.0.0.1:8899";
  const wsUrl = process.env.WS_URL ?? rpcUrl.replace(/^http/, "ws").replace(/:8899\b/, ":8900");
  return { rpcUrl, wsUrl };
}

export function connect(env: Env = readEnv()) {
  const rpc = createSolanaRpc(env.rpcUrl);
  const subs = createSolanaRpcSubscriptions(env.wsUrl);
  return { rpc, subs };
}

export type Connection = ReturnType<typeof connect>;

/** Loads a Solana CLI keypair file (JSON array of 64 bytes). */
export async function loadSigner(path: string): Promise<KeyPairSigner> {
  const bytes = Uint8Array.from(JSON.parse(readFileSync(path.replace(/^~/, process.env.HOME ?? "~"), "utf8")));
  return createKeyPairSignerFromBytes(bytes);
}

export async function send(conn: Connection, payer: KeyPairSigner, instructions: Instruction[], computeUnits?: number): Promise<string> {
  const { value: blockhash } = await conn.rpc.getLatestBlockhash().send();
  const all = computeUnits ? [ix.setComputeUnitLimit(computeUnits), ...instructions] : instructions;
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(all, m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  const confirm = sendAndConfirmTransactionFactory({ rpc: conn.rpc as never, rpcSubscriptions: conn.subs as never });
  await confirm(signed as never, { commitment: "confirmed" });
  return getSignatureFromTransaction(signed);
}

export function log(scope: string, msg: string, extra?: Record<string, unknown>) {
  const line = { t: new Date().toISOString(), scope, msg, ...extra };
  console.log(JSON.stringify(line, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `tick` every `ms`, logging failures instead of dying. */
export async function every(ms: number, scope: string, tick: () => Promise<void>, once = false) {
  for (;;) {
    try {
      await tick();
    } catch (e) {
      log(scope, "tick failed", { error: String(e instanceof Error ? e.message : e) });
    }
    if (once) return;
    await sleep(ms);
  }
}

export function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  return process.env[name.toUpperCase().replace(/-/g, "_")] ?? fallback;
}

export const flag = (name: string) => process.argv.includes(`--${name}`);
