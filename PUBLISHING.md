# Publishing transcriptyt-mcp

Steps for the package owner. Run everything from the repository root.

## 0. Before the first release

- **Name.** `transcriptyt-mcp` was free on npm when this package was created (`npm view transcriptyt-mcp` returned
  404). Check again; if it's taken, use `@transcriptyt/mcp` and update `name`, `bin` docs, `server.json`
  (`packages[0].identifier`) and the README snippets.
- **Versions in sync.** `version` must be the same in `package.json`, `server.json` (both `version` and
  `packages[0].version`) and `manifest.json`. `mcpName` in `package.json` must equal `name` in `server.json`
  (`io.github.frederic11/transcriptyt`).

## 1. Check

```bash
npm ci
npm run typecheck
npm test
npm pack --dry-run
```

`npm pack --dry-run` must list only `LICENSE`, `README.md`, `package.json`, `server.json` and `dist/*.js`
(no `src/`, `test/`, `.env` or tarballs).

## 2. Publish to npm

```bash
npm login                    # or: npm adduser
npm publish --access public  # runs typecheck and tests first (prepublishOnly)
npm view transcriptyt-mcp    # confirm
npx -y transcriptyt-mcp      # should print "running on stdio" to stderr; Ctrl+C to stop
```

## 3. Publish to the official MCP Registry

The registry stores only metadata; it checks that the npm package's `mcpName` matches `server.json`, so npm comes
first. Install the publisher CLI (see
[the registry quickstart](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx)):

```bash
brew install mcp-publisher
# or:
curl -L "https://github.com/modelcontextprotocol/registry/releases/latest/download/mcp-publisher_$(uname -s | tr '[:upper:]' '[:lower:]')_$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/').tar.gz" | tar xz mcp-publisher && sudo mv mcp-publisher /usr/local/bin/
```

Then:

```bash
mcp-publisher validate          # checks server.json
mcp-publisher login github      # device flow; sign in as frederic11 (the io.github.frederic11/ namespace)
mcp-publisher publish
curl "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.frederic11/transcriptyt"
```

For later releases: bump the version in all three files, add a CHANGELOG entry, `npm publish`, then
`mcp-publisher publish` again.

## 4. Directories

Checked to exist on 2026-11-27:

| Directory | How to submit |
| --- | --- |
| Official MCP Registry | Step 3 above. Aggregators (including PulseMCP) read from it. |
| PulseMCP | https://www.pulsemcp.com/submit says new submissions are paused and that it picks up servers from the official registry automatically. Nothing to do beyond step 3. |
| mcp.so | https://mcp.so/submit |
| mcpservers.org | https://mcpservers.org/submit (free listing) |
| MCP Market | https://www.mcpmarket.com/submit |
| Glama | https://glama.ai/mcp/servers, "Add Server" button (sign-in required) |
| awesome-mcp-servers | Pull request to https://github.com/punkpeye/awesome-mcp-servers (PRs must include a backlink to the Glama listing, so do Glama first) |

## 5. Optional: Claude Desktop bundle (.mcpb)

`manifest.json` follows MCPB manifest spec 0.3 and passes `npx @anthropic-ai/mcpb validate manifest.json`.
To build a one-click bundle, pack from a clean copy with production dependencies only:

```bash
npm run build
rm -rf /tmp/tyt-mcpb && mkdir /tmp/tyt-mcpb
cp -r dist manifest.json package.json package-lock.json .mcpbignore README.md LICENSE /tmp/tyt-mcpb/
(cd /tmp/tyt-mcpb && npm ci --omit=dev --ignore-scripts && npx -y @anthropic-ai/mcpb pack . transcriptyt-0.1.0.mcpb)
```

Attach the `.mcpb` to a GitHub release. To list it in the registry too, add a second `packages` entry with
`"registryType": "mcpb"`, the release download URL as `identifier`, and `fileSha256` (`shasum -a 256 <file>`).
