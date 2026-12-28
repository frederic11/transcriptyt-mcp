import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { ApiError, TranscriptytClient } from "./client.js";
import {
  type ChannelMetadata,
  type TranscriptListResponse,
  type TranscriptResponse,
  type TranslatedTranscriptResponse,
  type Truncated,
  type VideoMetadata,
  renderChannelMetadata,
  renderTranscriptList,
  renderVideoMetadata,
  transcriptHeader,
  translationHeader,
  truncateCues,
  truncateJson,
  truncateTextSnippets,
} from "./format.js";
import { CHANNEL_FORMS_HELP, InputError, VIDEO_FORMS_HELP, extractVideoId, normalizeChannelRef } from "./youtube.js";

export const SERVER_NAME = "transcriptyt";
export const DEFAULT_MAX_CHARACTERS = 100_000;
const MAX_MAX_CHARACTERS = 2_000_000;

export interface ServerOptions {
  apiKey: string | undefined;
  apiUrl?: string;
  version: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const READ_ONLY = {
  readOnlyHint: true,
  openWorldHint: true,
  idempotentHint: true,
  destructiveHint: false,
} as const;

const videoParam = z
  .string()
  .min(1)
  .max(2048)
  .describe(`The YouTube video. ${VIDEO_FORMS_HELP}`);

const formatParam = z
  .enum(["text", "json", "srt", "webvtt"])
  .default("text")
  .describe(
    '"text" (default, most compact; best for reading, summarizing or quoting), "json" (snippets with start ' +
      'and duration in seconds, for precise timing), "srt" or "webvtt" (subtitle files, when the user wants one).',
  );

const maxCharactersParam = z
  .number()
  .int()
  .min(1000)
  .max(MAX_MAX_CHARACTERS)
  .default(DEFAULT_MAX_CHARACTERS)
  .describe(
    `Maximum characters of transcript to return (default ${DEFAULT_MAX_CHARACTERS.toLocaleString("en-US")}, ` +
      "roughly 25k tokens or about 1.5-2 hours of speech). Longer output is cut at a whole line with a note. " +
      "Lower it to save context, raise it to get a long video in one call.",
  );

const startSecondsParam = z
  .number()
  .min(0)
  .default(0)
  .describe(
    'Only return captions that start at or after this time in seconds (text and json formats only). Use the value ' +
      "from a truncation note to continue reading a long transcript. Default 0.",
  );

const START_SECONDS_HELP =
  'start_seconds works with format "text" or "json" only. Use one of those to read part of a transcript, ' +
  "or omit start_seconds for the whole SRT/WebVTT file.";

function isSubtitle(format: string): boolean {
  return format === "srt" || format === "webvtt";
}

function text(...parts: string[]): CallToolResult {
  return { content: parts.map((t) => ({ type: "text" as const, text: t })) };
}

function failure(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function withNote(t: Truncated, prefix?: string): CallToolResult {
  const body = prefix ? `${prefix}\n\n${t.body}` : t.body;
  return t.note ? text(body, t.note) : text(body);
}

/** A transcript as text or JSON, from start_seconds on, cut to max_characters. `again` is the call that reads on. */
function renderPart(
  transcript: TranscriptResponse,
  header: string,
  format: string,
  maxCharacters: number,
  startSeconds: number,
  again?: string,
): CallToolResult {
  const snippets = transcript.snippets.filter((s) => s.start >= startSeconds);
  const heading = startSeconds > 0 ? `${header} | from start_seconds=${startSeconds}` : header;
  if (snippets.length === 0) {
    return text(
      `${heading}\n\n` +
        (transcript.snippets.length === 0 ? "(The transcript is empty.)" : "(No captions start at or after start_seconds: this is the end of the transcript.)"),
    );
  }
  if (format === "json") return withNote(truncateJson({ ...transcript, snippets }, maxCharacters, again));
  return withNote(truncateTextSnippets(snippets, maxCharacters, again), heading);
}

export function createServer(options: ServerOptions): McpServer {
  const client = new TranscriptytClient({
    apiKey: options.apiKey,
    apiUrl: options.apiUrl,
    userAgent: `transcriptyt-mcp/${options.version}`,
    timeoutMs: options.timeoutMs,
    fetch: options.fetch,
  });

  const server = new McpServer(
    { name: SERVER_NAME, version: options.version },
    {
      instructions:
        "Tools for YouTube transcripts and metadata via the Transcriptyt API. Use get_transcript to read what is said " +
        "in a video (plain text by default), translate_transcript to read it in a language it has no captions in, " +
        "list_transcripts to see which caption languages exist, get_video_metadata " +
        "for title/channel/length/views/description, and get_channel_metadata for a channel. A translation counts as " +
        "5 requests against the user's Transcriptyt plan and every other call as one, so don't repeat calls needlessly.",
    },
  );

  /** Run a tool body, turning expected errors into isError results. */
  async function run(body: () => Promise<CallToolResult>): Promise<CallToolResult> {
    try {
      return await body();
    } catch (error) {
      if (error instanceof ApiError || error instanceof InputError) return failure(client.scrub(error.message));
      const detail = error instanceof Error ? error.message : String(error);
      process.stderr.write(`transcriptyt-mcp: unexpected error: ${client.scrub(detail)}\n`);
      return failure(client.scrub(`Unexpected error in transcriptyt-mcp: ${detail}. Retry once; if it persists, tell the user.`));
    }
  }

  server.registerTool(
    "get_transcript",
    {
      title: "Get YouTube transcript",
      description:
        "Fetch the transcript (captions) of a YouTube video: what is said in it, with timestamps. " +
        'Default output is plain text, one "[HH:MM:SS.mmm] text" line per caption, preceded by a header line with ' +
        "the video ID, language, language code and whether the captions are auto-generated. " +
        'format "json" returns compact JSON {video_id, language, language_code, is_generated, snippets:[{text, start, duration}]}; ' +
        '"srt" and "webvtt" return subtitle files exactly as the API formats them (no header). ' +
        "Languages are tried in the order given and the first available one is returned; if none exists the tool " +
        "says so, and list_transcripts shows what is available. Output longer than max_characters is cut at a whole " +
        "line with a note telling you how to read on with start_seconds. A request can take up to about 75 seconds " +
        "for uncached videos. Each call (including one with start_seconds) counts as one request against the user's plan.",
      inputSchema: {
        video: z
          .string()
          .min(1)
          .max(2048)
          .describe(`The YouTube video. ${VIDEO_FORMS_HELP} Other youtube.com URLs with a v= parameter also work.`),
        languages: z
          .array(z.string().min(2).max(35))
          .min(1)
          .max(10)
          .default(["en"])
          .describe(
            'Language codes (BCP 47, e.g. "en", "es", "pt-BR", "zh-Hans") in priority order; the first one available is returned. ' +
              'At most 10. Default ["en"]. If unsure which exist, call list_transcripts first.',
          ),
        type: z
          .enum(["any", "manual", "generated"])
          .default("any")
          .describe(
            '"manual" = human-made captions only, "generated" = YouTube auto-generated only, ' +
              '"any" (default) = manual if available, else auto-generated.',
          ),
        format: formatParam,
        preserve_formatting: z
          .boolean()
          .default(false)
          .describe("Keep YouTube's HTML formatting tags (<i>, <b>) in caption text. Default false. Rarely needed; bypasses the API's cache."),
        max_characters: maxCharactersParam,
        start_seconds: startSecondsParam,
      },
      annotations: { title: "Get YouTube transcript", ...READ_ONLY },
    },
    async (args) =>
      run(async () => {
        const { video, languages, type, format, preserve_formatting, max_characters, start_seconds } = args;
        if (start_seconds > 0 && isSubtitle(format)) return failure(START_SECONDS_HELP);
        const request = {
          video_id: video.trim(),
          languages,
          transcript_type: type,
          preserve_formatting,
          // text is rendered here from JSON (identical to the API's text output) so the
          // header can carry the language; SRT/WebVTT come from the API's own formatters.
          format: format === "text" ? "json" : format,
        };

        if (isSubtitle(format)) {
          const response = await client.request("POST", "/api/v1/transcript", request);
          return withNote(truncateCues(response.text, max_characters, format));
        }

        const transcript = await client.postJson<TranscriptResponse>("/api/v1/transcript", request);
        return renderPart(transcript, transcriptHeader(transcript), format, max_characters, start_seconds);
      }),
  );

  server.registerTool(
    "translate_transcript",
    {
      title: "Translate YouTube transcript",
      description:
        "Get the transcript of a YouTube video in a language it has no captions in: a machine translation of its captions, " +
        "with the original timestamps. Use it when get_transcript reports no transcript in the wanted language, or when the " +
        "user asks for a translation. If the video already has captions in that language, get_transcript is better. " +
        "Output formats and cutting work as in get_transcript; the header line names the language translated from. " +
        "Not every language is offered; the error for one that isn't lists those that are. A long video can take over a minute. " +
        "Each call (including one with start_seconds) counts as 5 requests against the user's plan, so prefer a large " +
        "max_characters to reading on in parts.",
      inputSchema: {
        video: videoParam,
        target_language: z
          .string()
          .min(2)
          .max(35)
          .describe('Language to translate into, as a BCP 47 code, e.g. "en", "es", "fr", "pt-BR", "zh-Hans".'),
        source_languages: z
          .array(z.string().min(2).max(35))
          .min(1)
          .max(10)
          .optional()
          .describe(
            "Caption languages to translate from, in priority order. Leave it out to use the language spoken in the video.",
          ),
        format: formatParam,
        max_characters: maxCharactersParam,
        start_seconds: startSecondsParam,
      },
      annotations: { title: "Translate YouTube transcript", ...READ_ONLY },
    },
    async ({ video, target_language, source_languages, format, max_characters, start_seconds }) =>
      run(async () => {
        if (start_seconds > 0 && isSubtitle(format)) return failure(START_SECONDS_HELP);
        const path = "/api/v1/transcript/translate";
        const request = {
          video_id: extractVideoId(video),
          target_language,
          source_languages,
          format: isSubtitle(format) ? format : "json",
        };
        if (isSubtitle(format)) {
          const response = await client.request("POST", path, request);
          return withNote(truncateCues(response.text, max_characters, format));
        }
        const translated = await client.postJson<TranslatedTranscriptResponse>(path, request);
        return renderPart(
          translated,
          translationHeader(translated),
          format,
          max_characters,
          start_seconds,
          "translate_transcript again with the same video and languages",
        );
      }),
  );

  server.registerTool(
    "list_transcripts",
    {
      title: "List available transcripts",
      description:
        "List the transcript (caption) languages available for a YouTube video: language code and name, whether each " +
        "is manual (human-made) or auto-generated, and whether YouTube marks it as translatable. Use it before get_transcript " +
        "when you don't know which languages exist, or after get_transcript reports none in the requested languages. " +
        "Counts as one request against the user's plan.",
      inputSchema: { video: videoParam },
      annotations: { title: "List available transcripts", ...READ_ONLY },
    },
    async ({ video }) =>
      run(async () => {
        const id = extractVideoId(video);
        const list = await client.getJson<TranscriptListResponse>(`/api/v1/transcript/${id}/list`);
        return text(renderTranscriptList(list));
      }),
  );

  server.registerTool(
    "get_video_metadata",
    {
      title: "Get YouTube video metadata",
      description:
        "Get a YouTube video's metadata as text: title, channel name and ID, length, view count, publish date, " +
        "keywords and description (description cut at 2,000 characters). Does not include the transcript; use " +
        "get_transcript for what is said. Counts as one request against the user's plan.",
      inputSchema: { video: videoParam },
      annotations: { title: "Get YouTube video metadata", ...READ_ONLY },
    },
    async ({ video }) =>
      run(async () => {
        const id = extractVideoId(video);
        const metadata = await client.getJson<VideoMetadata>(`/api/v1/metadata/${id}`);
        return text(renderVideoMetadata(metadata));
      }),
  );

  server.registerTool(
    "get_channel_metadata",
    {
      title: "Get YouTube channel metadata",
      description:
        "Get a YouTube channel's metadata as text: name, @handle, channel ID, subscriber count (as YouTube displays it, " +
        "e.g. \"1.2M subscribers\"), video count, country, keywords and description (cut at 2,000 characters). " +
        "Does not list the channel's videos. Counts as one request against the user's plan.",
      inputSchema: {
        channel: z.string().min(1).max(2048).describe(`The YouTube channel. ${CHANNEL_FORMS_HELP}`),
      },
      annotations: { title: "Get YouTube channel metadata", ...READ_ONLY },
    },
    async ({ channel }) =>
      run(async () => {
        const ref = normalizeChannelRef(channel);
        const metadata = await client.getJson<ChannelMetadata>(`/api/v1/channel/${encodeURIComponent(ref).replace(/^%40/, "@")}`);
        return text(renderChannelMetadata(metadata));
      }),
  );

  return server;
}
