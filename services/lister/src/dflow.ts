// Open DFlow markets on mainnet, read straight from the chain: ledger accounts
// of the DFlow program, then each YES mint's metadata (series and outcome).
import { getBase58Decoder, type Address } from "@solana/kit";
import { DFLOW_PROGRAM_ID, LEDGER, type Rpc } from "@predictorial/sdk";
import type { DflowMarket } from "./plan";

const b58 = getBase58Decoder();
const b64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));

export async function openDflowMarkets(mainnet: Rpc, series: Set<string>, fetcher: typeof fetch = fetch): Promise<DflowMarket[]> {
  const from = LEDGER.yesMintOffset;
  const res = await mainnet
    .getProgramAccounts(DFLOW_PROGRAM_ID, {
      encoding: "base64",
      dataSlice: { offset: from, length: LEDGER.len - from },
      filters: [{ dataSize: BigInt(LEDGER.len) }],
    })
    .send();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const open = (res as any[])
    .map((a) => ({ ledger: a.pubkey as Address, d: b64(a.account.data[0]) }))
    .filter(({ d }) => d[LEDGER.resultOffset - from] === 0 && d[LEDGER.settledFlagOffset - from] === 0)
    .map(({ ledger, d }) => ({ ledger: ledger as string, yesMint: b58.decode(d.subarray(0, 32)) }));

  const out: DflowMarket[] = [];
  for (let i = 0; i < open.length; i += 12) {
    const batch = await Promise.all(
      open.slice(i, i + 12).map(async (m) => {
        try {
          const meta = (await (await fetcher(`https://c.dflow.net/${m.yesMint}`)).json()) as { image?: string; name?: string };
          const s = /series-images-webp\/([^.]+)\./.exec(meta.image ?? "")?.[1];
          return s && series.has(s) ? ({ ...m, series: s, name: meta.name ?? "" } satisfies DflowMarket) : null;
        } catch {
          return null;
        }
      }),
    );
    out.push(...batch.filter((x): x is DflowMarket => x !== null));
  }
  return out;
}
