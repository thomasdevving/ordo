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
import { fetchRaw, ix, LEDGER, mirror, mirrorLedgerAddress, proposalAddress } from "@predictorial/sdk";
import type { Address } from "@solana/kit";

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

export type SettleStep = "proposed" | "waiting" | "finalized" | "settled" | "disputed";

/**
 * One step of settling a mirror: propose the result, then (on a later call,
 * once the challenge window has passed) finalize it. Safe to call every tick.
 * "disputed" means an open proposal says something else; the upgrade
 * authority has to challenge it before a new one can go in.
 */
export async function settleMirror(conn: Connection, relayer: KeyPairSigner, source: Address, result: "Y" | "N" | "S"): Promise<SettleStep> {
  const data = await fetchRaw(conn.rpc, await mirrorLedgerAddress(source));
  if (!data) throw new Error(`no mirror for ${source}`);
  if (data[LEDGER.settledFlagOffset] !== 0) return "settled";
  const raw = await fetchRaw(conn.rpc, await proposalAddress(source));
  if (!raw) {
    await send(conn, relayer, [await mirror.proposeResult(relayer, source, result)]);
    return "proposed";
  }
  const p = mirror.decodeProposal(raw);
  if (p.result !== result) return "disputed";
  // Small margin over the window: the cluster clock can trail wall time.
  if (Date.now() / 1000 < Number(p.proposedAt) + mirror.CHALLENGE_SECONDS + 10) return "waiting";
  await send(conn, relayer, [await mirror.finalizeResult(source, p.proposer)]);
  return "finalized";
}

/**
 * The caller's IP for rate limits. Railway's edge sets X-Real-IP itself; a
 * client-supplied X-Forwarded-For can't be trusted, so only its last hop (the
 * one our proxy added) counts, and the socket address is the fallback.
 */
export function clientIp(req: { headers: Record<string, string | string[] | undefined>; socket: { remoteAddress?: string } }): string {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[v.length - 1] : v)?.trim() || undefined;
  const real = one(req.headers["x-real-ip"]);
  if (real) return real.slice(0, 64);
  const hops = one(req.headers["x-forwarded-for"])?.split(",");
  const last = hops?.[hops.length - 1]?.trim();
  return (last || req.socket.remoteAddress || "unknown").slice(0, 64);
}

/**
 * Sliding-window limit per key with bounded memory: at most `limit` hits per
 * `windowMs`, and never more than `maxKeys` keys held (the oldest go first).
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    readonly limit: number,
    readonly windowMs = 60_000,
    readonly maxKeys = 10_000,
  ) {}

  /** Records a hit; true when the key is over its limit. */
  hit(key: string, now = Date.now()): boolean {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    list.push(now);
    this.hits.delete(key); // re-insert so Map order is least recently used first
    this.hits.set(key, list);
    while (this.hits.size > this.maxKeys) this.hits.delete(this.hits.keys().next().value!);
    return list.length > this.limit;
  }

  get size(): number {
    return this.hits.size;
  }
}

/** Reads a request body, refusing anything over `limit` bytes. */
export async function readBody(req: AsyncIterable<Buffer | string>, limit = 4096): Promise<string> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error("body too large");
  }
  return body;
}
