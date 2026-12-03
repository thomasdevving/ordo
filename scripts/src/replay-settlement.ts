/**
 * Settlement replay on a Surfpool mainnet fork: Wolves 2-2 Arsenal (18 Feb 2026).
 *
 *   surfpool start --no-tui --no-deploy --network mainnet
 *   pnpm --filter @predictorial/scripts replay [--ledgers WOL=<addr>,TIE=<addr>,ARS=<addr>]
 *
 * With --ledgers the real DFlow ledgers are read from mainnet through the
 * fork. They are already settled, and register_leg only accepts open markets,
 * so the replay first writes them back with the settlement bytes cleared,
 * trades, then restores the exact mainnet bytes and resolves. Without
 * --ledgers it builds ledgers in the same layout carrying the same result
 * (Y for Tie, N for both wins). Kickoff is set two hours after the fork's
 * clock; the program only compares against its own clock.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { address, generateKeyPairSigner, type Address, type KeyPairSigner } from "@solana/kit";
import {
  associatedTokenAddress,
  clusterAddress,
  DFLOW_PROGRAM_ID,
  fetchCluster,
  fitRates,
  footballJoint,
  applyFloor,
  ix,
  LEDGER,
  OutcomeSet,
  parseLedger,
  PROGRAM_ID,
  quoteTrade,
  statePrices,
  toBaseVector,
  USDC,
  USDC_MINT_MAINNET,
} from "@predictorial/sdk";
import { arg, connect, loadSigner, send } from "@predictorial/service-common";
import { accountData, chainTime, setAccount, setLamports, setUsdc, timeTravel } from "./surfnet";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const LEGS = [
  { key: "WOL", ticker: "KXEPLGAME-26FEB18WOLARS-WOL", event: "HOME", result: "N" },
  { key: "TIE", ticker: "KXEPLGAME-26FEB18WOLARS-TIE", event: "DRAW", result: "Y" },
  { key: "ARS", ticker: "KXEPLGAME-26FEB18WOLARS-ARS", event: "AWAY", result: "N" },
] as const;
const usd = (v: bigint) => `$${(Number(v) / 1e6).toFixed(2)}`;
const step = (s: string) => console.log(`\n== ${s}`);

const conn = connect();
const dir = mkdtempSync(join(tmpdir(), "replay-"));

// 1. Admin key, program deploy, config.
step("deploy");
const adminPath = join(dir, "admin.json");
execFileSync("solana-keygen", ["new", "--no-bip39-passphrase", "-s", "-o", adminPath, "--force"]);
const admin = await loadSigner(adminPath);
await setLamports(admin.address, 100e9);
execFileSync(
  "solana",
  ["program", "deploy", join(ROOT, "target/deploy/combo_amm.so"), "--program-id", join(ROOT, "target/deploy/combo_amm-keypair.json"), "-u", process.env.RPC_URL ?? "http://127.0.0.1:8899", "-k", adminPath],
  { stdio: "inherit" },
);
await setUsdc(admin.address, USDC_MINT_MAINNET, 0n);
const treasury = await associatedTokenAddress(admin.address, USDC_MINT_MAINNET);
await send(conn, admin, [
  await ix.initConfig({ authority: admin, usdcMint: USDC_MINT_MAINNET, treasury, admin: admin.address, ledgerProgram: DFLOW_PROGRAM_ID }),
]);
console.log("program", PROGRAM_ID, "config ready, ledgers owned by", DFLOW_PROGRAM_ID);

// 2. Ledgers.
step("ledgers");
const given = Object.fromEntries((arg("ledgers") ?? "").split(",").filter(Boolean).map((kv) => kv.split("=")));
const ledgers: { address: Address; settled: Uint8Array; lamports: number }[] = [];
for (const leg of LEGS) {
  if (given[leg.key]) {
    const a = address(given[leg.key]);
    const acc = await accountData(a);
    if (!acc || acc.owner !== DFLOW_PROGRAM_ID || !parseLedger(acc.data)) throw new Error(`${leg.key}: ${a} is not a DFlow ledger`);
    const view = parseLedger(acc.data)!;
    console.log(leg.key, a, "mainnet result", JSON.stringify(view.resultChar), "settled", view.settled);
    ledgers.push({ address: a, settled: acc.data, lamports: acc.lamports });
  } else {
    const a = (await generateKeyPairSigner()).address;
    const data = new Uint8Array(LEDGER.len);
    const dv = new DataView(data.buffer);
    dv.setBigUint64(0, LEDGER.tag, true);
    data.set(crypto.getRandomValues(new Uint8Array(32)), LEDGER.settlementVaultOffset);
    data.set(crypto.getRandomValues(new Uint8Array(32)), LEDGER.yesMintOffset);
    data[LEDGER.resultOffset] = leg.result.charCodeAt(0);
    data[LEDGER.settledFlagOffset] = 1;
    dv.setUint32(LEDGER.payoutOffset, leg.result === "Y" ? 10_000 : 0, true);
    ledgers.push({ address: a, settled: data, lamports: 4_844_160 });
    console.log(leg.key, a, `layout copy, result ${leg.result}`);
  }
}
// Open-market copies: settlement bytes cleared.
for (const l of ledgers) {
  const open = Uint8Array.from(l.settled);
  open.fill(0, LEDGER.resultOffset);
  await setAccount(l.address, { data: open, lamports: l.lamports, owner: DFLOW_PROGRAM_ID });
}

// 3. Legs and cluster with a football prior (pre-match prices).
step("cluster");
const start = await chainTime();
const kickoff = start + 2 * 3600;
for (const [i, leg] of LEGS.entries()) {
  const view = parseLedger(ledgers[i].settled)!;
  await send(conn, admin, [await ix.registerLeg({ admin, ledger: ledgers[i].address, yesMint: view.yesMint, ticker: leg.ticker, kickoff })]);
}
const rates = fitRates(0.17, 0.22, 0.61);
const { probs, valid } = footballJoint(LEGS.map((l) => l.event), rates.lh, rates.la);
const floored = applyFloor(probs, valid);
const id = 1n;
const cluster = await clusterAddress(admin.address, id);
await send(
  conn,
  admin,
  [
    await ix.createCluster({
      creator: admin,
      id,
      legLedgers: ledgers.map((l) => l.address),
      valid,
      keeper: admin.address,
      mint: USDC_MINT_MAINNET,
      prior: toBaseVector(floored, valid),
    }),
  ],
  400_000,
);
const lp = await funded(10_000n * USDC);
await send(conn, lp, [await ix.depositLiquidity({ owner: lp, cluster, ownerToken: await ata(lp), mint: USDC_MINT_MAINNET, amount: 5_000n * USDC })]);
await send(conn, admin, [ix.openCluster({ creator: admin, cluster })]);
const names = ["Wolves win", "Draw", "Arsenal win"];
const show = async (label: string) => {
  const c = (await fetchCluster(conn.rpc, cluster))!;
  const p = statePrices(c.base, c.lean, c.valid);
  const legs = [1, 2, 4].map((w) => `${names[Math.log2(w)]} ${(p[w] * 100).toFixed(1)}%`).join(", ");
  console.log(`${label}: ${legs} | cash ${usd(c.cash)}, max owed ${usd([1, 2, 4].map((w) => c.liability[w]).reduce((a, b) => (a > b ? a : b)))}`);
  return c;
};
await show("open");

// 4. Flow before kickoff.
step("trading");
const S = { WOL: OutcomeSet.fromStates([1]), TIE: OutcomeSet.fromStates([2]), ARS: OutcomeSet.fromStates([4]), NOT_ARS: OutcomeSet.fromStates([1, 2]) };
const traders: { who: KeyPairSigner; set: OutcomeSet; label: string }[] = [];
async function buy(label: string, set: OutcomeSet, stake: bigint) {
  const who = await funded(5_000n * USDC);
  const c = (await fetchCluster(conn.rpc, cluster))!;
  const q = quoteTrade(c, { set, side: "buy", quantity: stake * USDC, byAmount: true, now: await chainTime() });
  if (!q.ok) throw new Error(`${label}: ${q.reason}`);
  await send(conn, who, [await trade(who, set, "buy", stake * USDC, (q.total * 101n) / 100n)], 300_000);
  console.log(`${label}: ${usd(q.total)} for ${(Number(q.shares) / 1e6).toFixed(2)} shares at ${(q.avgPrice * 100).toFixed(1)}c`);
  traders.push({ who, set, label });
}
await buy("Arsenal backer", S.ARS, 400n);
await buy("Draw at the open", S.TIE, 60n);
await buy("Wolves or draw", S.NOT_ARS, 150n);
await timeTravel(start + 3600);
await buy("Late Arsenal money", S.ARS, 250n);
await buy("Late draw", S.TIE, 40n);
await show("pre-kickoff");

// 5. Kickoff, final whistle, DFlow settles, the program reads it.
step("settlement");
await timeTravel(kickoff + 60);
await send(conn, admin, [ix.closeCluster(cluster)]);
for (const l of ledgers) await setAccount(l.address, { data: l.settled, lamports: l.lamports, owner: DFLOW_PROGRAM_ID });
await timeTravel(kickoff + 3 * 3600);
await send(conn, admin, [await ix.resolveCluster({ cluster, legLedgers: ledgers.map((l) => l.address) })], 300_000);
const settled = (await fetchCluster(conn.rpc, cluster))!;
const realized = settled.realizedState;
console.log(`status ${settled.statusName}, realized state ${realized} (${OutcomeSet.fromStates([realized]).describe(names, settled.valid)})`);
if (settled.statusName !== "settled" || realized !== 2) throw new Error("expected the draw to settle");

// 6. Everyone collects.
step("payouts");
for (const t of traders) {
  const before = await balance(t.who);
  await send(conn, t.who, [await ix.claim({ owner: t.who, cluster, set: t.set, ownerToken: await ata(t.who), mint: USDC_MINT_MAINNET })]);
  console.log(`${t.label}: claimed ${usd((await balance(t.who)) - before)}`);
}
const lpBefore = await balance(lp);
await send(conn, lp, [await ix.withdrawLp({ owner: lp, cluster, ownerToken: await ata(lp), mint: USDC_MINT_MAINNET })]);
const back = (await balance(lp)) - lpBefore;
console.log(`LP: deposited $5000.00, withdrew ${usd(back)} (${usd(back - 5_000n * USDC)})`);
console.log(`protocol fees to treasury: ${usd(await tokenBalance(treasury))}`);
const vault = await tokenBalance(settled.vault);
console.log(`vault left: ${usd(vault)}`);
if (vault !== 0n) throw new Error("vault should be empty after every claim and the LP exit");
console.log("\nreplay ok");

// helpers
async function funded(usdc: bigint): Promise<KeyPairSigner> {
  const s = await generateKeyPairSigner();
  await setLamports(s.address, 10e9);
  await setUsdc(s.address, USDC_MINT_MAINNET, usdc);
  return s;
}
async function ata(s: KeyPairSigner) {
  return associatedTokenAddress(s.address, USDC_MINT_MAINNET);
}
async function tokenBalance(a: Address): Promise<bigint> {
  const acc = await accountData(a);
  return acc ? new DataView(acc.data.buffer).getBigUint64(64, true) : 0n;
}
async function balance(s: KeyPairSigner) {
  return tokenBalance(await ata(s));
}
async function trade(who: KeyPairSigner, set: OutcomeSet, side: "buy" | "sell", quantity: bigint, limit: bigint) {
  return ix.trade({ trader: who, cluster, set, side, byAmount: true, quantity, limit, traderToken: await ata(who), treasury, mint: USDC_MINT_MAINNET });
}
