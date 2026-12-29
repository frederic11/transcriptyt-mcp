# Hosted server

`src/http.ts` serves the same tools over Streamable HTTP, so people connect by signing in
instead of pasting a key. It is live at `https://mcp.transcriptyt.com/mcp`. The npm package and `TRANSCRIPTYT_API_KEY`
don't change.

## How it works

- An app calls `/mcp`, gets a 401 that points to `/.well-known/oauth-protected-resource/mcp`,
  and signs the person in with Clerk. Clerk's token is valid for this server's URL only, for a day.
- The server checks the token with Clerk's public keys and passes it to the Transcriptyt API,
  which checks it again and counts the request on that person's plan. A Transcriptyt API key
  works in place of a token.
- It keeps no sessions and no data, and doesn't log tokens or tool input.

## Settings

| Variable               | Purpose                                                                          |
| ---------------------- | -------------------------------------------------------------------------------- |
| `MCP_RESOURCE_URL`     | Public URL, e.g. `https://mcp.transcriptyt.com/mcp`. Must match Clerk exactly     |
| `CLERK_ISSUER`         | Clerk's Frontend API URL                                                         |
| `TRANSCRIPTYT_API_URL` | API address (default `https://api.transcriptyt.com`)                             |
| `FORWARD_CLIENT_IP`    | `true` only if the API is reached directly, not through Cloudflare               |
| `PORT`                 | Default 8080                                                                     |

## Going live

1. Clerk: Agents, MCP servers, add the URL. Keep access tokens in JWT form. Try a development
   instance first.
2. API: set `MCP_RESOURCE_URL` and `CLERK_ISSUER` to the same values and deploy it.
3. Deploy this repository's `Dockerfile` at the URL. Health check: `/health`.
4. Run `clerk agents mcp check <url>`, then connect Claude, ChatGPT, Cursor and VS Code.
5. `server.json` lists the address; publish it to the MCP registry:

   ```json
   "remotes": [{ "type": "streamable-http", "url": "https://mcp.transcriptyt.com/mcp" }]
   ```

6. Submit to Claude's directory (needs this server live, a public documentation page, a privacy
   policy and a support contact) and to the other directories.
