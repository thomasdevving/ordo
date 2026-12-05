/**
 * Shows another app routing a bet into an Ordo pool on devnet and getting
 * paid for it, using only public pieces: the indexer's /quote API for the
 * price, the SDK's trade instruction with the app's token account, and the
 * chain for the receipt.
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts route \
 *     --trader trader.json --partner partner.json [--indexer https://...] [--stake 5] [--picks 0y,2y] [--out ../docs/runs/route-receipts.json]
 *
 * `--partner` is created if missing: a throwaway wallet standing in for the
 * routing app. It needs no SOL; the bettor pays for its token account.
 */
import { existsSync, writeFileSync } from "node:fs";
import type { Address } from "@solana/kit";
import { associatedTokenAddress, ix, OutcomeSet } from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send } from "@predictorial/service-common";
import { createAtaIdempotent } from "../../services/lister/src/faucet";
import { loadWalletView } from "../../app/src/chain/onchain";

const conn = connect();
const indexer = arg("indexer", "https://indexer-production-f71773af.up.railway.app")!;
const stake = Number(arg("stake", "5"));
const trader = await loadSigner(arg("trader")!);
const partnerPath = arg("partner")!;
if (!existsSync(partnerPath)) {
  const kp = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const priv = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey)).slice(-32);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  writeFileSync(partnerPath, JSON.stringify([...priv, ...pub]), { mode: 0o600 });
}
const partner = await loadSigner(partnerPath);

const get = async <T>(path: string): Promise<T> => {
  const res = await fetch(`${indexer}${path}`);
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(`${path}: ${body.error ?? res.status}`);
  return body;
};

// 1. Find an open pool the way any app would: the public market list.
type Market = { address: string; name: string; status: string; live: unknown; closeTime: number; legs: { label: string }[] };
const board = await get<{ markets?: Market[] } | Market[]>("/markets");
const markets = Array.isArray(board) ? board : board.markets ?? [];
const now = Math.floor(Date.now() / 1000);
const pool = markets.find((m) => m.status === "open" && m.closeTime > now + 1800 && m.legs.length >= 3 && !m.name.startsWith("RECEIPT"));
if (!pool) throw new Error("no open pool far enough from kickoff");
const picks = arg("picks", "0y,2y")!;

// 2. Price it with the public quote API, as the partner.
type ComboQuote = { ok: boolean; reason?: string; set: string; price: number; stake: number; shares: number; payout: number; odds: number; fee: number; integratorFee: number; maxStake: number };
const quote = await get<ComboQuote>(`/quote?pool=${pool.address}&picks=${picks}&stake=${stake}&integrator=1`);
if (!quote.ok) throw new Error(`quote refused: ${quote.reason}`);
log("route", "quoted", { pool: pool.name, picks, ...quote });

// 3. Build the trade with the SDK, naming the partner's token account.
const v = await loadWalletView(conn.rpc, pool.address as Address, trader.address);
const mint = v.cluster.mint;
const partnerToken = await associatedTokenAddress(partner.address, mint);
const before = await conn.rpc
  .getTokenAccountBalance(partnerToken, { commitment: "confirmed" })
  .send()
  .then((r) => BigInt(r.value.amount))
  .catch(() => 0n);
const set = OutcomeSet.fromHex(quote.set);
const shares = BigInt(Math.floor(quote.shares * 1e6));
const trade = await ix.trade({
  trader,
  cluster: pool.address as Address,
  set,
  side: "buy",
  byAmount: false,
  quantity: shares,
  // 2% slippage on the quoted total.
  limit: BigInt(Math.ceil(quote.stake * 1.02 * 1e6)),
  traderToken: await associatedTokenAddress(trader.address, mint),
  treasury: v.config.treasury,
  mint,
  integratorToken: partnerToken,
  live: v.cluster.live,
});
const sig = await send(conn, trader, [createAtaIdempotent(trader, partnerToken, partner.address, mint), trade]);

// 4. The receipt: what the partner's account received.
const after = BigInt((await conn.rpc.getTokenAccountBalance(partnerToken, { commitment: "confirmed" }).send()).value.amount);
const earned = Number(after - before) / 1e6;
const receipt = {
  ranAt: new Date().toISOString(),
  pool: { address: pool.address, name: pool.name },
  picks,
  partner: partner.address,
  partnerToken,
  quote,
  sig,
  partnerEarned: earned,
  matchesQuote: Math.abs(earned - quote.integratorFee) < 0.01,
};
log("route", "routed bet placed", receipt);
if (!(earned > 0)) throw new Error("CHECK FAILED: the partner earned nothing");
const out = arg("out", "");
if (out) writeFileSync(out, JSON.stringify(receipt, null, 2) + "\n");
