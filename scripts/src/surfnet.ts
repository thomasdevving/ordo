// Thin wrappers over Surfpool's cheatcode RPC methods.

const url = () => process.env.RPC_URL ?? "http://127.0.0.1:8899";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export async function call<T = unknown>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

export const setAccount = (pubkey: string, a: { lamports?: number; data?: Uint8Array; owner?: string }) =>
  call("surfnet_setAccount", [pubkey, { ...a, data: a.data ? hex(a.data) : undefined }]);

export const setLamports = (pubkey: string, lamports: number) => call("surfnet_setAccount", [pubkey, { lamports }]);

export const setUsdc = (owner: string, mint: string, amount: bigint) =>
  call("surfnet_setTokenAccount", [owner, mint, { amount: Number(amount) }, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"]);

/** Moves the fork's clock to `unix` seconds. */
export const timeTravel = (unix: number) => call("surfnet_timeTravel", [{ absoluteTimestamp: unix * 1000 }]);

export async function accountData(pubkey: string): Promise<{ data: Uint8Array; lamports: number; owner: string } | null> {
  const r = await call<{ value: { data: [string, string]; lamports: number; owner: string } | null }>("getAccountInfo", [pubkey, { encoding: "base64" }]);
  return r.value ? { data: Uint8Array.from(Buffer.from(r.value.data[0], "base64")), lamports: r.value.lamports, owner: r.value.owner } : null;
}

/** unix_timestamp from the Clock sysvar, which is what the program sees. */
export async function chainTime(): Promise<number> {
  const clock = await accountData("SysvarC1ock11111111111111111111111111111111");
  return Number(new DataView(clock!.data.buffer).getBigInt64(32, true));
}
