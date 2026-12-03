/**
 * Devnet operator setup: hand the combo-amm admin role (leg registration) to
 * the services key and give it the beta USDC and SOL it needs to seed pools.
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts admin \
 *     --keypair deployer.json --operator <address> [--usdc 250000] [--sol 2]
 *
 * The deployer keeps the program upgrade authority and the mint authority.
 */
import { execFileSync } from "node:child_process";
import { address } from "@solana/kit";
import { associatedTokenAddress, fetchConfig, ix } from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send } from "@predictorial/service-common";

const conn = connect();
const url = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const path = arg("keypair")!;
const deployer = await loadSigner(path);
const operator = address(arg("operator")!);
const cli = (bin: string, args: string[]) => execFileSync(bin, [...args, "-u", url], { encoding: "utf8" });

const config = await fetchConfig(conn.rpc);
if (!config) throw new Error("program config not initialised");
if (config.admin !== operator) {
  if (config.admin !== deployer.address) throw new Error(`admin is ${config.admin}, not this keypair`);
  const sig = await send(conn, deployer, [await ix.setAdmin({ admin: deployer, newAdmin: operator })]);
  log("admin", "admin handed over", { to: operator, sig });
}

const usdc = arg("usdc", "250000")!;
if (Number(usdc) > 0) {
  try {
    cli("spl-token", ["create-account", config.usdcMint, "--owner", operator, "--fee-payer", path]);
  } catch {
    /* account already exists */
  }
  const ata = await associatedTokenAddress(operator, config.usdcMint);
  cli("spl-token", ["mint", config.usdcMint, usdc, ata, "--fee-payer", path, "--mint-authority", path]);
  log("admin", "minted beta USDC", { to: ata, amount: usdc });
}
const sol = arg("sol", "2")!;
if (Number(sol) > 0) {
  cli("solana", ["transfer", operator, sol, "--allow-unfunded-recipient", "--keypair", path, "--fee-payer", path]);
  log("admin", "sent SOL", { to: operator, sol });
}
log("admin", "config", { admin: (await fetchConfig(conn.rpc))?.admin });
