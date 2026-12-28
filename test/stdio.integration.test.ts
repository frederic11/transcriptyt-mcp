/**
 * Spawns the built server (dist/index.js) over stdio with the SDK client and
 * points it at a local mock of the API. `npm test` builds first (pretest).
 */
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TRANSCRIPT } from "./helpers.js";

const SERVER_PATH = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const KEY = "ak_integration_SECRET_key";

interface Seen {
  method: string;
  url: string;
  authorization: string | undefined;
  userAgent: string | undefined;
  body: string;
}

let http: Server;
let baseUrl: string;
const seen: Seen[] = [];

beforeAll(async () => {
  http = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      seen.push({
        method: req.method ?? "",
        url: req.url ?? "",
        authorization: req.headers.authorization,
        userAgent: req.headers["user-agent"],
        body,
      });
      if (req.headers.authorization !== `Bearer ${KEY}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized", message: "API key not found", detail: null, upgrade_url: null }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/transcript") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(TRANSCRIPT));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "NotFound", message: "Not found", detail: null, upgrade_url: null }));
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => http.close(() => resolve()));
});

async function spawnClient(env: Record<string, string>) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && !entry[0].startsWith("TRANSCRIPTYT_"),
    ),
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    env: { ...inherited, ...env },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const client = new Client({ name: "integration-test", version: "1.0.0" });
  await client.connect(transport);
  return { client, stderr: () => stderr };
}

function textOf(result: CallToolResult): string {
  return result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
}

describe("stdio server", () => {
  it("lists tools and fetches a transcript from the API", async () => {
    const { client, stderr } = await spawnClient({ TRANSCRIPTYT_API_KEY: KEY, TRANSCRIPTYT_API_URL: baseUrl });
    try {
      expect(client.getServerVersion()?.name).toBe("transcriptyt");
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(5);

      const result = (await client.callTool({
        name: "get_transcript",
        arguments: { video: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", languages: ["en", "de"] },
      })) as CallToolResult;
      expect(result.isError).toBeFalsy();
      expect(textOf(result)).toContain("Transcript of video dQw4w9WgXcQ | English (en)");
      expect(textOf(result)).toContain("[00:00:18.640] We're no strangers to love");
      expect(textOf(result)).not.toContain(KEY);

      const request = seen[seen.length - 1]!;
      expect(request.method).toBe("POST");
      expect(request.authorization).toBe(`Bearer ${KEY}`);
      expect(request.userAgent).toMatch(/^transcriptyt-mcp\/\d+\.\d+\.\d+/);
      expect(JSON.parse(request.body)).toMatchObject({ languages: ["en", "de"], format: "json" });
      expect(stderr()).not.toContain(KEY);
    } finally {
      await client.close();
    }
  });

  it("starts without a key, lists tools, and explains how to set one", async () => {
    const before = seen.length;
    const { client, stderr } = await spawnClient({ TRANSCRIPTYT_API_URL: baseUrl });
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "get_channel_metadata",
        "get_transcript",
        "get_video_metadata",
        "list_transcripts",
        "translate_transcript",
      ]);
      const result = (await client.callTool({ name: "get_video_metadata", arguments: { video: "dQw4w9WgXcQ" } })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("TRANSCRIPTYT_API_KEY");
      expect(seen.length).toBe(before);
      expect(stderr()).toContain("TRANSCRIPTYT_API_KEY is not set");
    } finally {
      await client.close();
    }
  });

  it("maps a 401 from the API", async () => {
    const { client } = await spawnClient({ TRANSCRIPTYT_API_KEY: "ak_wrong_key", TRANSCRIPTYT_API_URL: baseUrl });
    try {
      const result = (await client.callTool({ name: "get_transcript", arguments: { video: "dQw4w9WgXcQ" } })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("rejected the API key (401 Unauthorized)");
      expect(textOf(result)).not.toContain("ak_wrong_key");
    } finally {
      await client.close();
    }
  });
});
