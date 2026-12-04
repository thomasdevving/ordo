/**
 * Devnet end-to-end check, using the app's own onchain layer (app/src/chain/onchain.ts):
 *
 *   fund   LP-fund a cluster and open it (the deployer is the beta USDC mint authority)
 *     RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts e2e fund \
 *       --keypair deployer.json --cluster <address> [--amount 5000]
 *
 *   trade  fund a test trader, buy a combo, read the position back, then cash it out;
 *          every transaction is planned, quoted and simulated by the app's code first
 *     RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts e2e trade \
 *       --keypair trader.json --funder deployer.json --cluster <address> [--stake 10] [--states 3]
 */
import { execFileSync } from "node:child_process";
import { address } from "@solana/kit";
import { associatedTokenAddress, fetchCluster, ix, OutcomeSet } from "@predictorial/sdk";
import { arg, connect, flag, loadSigner, log, send as sendOnce } from "@predictorial/service-common";
import { buildMessage, explorerTx, loadWalletView, planBuy, planCashOut, simulate, type PlannedTx } from "../../app/src/chain/onchain";

const conn = connect();
const url = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const cmd = process.argv[2];
const cluster = address(arg("cluster")!);
const units = (usd: number) => BigInt(Math.round(usd * 1e6));
const usd = (v: bigint | null) => (v === null ? "none" : `$${(Number(v) / 1e6).toFixed(2)}`);
const cli = (bin: string, args: string[]) => execFileSync(bin, [...args, "-u", url], { encoding: "utf8" });

/** Public devnet rate-limits (HTTP 429); back off and retry instead of failing the run. */
async function retry<T>(what: string, fn: () => Promise<T>, tries = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i + 1 >= tries || !String(e).includes("429")) throw e;
      const ms = 2_000 * 2 ** i;
      log("e2e", `${what}: rate limited, retrying`, { inMs: ms });
      await new Promise((r) => setTimeout(r, ms));
    }
  }
}
const send: typeof sendOnce = (...a) => retry("send", () => sendOnce(...a));
const view = (owner: Parameters<typeof loadWalletView>[2]) => retry("read", () => loadWalletView(conn.rpc, cluster, owner));

const c0 = await retry("read", () => fetchCluster(conn.rpc, cluster));
if (!c0) throw new Error(`cluster ${cluster} not found on ${url}`);

if (cmd === "fund") {
  const path = arg("keypair")!;
  const deployer = await loadSigner(path);
  const amount = units(Number(arg("amount", "5000")));
  const ata = await associatedTokenAddress(deployer.address, c0.mint);
  cli("spl-token", ["mint", c0.mint, String(Number(amount) / 1e6), ata, "--fee-payer", path, "--mint-authority", path]);
  log("e2e", "minted beta USDC", { to: ata, amount: usd(amount) });
  if (c0.statusName === "funding") {
    const dep = await send(conn, deployer, [await ix.depositLiquidity({ owner: deployer, cluster, ownerToken: ata, mint: c0.mint, amount })]);
    log("e2e", "deposited liquidity", { sig: dep });
    const open = await send(conn, deployer, [ix.openCluster({ creator: deployer, cluster })]);
    log("e2e", "opened cluster", { sig: open });
  }
  const c1 = await fetchCluster(conn.rpc, cluster);
  log("e2e", "cluster", { status: c1?.statusName, cash: usd(c1?.cash ?? null), b0: c1?.b0.toString() });
} else if (cmd === "trade") {
  const funderPath = arg("funder")!;
  const trader = await loadSigner(arg("keypair")!);
  const stake = units(Number(arg("stake", "10")));
  const set = OutcomeSet.fromStates(String(arg("states", "3")).split(",").map(Number));

  // Fund the trader: a little SOL for fees and rent, and beta USDC to trade with.
  if (!flag("cashout-only")) {
  cli("solana", ["transfer", trader.address, "0.1", "--allow-unfunded-recipient", "--keypair", funderPath, "--fee-payer", funderPath]);
  const ata = await associatedTokenAddress(trader.address, c0.mint);
  try {
    cli("spl-token", ["create-account", c0.mint, "--owner", trader.address, "--fee-payer", funderPath]);
  } catch {
    /* account already exists */
  }
  cli("spl-token", ["mint", c0.mint, String((Number(stake) / 1e6) * 3), ata, "--fee-payer", funderPath, "--mint-authority", funderPath]);
  }

  const run = async (label: string, make: (ctx: Parameters<typeof planBuy>[0]) => Promise<PlannedTx>) => {
    const v = await view(trader.address);
    const plan = await make({ signer: trader, clusterAddress: cluster, cluster: v.cluster, live: v.live, config: v.config, now: Math.floor(Date.now() / 1000) });
    const { value: lifetime } = await conn.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const sim = await retry("simulate", () => simulate(conn.rpc, buildMessage(trader, lifetime, plan.instructions)));
    log("e2e", `${label}: simulated`, { ok: sim.ok, cu: sim.unitsConsumed?.toString(), error: sim.error, summary: plan.summary });
    if (!sim.ok) throw new Error(`${label} failed in simulation:\n${sim.logs.slice(-8).join("\n")}`);
    const sig = await send(conn, trader, plan.instructions);
    log("e2e", `${label}: confirmed`, { sig, explorer: explorerTx(url, sig) });
    return view(trader.address);
  };

  const before = await view(trader.address);
  log("e2e", "trader", { address: trader.address, usdc: usd(before.usdc), set: set.toHex() });
  const afterBuy = flag("cashout-only")
    ? before
    : await run("buy", (ctx) => planBuy(ctx, set, stake, set.describe(["SOL >= $100", "BTC $60-65k"], ctx.cluster.valid)));
  const position = afterBuy.positions.find((p) => p.position.outcomeSet.toHex() === set.toHex());
  if (!position) throw new Error("no position found after the buy");
  log("e2e", "position onchain", { address: position.address, shares: usd(position.position.shares), usdc: usd(afterBuy.usdc) });
  const afterSell = await run("cash-out", (ctx) => planCashOut(ctx, position.position, "combo"));
  log("e2e", "done", {
    usdcBefore: usd(before.usdc),
    usdcAfter: usd(afterSell.usdc),
    positionsLeft: afterSell.positions.length,
    clusterCash: usd(afterSell.cluster.cash),
  });
} else {
  console.error("usage: devnet-e2e <fund|trade> --cluster <address> ...");
  process.exit(1);
}
