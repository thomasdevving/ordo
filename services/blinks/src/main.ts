import { randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { address, isAddress, type Address } from "@solana/kit";
import { comboCardUrl, fetchCluster, fetchLiveMarket, markSvg, tradingEnd, fetchConfig, fetchLegByAddress, fetchRaw, fixTeams, parseActionUrl, type Cluster, type ComboLink } from "@predictorial/sdk";
import { arg, clientIp, connect, log, RateLimiter, readBody } from "@predictorial/service-common";
import { appComboUrl, buildBuy, closesAt, comboPrice, describeAction, pickLabels, scriptString, usdcAccount, type MarketInfo } from "./action";
import { comboCard, comboCardWide, escapeXml, type CardInput } from "./card";
import { svgToPng } from "./png";

// Solana Actions server: every shared combo link resolves to a Blink that
// buys that exact outcome set. The sharer's wallet (ref) earns the integrator
// share of the protocol fee when it holds a USDC account.
//
//   blinks [--port 8788] [--base https://combos.example] [--indexer URL] [--app URL]

const conn = connect();
const port = Number(arg("port", "8788"));
const base = arg("base", `http://localhost:${port}`)!;
// The beta runs on devnet; wallets read this to pick the chain.
const chain = arg("chain", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1")!;
// Team names and leg wording come from the indexer; the app link opens the combo in the slip.
const indexer = arg("indexer", process.env.INDEXER_URL ?? "https://indexer-production-f71773af.up.railway.app")!.replace(/\/$/, "");
const app = arg("app", process.env.APP_URL ?? "https://ordo-bet.vercel.app")!;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids",
  "access-control-expose-headers": "X-Action-Version, X-Blockchain-Ids",
  "x-action-version": "2.4",
  "x-blockchain-ids": chain,
};

const ICON = markSvg(64);

interface IndexedMarket {
  address: string;
  name: string;
  category: string;
  legs: { label: string }[];
}
let markets: { at: number; by: Map<string, IndexedMarket> } = { at: 0, by: new Map() };
async function indexed(cluster: string): Promise<IndexedMarket | undefined> {
  if (Date.now() - markets.at > 60_000 || !markets.by.has(cluster)) {
    try {
      const res = await fetch(`${indexer}/markets`, { signal: AbortSignal.timeout(4000) });
      if (res.ok) markets = { at: Date.now(), by: new Map(((await res.json()) as IndexedMarket[]).map((m) => [m.address, m])) };
    } catch (e) {
      log("blinks", "indexer unavailable", { error: String(e) });
    }
  }
  return markets.by.get(cluster);
}

const tickers = new Map<string, string>();
/** Game name and leg wording; falls back to Kalshi tickers when the indexer has not seen the pool. */
async function info(address: string, c: Cluster): Promise<MarketInfo> {
  const m = await indexed(address);
  if (m && m.legs.length === c.numLegs)
    return { name: fixTeams(m.name, m.category), category: m.category, legs: m.legs.map((l) => fixTeams(l.label, m.category)) };
  const legs = [];
  for (const leg of c.legs.slice(0, c.numLegs)) {
    if (!tickers.has(leg)) tickers.set(leg, (await fetchLegByAddress(conn.rpc, leg))?.ticker ?? leg.slice(0, 6));
    legs.push(tickers.get(leg)!);
  }
  return { name: "Combo", category: "Ordo", legs };
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json", extra: Record<string, string> = {}) {
  res.writeHead(status, { ...CORS, "content-type": type, ...extra });
  res.end(typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body));
}

// Every request costs RPC calls (and PNGs cost CPU), so each IP gets a budget.
const limiter = new RateLimiter(Number(process.env.BLINKS_PER_MINUTE ?? 60));

// Rendering a PNG takes tens of milliseconds; keep recent ones while their price holds.
const pngs = new Map<string, { at: number; png: Buffer }>();
function rendered(key: string, make: () => Buffer): Buffer {
  const hit = pngs.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.png;
  const png = make();
  pngs.set(key, { at: Date.now(), png });
  if (pngs.size > 300) pngs.delete(pngs.keys().next().value!);
  return png;
}

