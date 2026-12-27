#!/usr/bin/env node
/**
 * The hosted server: the same tools over Streamable HTTP, for people who connect by
 * signing in. Stateless: each request carries its own token and gets its own server,
 * so nothing is shared between people.
 *
 * Accepts a Clerk access token issued for MCP_RESOURCE_URL, or a Transcriptyt API key.
 * Either is passed to the Transcriptyt API, which checks it again and counts the quota.
 */
import { readFileSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer as createHttpServer } from "node:http";
import { pathToFileURL } from "node:url";

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { type JWTVerifyGetKey, createRemoteJWKSet, errors, jwtVerify } from "jose";

import { DEFAULT_API_URL } from "./client.js";
import { createServer } from "./server.js";

const MAX_BODY_BYTES = 256 * 1024;
const SCOPE = "profile";

export interface HostedOptions {
  /** Public URL of this server's MCP endpoint, exactly as registered in Clerk. */
  resourceUrl: string;
  /** Clerk Frontend API URL. */
  issuer: string;
  apiUrl?: string;
  version: string;
  /** Pass the caller's address to the API. Only for an API reached without Cloudflare. */
  forwardClientIp?: boolean;
  fetch?: typeof fetch;
  keys?: JWTVerifyGetKey;
}

type Verdict = "ok" | "invalid" | "unavailable";

export function createHostedServer(options: HostedOptions): Server {
  const resource = new URL(options.resourceUrl);
  const issuer = options.issuer.replace(/\/+$/, "");
  const metadataPath = `/.well-known/oauth-protected-resource${resource.pathname}`;
  const metadata = {
    resource: options.resourceUrl,
    authorization_servers: [issuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Transcriptyt",
    resource_documentation: "https://transcriptyt.com",
  };
  const keys = options.keys ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  const apiFetch = options.fetch ?? globalThis.fetch;

  async function check(token: string): Promise<Verdict> {
    if (/^ak_[\w-]{8,500}$/.test(token)) return "ok"; // an API key: only the API can judge it
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer,
        audience: options.resourceUrl,
        algorithms: ["RS256"],
        typ: "at+jwt",
        requiredClaims: ["exp", "sub"],
        clockTolerance: 5,
      });
      return payload.sub?.startsWith("user_") ? "ok" : "invalid";
    } catch (error) {
      const code = error instanceof errors.JOSEError ? error.code : "";
      // The token is at fault, or Clerk's keys couldn't be loaded. A 401 for the
      // second would make every app throw away a good sign-in.
      return /^ERR_(JWT|JWS|JOSE_ALG|JOSE_NOT|JWKS_NO_MATCHING)/.test(code) ? "invalid" : "unavailable";
    }
  }

  function unauthorized(hadToken: boolean): Response {
    const challenge =
      `Bearer resource_metadata="${resource.origin}${metadataPath}", scope="${SCOPE}"` +
      (hadToken ? ', error="invalid_token", error_description="The access token or API key is invalid or expired"' : "");
    return json(401, { error: hadToken ? "invalid_token" : "unauthorized" }, { "WWW-Authenticate": challenge });
  }

  async function handleMcp(request: IncomingMessage): Promise<Response> {
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { Allow: "POST, OPTIONS" });
    const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
    if (!token) return unauthorized(false);
    const verdict = await check(token);
    if (verdict === "invalid") return unauthorized(true);
    if (verdict === "unavailable") return json(503, { error: "temporarily_unavailable" }, { "Retry-After": "5" });

    const body = await readBody(request);
    if (body === undefined) return json(413, { error: "request_too_large" });

    const clientIp = request.headers["cf-connecting-ip"];
    let rejected = false; // the API refused the token (a revoked API key, say)
    const server = createServer({
      apiKey: token,
      apiUrl: options.apiUrl,
      version: options.version,
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (options.forwardClientIp && typeof clientIp === "string") headers.set("CF-Connecting-IP", clientIp);
        const response = await apiFetch(input, { ...init, headers });
        if (response.status === 401) rejected = true;
        return response;
      },
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(
        new Request(options.resourceUrl, { method: "POST", headers: plainHeaders(request), body }),
      );
      const text = await response.text();
      // Only an HTTP 401 makes an app sign the person in again.
      if (rejected) return unauthorized(true);
      return new Response(text || null, { status: response.status, headers: response.headers });
    } finally {
      await server.close();
    }
  }

  async function handle(request: IncomingMessage): Promise<Response> {
    const path = (request.url ?? "/").split("?", 1)[0];
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    if (path === "/health") return json(200, { status: "ok", version: options.version });
    if (path === metadataPath || path === "/.well-known/oauth-protected-resource") return json(200, metadata);
    if (path === resource.pathname) return handleMcp(request);
    return json(404, { error: "not_found" });
  }

  return createHttpServer((request, response) => {
    handle(request)
      .catch((error: unknown) => {
        process.stderr.write(`transcriptyt-mcp: request failed: ${error instanceof Error ? error.name : "unknown"}\n`);
        return json(500, { error: "internal_error" });
      })
      .then((result) => send(response, result))
      .catch(() => response.destroy());
  });
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

function plainHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const name of ["accept", "content-type", "mcp-protocol-version"]) {
    const value = request.headers[name];
    if (typeof value === "string") headers.set(name, value);
  }
  return headers;
}

/** The body, or undefined when it is over the limit. */
async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    else if (size > 4 * MAX_BODY_BYTES) return undefined;
  }
  return size > MAX_BODY_BYTES ? undefined : Buffer.concat(chunks).toString("utf8");
}

async function send(response: ServerResponse, result: Response): Promise<void> {
  // Browser-based clients call this from other origins. Tokens are sent explicitly,
  // never as cookies, so any origin may.
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, MCP-Protocol-Version");
  response.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate, Retry-After");
  response.setHeader("Cache-Control", "no-store");
  result.headers.forEach((value, name) => response.setHeader(name, value));
  response.writeHead(result.status);
  response.end(Buffer.from(await result.arrayBuffer()));
}

function main(): void {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  const { MCP_RESOURCE_URL, CLERK_ISSUER, TRANSCRIPTYT_API_URL, FORWARD_CLIENT_IP, PORT } = process.env;
  if (!MCP_RESOURCE_URL || !CLERK_ISSUER) {
    process.stderr.write("transcriptyt-mcp: set MCP_RESOURCE_URL and CLERK_ISSUER\n");
    process.exit(1);
  }
  const server = createHostedServer({
    resourceUrl: MCP_RESOURCE_URL,
    issuer: CLERK_ISSUER,
    apiUrl: TRANSCRIPTYT_API_URL || DEFAULT_API_URL,
    forwardClientIp: FORWARD_CLIENT_IP === "true",
    version,
  });
  server.requestTimeout = 30_000; // receiving a request, not answering it
  server.listen(Number(PORT) || 8080, () => process.stderr.write(`transcriptyt-mcp: v${version} serving ${MCP_RESOURCE_URL}\n`));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.close(() => process.exit(0)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
