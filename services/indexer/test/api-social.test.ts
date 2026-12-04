import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPair, getAddressFromPublicKey, signBytes } from "@solana/kit";
import type { Rpc } from "@predictorial/sdk";
import { serve } from "../src/api";
import { signedText, Social } from "../src/social";
import { Store } from "../src/store";

// An RPC that never answers: the market list stays empty, the social routes don't need it.
const rpc = new Proxy({}, { get: () => () => ({ send: () => new Promise(() => {}) }) }) as unknown as Rpc;
let base = "";
let server: ReturnType<typeof serve>;

beforeAll(async () => {
  server = serve(0, rpc, new Store(), new Social());
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("social routes", () => {
  it("answers the browser's preflight", async () => {
    const r = await fetch(base + "/names", { method: "OPTIONS" });
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-methods")).toContain("POST");
    expect(r.headers.get("access-control-allow-headers")).toContain("content-type");
  });

  it("sets a signed username and reads it back, and explains bad requests", async () => {
    const keys = await generateKeyPair();
    const address = await getAddressFromPublicKey(keys.publicKey);
    const at = Math.floor(Date.now() / 1000);
    const signature = Buffer.from(await signBytes(keys.privateKey, new TextEncoder().encode(signedText.name(address, "Tester_1", at)))).toString("base64");
    const ok = await post("/names", { address, name: "Tester_1", at, signature });
    expect(ok.status).toBe(200);
    expect(await (await fetch(`${base}/names/${address}`)).json()).toEqual({ address, name: "Tester_1" });
    const profile = await (await fetch(`${base}/bettors/${address}`)).json();
    expect(profile).toMatchObject({ owner: address, name: "Tester_1", bets: [], groups: [] });

    const bad = await post("/names", "{nope");
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/JSON/);
    const missing = await post("/names", { address });
    expect(missing.status).toBe(400);
    const forged = await post("/names", { address, name: "Other", at, signature });
    expect(forged.status).toBe(401);
    const huge = await post("/names", { address, name: "x".repeat(10_000), at, signature });
    expect(huge.status).toBe(413);
    expect((await fetch(`${base}/groups/missing`)).status).toBe(404);
  });

  it("slows down a client that posts too often", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 25; i++) codes.push((await post("/groups/x/join", {})).status);
    expect(codes).toContain(429);
  });
});
