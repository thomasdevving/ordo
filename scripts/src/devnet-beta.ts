/**
 * One-time setup of the devnet beta, after `anchor deploy --provider.cluster devnet`:
 *  - init_config with the ledger mirror as the ledger program, so legs point at
 *    mirrored DFlow ledgers;
 *  - init_mirror_config naming the relayer;
 *  - a beta USDC mint (devnet has no canonical one) and the treasury account.
 *
 *   RPC_URL=https://api.devnet.solana.com pnpm --filter @predictorial/scripts beta \
 *     --keypair deployer.json --relayer <relayer pubkey> [--usdc <existing mint>]
 *
 * Then run the relayer with the mainnet ledgers to mirror, create clusters with
 * `prior-builder create` (ledger = mirror address printed by the relayer), and
 * start the keeper, indexer and Blinks server against devnet.
 */
import { execFileSync } from "node:child_process";
import { address } from "@solana/kit";
import { associatedTokenAddress, fetchConfig, ix, LEDGER_MIRROR_PROGRAM_ID, mirror, mirrorConfigAddress, fetchRaw } from "@predictorial/sdk";
import { arg, connect, loadSigner, log, send } from "@predictorial/service-common";

const conn = connect();
const keypair = arg("keypair", "~/.config/solana/id.json")!;
const deployer = await loadSigner(keypair);
const relayer = address(arg("relayer") ?? deployer.address);
const url = process.env.RPC_URL ?? "https://api.devnet.solana.com";

let mint = arg("usdc");
if (!mint) {
  // spl-token prints "Address:  <mint>" on create-token.
  const out = execFileSync("spl-token", ["create-token", "--decimals", "6", "-u", url, "--fee-payer", keypair, "--mint-authority", keypair], { encoding: "utf8" });
  mint = out.match(/Address:\s+(\w+)/)?.[1];
  if (!mint) throw new Error(`could not read the new mint from:\n${out}`);
  log("beta", "created beta USDC mint", { mint });
}
const usdc = address(mint);
execFileSync("spl-token", ["create-account", usdc, "-u", url, "--fee-payer", keypair, "--owner", deployer.address], { stdio: "inherit" });
const treasury = await associatedTokenAddress(deployer.address, usdc);

if (!(await fetchConfig(conn.rpc))) {
  const sig = await send(conn, deployer, [
    await ix.initConfig({ authority: deployer, usdcMint: usdc, treasury, admin: deployer.address, ledgerProgram: LEDGER_MIRROR_PROGRAM_ID }),
  ]);
  log("beta", "config initialised", { sig, ledgerProgram: LEDGER_MIRROR_PROGRAM_ID });
}
if (!(await fetchRaw(conn.rpc, await mirrorConfigAddress()))) {
  const sig = await send(conn, deployer, [await mirror.initMirrorConfig(deployer, relayer)]);
  log("beta", "mirror config initialised", { sig, relayer });
}
log("beta", "ready", { usdc, treasury, relayer });
