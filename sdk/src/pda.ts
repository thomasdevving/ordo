import { getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { ATA_PROGRAM_ID, BPF_LOADER_UPGRADEABLE_ID, LEDGER_MIRROR_PROGRAM_ID, PROGRAM_ID, SEEDS, TOKEN_PROGRAM_ID } from "./constants";
import type { OutcomeSet } from "./outcome";

const enc = getAddressEncoder();
const text = (s: string) => new TextEncoder().encode(s);
const u64le = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};

async function pda(seeds: Uint8Array[], program: Address = PROGRAM_ID): Promise<Address> {
  const [a] = await getProgramDerivedAddress({ programAddress: program, seeds });
  return a;
}

export const configAddress = () => pda([text(SEEDS.config)]);
export const legAddress = (ledger: Address) => pda([text(SEEDS.leg), enc.encode(ledger) as Uint8Array]);
export const clusterAddress = (creator: Address, id: bigint) =>
  pda([text(SEEDS.cluster), enc.encode(creator) as Uint8Array, u64le(id)]);
export const vaultAddress = (cluster: Address) => pda([text(SEEDS.vault), enc.encode(cluster) as Uint8Array]);
export const lpAddress = (cluster: Address, owner: Address) =>
  pda([text(SEEDS.lp), enc.encode(cluster) as Uint8Array, enc.encode(owner) as Uint8Array]);
export const positionAddress = (cluster: Address, owner: Address, set: OutcomeSet) =>
  pda([text(SEEDS.position), enc.encode(cluster) as Uint8Array, enc.encode(owner) as Uint8Array, set.hash()]);
/** In-play state of a cluster (exists once the keeper has turned live trading on). */
export const liveAddress = (cluster: Address) => pda([text(SEEDS.live), enc.encode(cluster) as Uint8Array]);
/** The cluster's hedge book; resolve, claim and withdraw_lp check it is empty. */
export const hedgeBookPda = (cluster: Address) => pda([text("hedge"), enc.encode(cluster) as Uint8Array]);
export const programDataAddress = (program: Address = PROGRAM_ID) =>
  pda([enc.encode(program) as Uint8Array], BPF_LOADER_UPGRADEABLE_ID);

/** Devnet mirror of a mainnet DFlow ledger. */
export const mirrorLedgerAddress = (source: Address) =>
  pda([text("ledger"), enc.encode(source) as Uint8Array], LEDGER_MIRROR_PROGRAM_ID);
export const mirrorConfigAddress = () => pda([text("mirror-config")], LEDGER_MIRROR_PROGRAM_ID);
/** Pending settlement for a mirror, open during the challenge window. */
export const proposalAddress = (source: Address) =>
  pda([text("proposal"), enc.encode(source) as Uint8Array], LEDGER_MIRROR_PROGRAM_ID);
/** Pyth settlement rule for a mirror (crypto legs). */
export const oracleAddress = (source: Address) =>
  pda([text("oracle"), enc.encode(source) as Uint8Array], LEDGER_MIRROR_PROGRAM_ID);

/** Associated token account (the wallet's default account for a mint). */
export const associatedTokenAddress = (owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM_ID) =>
  pda([enc.encode(owner) as Uint8Array, enc.encode(tokenProgram) as Uint8Array, enc.encode(mint) as Uint8Array], ATA_PROGRAM_ID);
