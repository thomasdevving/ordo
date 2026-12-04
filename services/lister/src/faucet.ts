// Test USDC faucet for the devnet beta, served by the lister (it holds the
// services key and its beta USDC stash).
//
//   POST /faucet {"address": "<wallet>"}  → 1,000 beta USDC, plus 0.01 SOL for fees when the wallet has almost none
//   GET  /health
//
// One claim per wallet and three per IP address every 24 hours, a daily cap, and
// a reserve the faucet never dips into so pools can still be funded.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { AccountRole, isAddress, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { ATA_PROGRAM_ID, associatedTokenAddress, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@predictorial/sdk";
import { clientIp, log, send, type Connection } from "@predictorial/service-common";

export interface FaucetConfig {
  mint: Address;
  amount: bigint;
  /** Never let the stash fall below this. */
  reserve: bigint;
  solTopUp: bigint;
  dailyCap: number;
  /** The operator key also posts results and runs the keeper; keep this much SOL for that. */
  solFloor: bigint;
}

export const DEFAULT_FAUCET: Omit<FaucetConfig, "mint"> = {
  amount: 1_000_000_000n,
  reserve: 50_000_000_000n,
  solTopUp: 10_000_000n,
  dailyCap: 300,
  solFloor: 2_000_000_000n,
};

const DAY = 24 * 3600 * 1000;

/** createAssociatedTokenAccountIdempotent: no-op when the account already exists. */
export function createAtaIdempotent(payer: KeyPairSigner, ata: Address, owner: Address, mint: Address): Instruction {
  return {
    programAddress: ATA_PROGRAM_ID,
    accounts: [
      { address: payer.address, role: AccountRole.WRITABLE_SIGNER, signer: payer },
      { address: ata, role: AccountRole.WRITABLE },
      { address: owner, role: AccountRole.READONLY },
      { address: mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]),
  } as Instruction;
}

/** SPL Token TransferChecked (instruction 12) with 6 decimals. */
export function transferChecked(source: Address, mint: Address, dest: Address, authority: KeyPairSigner, amount: bigint, decimals = 6): Instruction {
  const data = new Uint8Array(10);
  data[0] = 12;
  new DataView(data.buffer).setBigUint64(1, amount, true);
  data[9] = decimals;
  return {
    programAddress: TOKEN_PROGRAM_ID,
    accounts: [
      { address: source, role: AccountRole.WRITABLE },
      { address: mint, role: AccountRole.READONLY },
      { address: dest, role: AccountRole.WRITABLE },
      { address: authority.address, role: AccountRole.READONLY_SIGNER, signer: authority },
    ],
    data,
  } as Instruction;
}

/** System program Transfer (instruction 2). */
export function transferSol(from: KeyPairSigner, to: Address, lamports: bigint): Instruction {
  const data = new Uint8Array(12);
  const v = new DataView(data.buffer);
  v.setUint32(0, 2, true);
  v.setBigUint64(4, lamports, true);
  return {
    programAddress: SYSTEM_PROGRAM_ID,
    accounts: [
      { address: from.address, role: AccountRole.WRITABLE_SIGNER, signer: from },
      { address: to, role: AccountRole.WRITABLE },
    ],
    data,
  } as Instruction;
}

/** In-memory limits: one claim per wallet and `perIp` per IP per day, `cap` claims per day overall. */
export class Limits {
  private wallets = new Map<string, number>();
  private ips = new Map<string, number[]>();
  private today: number[] = [];
  constructor(
    private cap: number,
    private perIp = 3,
  ) {}

  check(wallet: string, ip: string, now = Date.now()): string | null {
    const last = this.wallets.get(wallet);
    if (last !== undefined && now - last < DAY) {
      const hours = Math.ceil((DAY - (now - last)) / 3600_000);
      return `This wallet already got test USDC today. Try again in about ${hours} hour${hours === 1 ? "" : "s"}.`;
    }
    if ((this.ips.get(ip) ?? []).filter((t) => now - t < DAY).length >= this.perIp) return "Too many claims from this network today. Try again tomorrow.";
    if (this.today.filter((t) => now - t < DAY).length >= this.cap) return "The faucet has handed out today's test USDC. Try again tomorrow.";
    return null;
  }

