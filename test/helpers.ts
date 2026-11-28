import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { vi } from "vitest";

import { createServer } from "../src/server.js";

export const API_KEY = "ak_test_SECRET_1234567890abcdef";
export const API_URL = "https://api.example.test";

export interface Reply {
  status?: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

export function reply(r: Reply): Response {
  const isText = r.text !== undefined;
  const body = isText ? r.text! : JSON.stringify(r.body ?? {});
  return new Response(body, {
    status: r.status ?? 200,
    headers: { "content-type": isText ? "text/plain; charset=utf-8" : "application/json", ...r.headers },
  });
}

export type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;

export async function connect(options: { apiKey?: string | undefined; fetch: FetchMock; timeoutMs?: number }) {
  const server = createServer({
    apiKey: "apiKey" in options ? options.apiKey : API_KEY,
    apiUrl: API_URL,
    version: "9.9.9-test",
    fetch: options.fetch as unknown as typeof fetch,
    timeoutMs: options.timeoutMs,
  });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    async call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
      return (await client.callTool({ name, arguments: args })) as CallToolResult;
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}

export function textOf(result: CallToolResult): string {
  return result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
}

/** The request the mock received: [url, init]. */
export function lastRequest(mock: FetchMock): { url: string; init: RequestInit } {
  const call = mock.mock.calls[mock.mock.calls.length - 1]!;
  return { url: String(call[0]), init: call[1] ?? {} };
}

export const TRANSCRIPT = {
  video_id: "dQw4w9WgXcQ",
  language: "English",
  language_code: "en",
  is_generated: false,
  snippets: [
    { text: "We're no strangers to love", start: 18.64, duration: 3.24 },
    { text: "You know the rules and so do I", start: 22.64, duration: 4.32 },
    { text: "A full commitment's what I'm thinking of", start: 27.04, duration: 4.0 },
  ],
};
