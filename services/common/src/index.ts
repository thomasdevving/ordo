import { readFileSync } from "node:fs";
import {
  appendTransactionMessageInstructions,
  createDefaultRpcTransport,
  createKeyPairSignerFromBytes,
  createSolanaRpcFromTransport,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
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

/**
 * HTTP transport for shared public RPCs: spaces requests out (RPC_MIN_GAP_MS,
 * default 120 ms) and retries rate limits and 5xx errors with backoff, so a
 * burst of transactions slows down instead of failing.
 */
export function politeTransport(url: string, minGapMs = Number(process.env.RPC_MIN_GAP_MS ?? 120), tries = 7) {
  const base = createDefaultRpcTransport({ url });
  let next = 0;
  const transport: typeof base = async (config) => {
    for (let attempt = 0; ; attempt++) {
      const now = Date.now();
      const at = Math.max(now, next);
      next = at + minGapMs;
      if (at > now) await sleep(at - now);
      try {
        return await base(config);
      } catch (e) {
        const text = String((e as { context?: { statusCode?: number } })?.context?.statusCode ?? e);
        const retryable = /429|Too Many|50[234]|ECONNRESET|fetch failed/.test(text);
        if (!retryable || attempt + 1 >= tries) throw e;
        await sleep(Math.min(30_000, 1_000 * 2 ** attempt) + Math.random() * 250);
      }
    }
  };
  return transport;
}

export function connect(env: Env = readEnv()) {
  const rpc = createSolanaRpcFromTransport(politeTransport(env.rpcUrl));
  const subs = createSolanaRpcSubscriptions(env.wsUrl);
  return { rpc, subs };
}

export type Connection = ReturnType<typeof connect>;

/** Loads a Solana CLI keypair file (JSON array of 64 bytes). */
export async function loadSigner(path: string): Promise<KeyPairSigner> {
  const bytes = Uint8Array.from(JSON.parse(readFileSync(path.replace(/^~/, process.env.HOME ?? "~"), "utf8")));
  return createKeyPairSignerFromBytes(bytes);
}

/**
 * Signs, sends and waits for "confirmed" over plain HTTP: polls the signature
 * status until it lands, fails, or its blockhash expires. No WebSocket, which
 * public devnet drops often.
 */
export async function send(conn: Connection, payer: KeyPairSigner, instructions: Instruction[], computeUnits?: number): Promise<string> {
  const { value: blockhash } = await conn.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const all = computeUnits ? [ix.setComputeUnitLimit(computeUnits), ...instructions] : instructions;
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(all, m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  const signature = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);
  await conn.rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; ; i++) {
    const { value } = await conn.rpc.getSignatureStatuses([signature]).send();
    const status = value[0];
    if (status?.err) throw new Error(`transaction ${signature} failed: ${JSON.stringify(status.err, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return signature;
    if (i % 5 === 4) {
      const height = await conn.rpc.getBlockHeight({ commitment: "confirmed" }).send();
      if (height > blockhash.lastValidBlockHeight) throw new Error(`transaction ${signature} expired before confirmation`);
      // Re-broadcast in case the first copy was dropped; same signature, so it cannot land twice.
      await conn.rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: true }).send().catch(() => undefined);
    }
    await sleep(1_000);
  }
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