/** What a shared link opens: link-preview tags for X and chat apps, then the app. */
function sharePage(link: ComboLink, c: CardInput, nonce: string): string {
  const to = appComboUrl(app, link);
  const title = escapeXml(c.picks.join(" + "));
  const desc = escapeXml(`${c.game} · ${c.odds ? c.odds.toFixed(2) + "×" : ""} on Ordo. Same-game combos priced as one bet, on Solana devnet with test USDC.`);
  const og = comboCardUrl(base, link, "og");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Ordo</title>
<meta name="description" content="${desc}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Ordo">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:image" content="${escapeXml(og)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${desc}">
<meta name="twitter:image" content="${escapeXml(og)}">
<meta name="theme-color" content="#0d0b26">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0b26;color:#f4f2ff;font:600 16px/1.5 system-ui,sans-serif}a{color:#a586ff}</style>
</head>
<body>
<p>Opening the combo in Ordo… <a href="${escapeXml(to)}">Continue</a></p>
<script nonce="${nonce}">location.replace(${scriptString(to)})</script>
</body>
</html>`;
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", base);
  try {
    if (req.method === "OPTIONS") return send(res, 204, "");
    if (limiter.hit(clientIp(req))) return send(res, 429, { message: "Too many requests. Try again in a minute." });
    if (url.pathname === "/actions.json") return send(res, 200, { rules: [{ pathPattern: "/combo**", apiPath: "/api/actions/combo**" }] });
    if (url.pathname === "/icon.svg") return send(res, 200, ICON, "image/svg+xml");
    const image = /^\/api\/actions\/combo\/(card\.svg|card\.png|og\.png)$/.exec(url.pathname)?.[1];
    const page = url.pathname === "/combo";
    if (url.pathname !== "/api/actions/combo" && !image && !page) return send(res, 404, { message: "not found" });

    const link = parseActionUrl(url.toString());
    const amount = url.searchParams.get("amount");
    if (amount) link.amount = Number(amount);
    const cluster = await fetchCluster(conn.rpc, address(link.cluster));
    if (!cluster) return send(res, 404, { message: "unknown cluster" });
    const live = cluster.live ? await fetchLiveMarket(conn.rpc, address(link.cluster)) : null;
    const now = Math.floor(Date.now() / 1000);

    const about = await info(link.cluster, cluster);
    const { p, odds } = comboPrice(cluster, link.set);
    const card: CardInput = { game: about.name, category: about.category, picks: pickLabels(link.set, cluster, about.legs), odds, chance: p, when: closesAt(cluster.closeTime, now, live ? tradingEnd(cluster, live) : undefined) };
    if (image) {
      const cache = { "cache-control": "public, max-age=60" };
      if (image === "card.svg") return send(res, 200, comboCard(card), "image/svg+xml", cache);
      const png = rendered(`${image}:${link.cluster}:${link.set.toHex()}:${odds?.toFixed(2)}`, () => svgToPng(image === "og.png" ? comboCardWide(card) : comboCard(card), image === "og.png" ? 1200 : 800));
      return send(res, 200, png, "image/png", cache);
    }
    if (page) {
      // Only this response's own redirect script may run; nothing can frame the page.
      const nonce = randomBytes(16).toString("base64");
      const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
      return send(res, 200, sharePage(link, card, nonce), "text/html; charset=utf-8", { "cache-control": "no-store", "content-security-policy": csp });
    }
    if (req.method === "GET") return send(res, 200, describeAction(base, link, cluster, about, now, app, live));
    if (req.method === "POST") {
      const { account } = JSON.parse((await readBody(req, 2048)) || "{}") as { account?: string };
      if (!account || !isAddress(account)) return send(res, 400, { message: "missing or invalid account" });
      const config = await fetchConfig(conn.rpc);
      if (!config) return send(res, 500, { message: "program not initialised" });
      let integratorToken: Address | undefined;
      if (link.ref && link.ref !== account) {
        const ata = await usdcAccount(address(link.ref), config.usdcMint);
        if (await fetchRaw(conn.rpc, ata)) integratorToken = ata;
      }
      const { value: blockhash } = await conn.rpc.getLatestBlockhash().send();
      const out = await buildBuy({ link, account: address(account), cluster, live, clusterAddress: address(link.cluster), config, blockhash, now, integratorToken });
      log("blinks", "built", { cluster: link.cluster, account, amount: link.amount });
      return send(res, 200, { type: "transaction", ...out });
    }
    send(res, 405, { message: "method not allowed" });
  } catch (e) {
    send(res, 400, { message: String(e instanceof Error ? e.message : e) });
  }
}).listen(port);
log("blinks", "listening", { port, base });
