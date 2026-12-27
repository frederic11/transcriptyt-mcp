import type { AddressInfo } from "node:net";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { type HostedOptions, createHostedServer } from "../src/http.js";
import { type FetchMock, TRANSCRIPT, reply } from "./helpers.js";

const RESOURCE = "https://mcp.example.test/mcp";
type SigningKey = Parameters<SignJWT["sign"]>[0];
const ISSUER = "https://clerk.example.test";
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let stranger: typeof pair;
let keys: ReturnType<typeof createLocalJWKSet>;
const closers: (() => void)[] = [];

beforeAll(async () => {
  pair = await generateKeyPair("RS256", { extractable: true });
  stranger = await generateKeyPair("RS256");
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});
afterEach(() => closers.splice(0).forEach((close) => close()));

function token(o: { sub?: string; aud?: string; iss?: string; typ?: string; exp?: string; key?: SigningKey } = {}) {
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "k1", typ: o.typ ?? "at+jwt" })
    .setSubject(o.sub ?? "user_1")
    .setAudience(o.aud ?? RESOURCE)
    .setIssuer(o.iss ?? ISSUER)
    .setExpirationTime(o.exp ?? "1h")
    .sign(o.key ?? pair.privateKey);
}

async function start(options: Partial<HostedOptions> = {}) {
  const api: FetchMock = vi.fn<typeof fetch>(async () => reply({ body: TRANSCRIPT }));
  const server = createHostedServer({
    resourceUrl: RESOURCE, issuer: ISSUER, apiUrl: "https://api.example.test", version: "9.9.9", keys,
    fetch: api as unknown as typeof fetch, ...options,
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  return { api, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
const CALL = JSON.stringify({
  jsonrpc: "2.0", id: 1, method: "tools/call",
  params: { name: "get_transcript", arguments: { video: "dQw4w9WgXcQ" } },
});
function post(url: string, body: string, bearer?: string, headers: Record<string, string> = {}) {
  return fetch(`${url}/mcp`, {
    method: "POST", body,
    headers: {
      "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...headers,
    },
  });
}

describe("hosted server", () => {
  it("serves a real MCP client that signed in", async () => {
    const { api, url } = await start();
    const bearer = await token();
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
    }));
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(4);
    for (const tool of tools) expect(tool.annotations).toMatchObject({ title: expect.any(String), readOnlyHint: true });
    const result = await client.callTool({ name: "get_transcript", arguments: { video: "dQw4w9WgXcQ" } });
    expect(JSON.stringify(result.content)).toContain("no strangers to love");
    expect(new Headers(api.mock.calls[0]![1]!.headers).get("authorization")).toBe(`Bearer ${bearer}`);
    await client.close();
  });

  it("tells apps where to sign in", async () => {
    const { url } = await start();
    const response = await post(url, LIST);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"',
    );
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      expect(await (await fetch(url + path)).json()).toMatchObject({ resource: RESOURCE, authorization_servers: [ISSUER] });
    }
  });

  it("rejects tokens that are not for it", async () => {
    const { api, url } = await start();
    const bad = await Promise.all([
      token({ key: stranger.privateKey }), token({ aud: "https://other.test/mcp" }),
      token({ iss: "https://other.test" }), token({ typ: "JWT" }), token({ exp: "-1h" }), token({ sub: "mch_1" }),
    ]);
    for (const bearer of [...bad, "junk", "eyJhbGciOiJub25lIn0.e30."]) {
      const response = await post(url, CALL, bearer);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("invalid_token");
    }
    expect(api).not.toHaveBeenCalled();
  });

  it("answers 503, not 401, when Clerk's keys can't be loaded", async () => {
    const { url } = await start({ keys: async () => { throw new TypeError("fetch failed"); } });
    expect((await post(url, LIST, await token())).status).toBe(503);
  });

  it("accepts an API key and asks for a new one when the API refuses it", async () => {
    const { api, url } = await start();
    expect((await post(url, CALL, "ak_test_1234567890")).status).toBe(200);
    api.mockResolvedValueOnce(reply({ status: 401, body: { error: "Unauthorized", message: "revoked" } }));
    const response = await post(url, CALL, "ak_test_1234567890");
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("ak_test");
  });

  it("never mixes up people calling at the same time", async () => {
    const { url } = await start({
      fetch: (async (_url: unknown, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get("authorization")!;
        const sub = JSON.parse(Buffer.from(auth.split(".")[1]!, "base64url").toString()).sub as string;
        await new Promise((done) => setTimeout(done, Math.random() * 20));
        return reply({ body: { ...TRANSCRIPT, snippets: [{ text: `for ${sub}.`, start: 0, duration: 1 }] } });
      }) as typeof fetch,
    });
    await Promise.all(Array.from({ length: 60 }, async (_, n) => {
      const text = await (await post(url, CALL, await token({ sub: `user_${n}` }))).text();
      expect(text).toContain(`for user_${n}.`);
    }));
  });

  it("forwards the caller's address only when told to", async () => {
    const ip = { "CF-Connecting-IP": "203.0.113.7" };
    for (const forwardClientIp of [false, true]) {
      const { api, url } = await start({ forwardClientIp });
      await post(url, CALL, await token(), ip);
      expect(new Headers(api.mock.calls[0]![1]!.headers).get("cf-connecting-ip")).toBe(forwardClientIp ? "203.0.113.7" : null);
    }
  });

  it("handles other requests plainly", async () => {
    const { url } = await start();
    const bearer = await token();
    expect((await fetch(`${url}/mcp`)).status).toBe(405);
    expect((await fetch(`${url}/other`)).status).toBe(404);
    expect((await fetch(`${url}/health`)).status).toBe(200);
    expect((await fetch(`${url}/mcp`, { method: "OPTIONS" })).headers.get("access-control-allow-headers")).toContain("Authorization");
    expect((await post(url, "{not json", bearer)).status).toBe(400);
    expect((await post(url, " ".repeat(300 * 1024), bearer)).status).toBe(413);
  });
});
