# Changelog

## 0.1.0 (unreleased)

First release.

- Tools: `get_transcript` (text, JSON, SRT, WebVTT; language priority; manual/generated; `max_characters` and
  `start_seconds` for long videos), `translate_transcript`, `list_transcripts`, `get_video_metadata`, `get_channel_metadata`.
- API key from `TRANSCRIPTYT_API_KEY`; the server starts without one and explains how to set it.
- API errors (401, 403, 404, 429, 451, 502, 503, 504), network errors and 90-second timeouts returned as tool errors
  with next steps.
- `server.json` for the official MCP registry and an MCPB `manifest.json` for Claude Desktop.
