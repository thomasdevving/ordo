import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { address, type Address } from "@solana/kit";
import { fetchCluster, fetchConfig, fetchLegByAddress, fetchRaw, parseActionUrl, type Cluster } from "@predictorial/sdk";
import { arg, connect, log } from "@predictorial/service-common";
import { buildBuy, describeAction, usdcAccount } from "./action";

// Solana Actions server: every shared combo link resolves to a Blink that
// buys that exact outcome set. The sharer's wallet (ref) earns the integrator
// share of the protocol fee when it holds a USDC account.
//
//   blinks [--port 8788] [--base https://combos.example]

const conn = connect();
const port = Number(arg("port", "8788"));
const base = arg("base", `http://localhost:${port}`)!;
// The beta runs on devnet; wallets read this to pick the chain.
const chain = arg("chain", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1")!;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids",
  "access-control-expose-headers": "X-Action-Version, X-Blockchain-Ids",
  "x-action-version": "2.4",
  "x-blockchain-ids": chain,
};

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#101418"/><g fill="#3ddc97"><rect x="12" y="12" width="18" height="18" rx="4"/><rect x="34" y="34" width="18" height="18" rx="4"/></g><g fill="#2a3540"><rect x="34" y="12" width="18" height="18" rx="4"/><rect x="12" y="34" width="18" height="18" rx="4"/></g></svg>`;

const legNames = new Map<string, string>();
async function names(c: Cluster): Promise<string[]> {
  const out = [];
  for (const leg of c.legs.slice(0, c.numLegs)) {
    if (!legNames.has(leg)) legNames.set(leg, (await fetchLegByAddress(conn.rpc, leg))?.ticker ?? leg.slice(0, 6));
    out.push(legNames.get(leg)!);
  }
  return out;
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json") {
  res.writeHead(status, { ...CORS, "content-type": type });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let s = "";
  for await (const chunk of req) s += chunk;
  return s;
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", base);
  try {
    if (req.method === "OPTIONS") return send(res, 204, "");
    if (url.pathname === "/actions.json") return send(res, 200, { rules: [{ pathPattern: "/combo**", apiPath: "/api/actions/combo**" }] });
    if (url.pathname === "/icon.svg") return send(res, 200, ICON, "image/svg+xml");
    if (url.pathname !== "/api/actions/combo") return send(res, 404, { message: "not found" });

    const link = parseActionUrl(url.toString());
    const amount = url.searchParams.get("amount");
    if (amount) link.amount = Number(amount);
    const cluster = await fetchCluster(conn.rpc, address(link.cluster));
    if (!cluster) return send(res, 404, { message: "unknown cluster" });
    const now = Math.floor(Date.now() / 1000);

    if (req.method === "GET") return send(res, 200, describeAction(base, link, cluster, await names(cluster), now));
    if (req.method === "POST") {
      const { account } = JSON.parse((await readBody(req)) || "{}") as { account?: string };
      if (!account) return send(res, 400, { message: "missing account" });
      const config = await fetchConfig(conn.rpc);
      if (!config) return send(res, 500, { message: "program not initialised" });
      let integratorToken: Address | undefined;
      if (link.ref && link.ref !== account) {
        const ata = await usdcAccount(address(link.ref), config.usdcMint);
        if (await fetchRaw(conn.rpc, ata)) integratorToken = ata;
      }
      const { value: blockhash } = await conn.rpc.getLatestBlockhash().send();
      const out = await buildBuy({ link, account: address(account), cluster, clusterAddress: address(link.cluster), config, blockhash, now, integratorToken });
      log("blinks", "built", { cluster: link.cluster, account, amount: link.amount });
      return send(res, 200, { type: "transaction", ...out });
    }
    send(res, 405, { message: "method not allowed" });
  } catch (e) {
    send(res, 400, { message: String(e instanceof Error ? e.message : e) });
  }
}).listen(port);
log("blinks", "listening", { port, base });
