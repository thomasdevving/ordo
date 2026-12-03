import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
} from "@solana/kit";
import {
  actionUrl,
  ix,
  OutcomeSet,
  quoteTrade,
  setPrice,
  statePrices,
  TOKEN_PROGRAM_ID,
  USDC,
  type Cluster,
  type ComboLink,
  type Config,
} from "@predictorial/sdk";

export const ATA_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const enc = getAddressEncoder();

export async function usdcAccount(owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM_ID): Promise<Address> {
  const [ata] = await getProgramDerivedAddress({
    programAddress: ATA_PROGRAM_ID,
    seeds: [enc.encode(owner), enc.encode(tokenProgram), enc.encode(mint)],
  });
  return ata;
}

export const STAKES = [5, 10, 25];

function hrefFor(base: string, link: ComboLink, amount: string): string {
  const u = new URL(actionUrl(base, { ...link, amount: undefined }));
  // Kept unencoded so wallets can substitute the {amount} parameter.
  return `${u.toString()}&amount=${amount}`;
}

/** Solana Actions GET body for a combo link. */
export function describeAction(base: string, link: ComboLink, c: Cluster, legNames: string[], now: number) {
  const prices = statePrices(c.base, c.lean, c.valid);
  const p = setPrice(prices, link.set);
  const what = link.set.describe(legNames, c.valid);
  const odds = p > 0 ? (1 / p).toFixed(2) : "-";
  const open = c.statusName === "open" && now < c.closeTime;
  return {
    type: "action",
    icon: new URL("/icon.svg", base).toString(),
    title: what,
    description: `${(p * 100).toFixed(1)}% implied, pays ${odds}x. One vault prices every combination of these legs, so correlated picks are priced together instead of multiplied.`,
    label: "Buy combo",
    ...(open ? {} : { disabled: true, error: { message: "Trading on this combo has closed." } }),
    links: {
      actions: [
        ...STAKES.map((s) => ({ type: "transaction", label: `$${s}`, href: hrefFor(base, link, String(s)) })),
        {
          type: "transaction",
          label: "Buy",
          href: hrefFor(base, link, "{amount}"),
          parameters: [{ type: "number", name: "amount", label: "Stake in USDC", required: true, min: 1 }],
        },
      ],
    },
  };
}

export interface BuildArgs {
  link: ComboLink;
  account: Address;
  cluster: Cluster;
  clusterAddress: Address;
  config: Config;
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint };
  now: number;
  /** Integrator token account, only if it exists onchain. */
  integratorToken?: Address;
  slippageBps?: number;
}

/** Unsigned buy-by-amount transaction for the wallet to sign. */
export async function buildBuy(a: BuildArgs): Promise<{ transaction: string; message: string }> {
  const stake = a.link.amount ?? 10;
  if (!(stake >= 1)) throw new Error("stake must be at least 1 USDC");
  const quantity = BigInt(Math.round(stake * Number(USDC)));
  const q = quoteTrade(a.cluster, {
    set: a.link.set,
    side: "buy",
    quantity,
    byAmount: true,
    now: a.now,
    vaultFeeBps: a.config.vaultFeeBps,
    integratorShareBps: a.config.integratorShareBps,
    hasIntegrator: !!a.integratorToken,
  });
  if (!q.ok) throw new Error(q.reason ?? "cannot quote");
  const limit = (q.total * BigInt(10_000 + (a.slippageBps ?? 100))) / 10_000n;
  const trade = await ix.trade({
    trader: a.account,
    cluster: a.clusterAddress,
    set: a.link.set,
    side: "buy",
    byAmount: true,
    quantity,
    limit,
    traderToken: await usdcAccount(a.account, a.config.usdcMint),
    treasury: a.config.treasury,
    mint: a.config.usdcMint,
    integratorToken: a.integratorToken,
  });
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(a.account, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(a.blockhash, m),
    (m) => appendTransactionMessageInstructions([ix.setComputeUnitLimit(250_000), trade], m),
  );
  const shares = Number(q.shares) / Number(USDC);
  return {
    transaction: getBase64EncodedWireTransaction(compileTransaction(msg)),
    message: `${shares.toFixed(2)} shares for up to $${(Number(limit) / 1e6).toFixed(2)}; pays $${shares.toFixed(2)} if it lands.`,
  };
}

export function parseSet(hex: string | null): OutcomeSet {
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error("bad outcome set");
  return OutcomeSet.fromHex(hex);
}