  /** Records a claim; returns its time so a failed send can undo exactly this one. */
  record(wallet: string, ip: string, now = Date.now()): number {
    this.wallets.set(wallet, now);
    this.ips.set(ip, [...(this.ips.get(ip) ?? []).filter((t) => now - t < DAY), now]);
    this.today = [...this.today.filter((t) => now - t < DAY), now];
    // Drop addresses whose day is over so the maps don't grow forever.
    for (const [k, t] of this.wallets) if (now - t >= DAY) this.wallets.delete(k);
    for (const [k, ts] of this.ips) if (ts.every((t) => now - t >= DAY)) this.ips.delete(k);
    return now;
  }

  /** Undo a claim that failed to send, so the wallet can try again. */
  forget(wallet: string, ip: string, at: number) {
    if (this.wallets.get(wallet) === at) this.wallets.delete(wallet);
    const ips = this.ips.get(ip) ?? [];
    const i = ips.lastIndexOf(at);
    if (i >= 0) this.ips.set(ip, [...ips.slice(0, i), ...ips.slice(i + 1)]);
    const j = this.today.lastIndexOf(at);
    if (j >= 0) this.today = [...this.today.slice(0, j), ...this.today.slice(j + 1)];
  }
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, GET, OPTIONS",
    "access-control-allow-headers": "content-type",
  });
  res.end(JSON.stringify(body));
};

async function readBody(req: IncomingMessage, limit = 2048): Promise<string> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error("body too large");
  }
  return body;
}

export function startFaucet(conn: Connection, operator: KeyPairSigner, cfg: FaucetConfig, port: number) {
  const limits = new Limits(cfg.dailyCap);
  let busy = Promise.resolve();

  const claim = async (owner: Address): Promise<string> => {
    const source = await associatedTokenAddress(operator.address, cfg.mint);
    const dest = await associatedTokenAddress(owner, cfg.mint);
    const stash = BigInt((await conn.rpc.getTokenAccountBalance(source, { commitment: "confirmed" }).send()).value.amount);
    if (stash - cfg.amount < cfg.reserve) throw new Error("The faucet is out of test USDC for now. Try again later.");
    const instructions: Instruction[] = [createAtaIdempotent(operator, dest, owner, cfg.mint), transferChecked(source, cfg.mint, dest, operator, cfg.amount)];
    const sol = (await conn.rpc.getBalance(owner, { commitment: "confirmed" }).send()).value;
    if (sol < cfg.solTopUp / 2n) {
      const ours = (await conn.rpc.getBalance(operator.address, { commitment: "confirmed" }).send()).value;
      if (ours - cfg.solTopUp < cfg.solFloor) throw new Error("The faucet is low on devnet SOL for now. Try again later.");
      instructions.push(transferSol(operator, owner, cfg.solTopUp));
    }
    return send(conn, operator, instructions);
  };

  const server = createServer(async (req, res) => {
    if (req.method === "OPTIONS") return json(res, 204, {});
    if (req.method === "GET" && req.url === "/health") return json(res, 200, { ok: true });
    if (req.method !== "POST" || req.url !== "/faucet") return json(res, 404, { error: "Not found." });
    const ip = clientIp(req);
    let address = "";
    try {
      address = String((JSON.parse(await readBody(req)) as { address?: unknown }).address ?? "");
    } catch {
      return json(res, 400, { error: "Send JSON like {\"address\": \"<your wallet>\"}." });
    }
    if (!isAddress(address)) return json(res, 400, { error: "That isn't a Solana address." });
    const refused = limits.check(address, ip);
    if (refused) return json(res, 429, { error: refused });
    const at = limits.record(address, ip);
    // One claim at a time: they share the stash account and the operator's fee balance.
    const run = busy.then(() => claim(address as Address));
    busy = run.then(
      () => undefined,
      () => undefined,
    );
    try {
      const signature = await run;
      log("faucet", "sent", { to: address, signature });
      return json(res, 200, { signature, message: `Sent ${(Number(cfg.amount) / 1e6).toLocaleString("en-US")} test USDC. It shows up in a few seconds.` });
    } catch (e) {
      limits.forget(address, ip, at);
      log("faucet", "failed", { to: address, error: String(e).slice(0, 300) });
      const msg = e instanceof Error && e.message.startsWith("The faucet") ? e.message : "The faucet couldn't send right now. Try again in a minute.";
      return json(res, 503, { error: msg });
    }
  });
  server.listen(port, () => log("faucet", "listening", { port, amount: cfg.amount.toString() }));
  return server;
}
