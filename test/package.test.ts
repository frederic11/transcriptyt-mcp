import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));

describe("release metadata", () => {
  const pkg = read("package.json");
  const server = read("server.json");
  const manifest = read("manifest.json");

  it("keeps versions in sync", () => {
    expect(server.version).toBe(pkg.version);
    expect(server.packages[0].version).toBe(pkg.version);
    expect(manifest.version).toBe(pkg.version);
  });

  it("matches the registry name and npm identifier", () => {
    expect(server.name).toBe(pkg.mcpName);
    expect(server.packages[0].identifier).toBe(pkg.name);
    expect(server.description.length).toBeLessThanOrEqual(100);
  });

  it("lists the same tools in the bundle manifest", () => {
    expect(manifest.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "get_channel_metadata",
      "get_transcript",
      "get_video_metadata",
      "list_transcripts",
      "translate_transcript",
    ]);
  });
});
