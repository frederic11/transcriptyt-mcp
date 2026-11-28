#!/usr/bin/env node
/**
 * transcriptyt-mcp: an MCP server (stdio) for the Transcriptyt API.
 * stdout is the MCP channel, so everything else goes to stderr.
 */
import { readFileSync } from "node:fs";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { DEFAULT_API_URL } from "./client.js";
import { createServer } from "./server.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};

function log(message: string): void {
  process.stderr.write(`transcriptyt-mcp: ${message}\n`);
}

async function main(): Promise<void> {
  const apiKey = process.env.TRANSCRIPTYT_API_KEY?.trim() || undefined;
  const apiUrl = process.env.TRANSCRIPTYT_API_URL?.trim() || DEFAULT_API_URL;

  const server = createServer({ apiKey, apiUrl, version });
  await server.connect(new StdioServerTransport());

  log(`v${version} running on stdio (API: ${apiUrl})`);
  if (!apiKey) {
    log(
      "TRANSCRIPTYT_API_KEY is not set: tools are listed, but every call will return setup instructions. " +
        "Get a key at https://transcriptyt.com.",
    );
  }

  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  log(`fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
