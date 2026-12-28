import { afterEach, describe, expect, it, vi } from "vitest";

import { API_KEY, API_URL, TRANSCRIPT, type FetchMock, connect, lastRequest, reply, textOf } from "./helpers.js";

let session: Awaited<ReturnType<typeof connect>> | undefined;

async function setup(fetchMock: FetchMock, options: { apiKey?: string | undefined; timeoutMs?: number } = {}) {
  session = await connect({ fetch: fetchMock, ...options });
  return session;
}

afterEach(async () => {
  await session?.close();
  session = undefined;
});

function mockReply(r: Parameters<typeof reply>[0]): FetchMock {
  return vi.fn<typeof fetch>(async () => reply(r));
}

describe("tool listing", () => {
  it("lists the five read-only tools", async () => {
    const s = await setup(mockReply({ body: {} }));
    const { tools } = await s.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_channel_metadata",
      "get_transcript",
      "get_video_metadata",
      "list_transcripts",
      "translate_transcript",
    ]);
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true, idempotentHint: true });
      expect(tool.description!.length).toBeGreaterThan(80);
    }
    const transcript = tools.find((t) => t.name === "get_transcript")!;
    expect(Object.keys(transcript.inputSchema.properties ?? {}).sort()).toEqual([
      "format",
      "languages",
      "max_characters",
      "preserve_formatting",
      "start_seconds",
      "type",
      "video",
    ]);
    expect(transcript.inputSchema.required).toEqual(["video"]);
  });
});

describe("get_transcript", () => {
  it("renders text with a header from one JSON request", async () => {
    const fetchMock = mockReply({ body: TRANSCRIPT });
    const s = await setup(fetchMock);
    const result = await s.call("get_transcript", { video: "https://youtu.be/dQw4w9WgXcQ" });

    expect(result.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, init } = lastRequest(fetchMock);
    expect(url).toBe(`${API_URL}/api/v1/transcript`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      video_id: "https://youtu.be/dQw4w9WgXcQ",
      languages: ["en"],
      transcript_type: "any",
      preserve_formatting: false,
      format: "json",
    });
    const text = textOf(result);
    expect(text).toBe(
      "Transcript of video dQw4w9WgXcQ | English (en) | manual (human-made), 3 snippets, ends at 0:31\n\n" +
        "[00:00:18.640] We're no strangers to love\n" +
        "[00:00:22.640] You know the rules and so do I\n" +
        "[00:00:27.040] A full commitment's what I'm thinking of",
    );
  });

  it("sends the Authorization, User-Agent and JSON headers", async () => {
    const fetchMock = mockReply({ body: TRANSCRIPT });
    const s = await setup(fetchMock);
    await s.call("get_transcript", { video: "dQw4w9WgXcQ" });
    const headers = lastRequest(fetchMock).init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(headers["User-Agent"]).toBe("transcriptyt-mcp/9.9.9-test");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(lastRequest(fetchMock).init.signal).toBeInstanceOf(AbortSignal);
  });

  it("passes languages, type and preserve_formatting through", async () => {
    const fetchMock = mockReply({ body: { ...TRANSCRIPT, language: "Español", language_code: "es", is_generated: true } });
    const s = await setup(fetchMock);
    const result = await s.call("get_transcript", {
      video: "dQw4w9WgXcQ",
      languages: ["es", "en"],
      type: "generated",
      preserve_formatting: true,
    });
    expect(JSON.parse(String(lastRequest(fetchMock).init.body))).toMatchObject({
      languages: ["es", "en"],
      transcript_type: "generated",
      preserve_formatting: true,
    });
    expect(textOf(result)).toContain("| Español (es) | auto-generated,");
  });

  it("returns compact JSON for format=json", async () => {
    const fetchMock = mockReply({ body: TRANSCRIPT });
    const s = await setup(fetchMock);
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ", format: "json" });
    expect(result.content).toHaveLength(1);
    const body = textOf(result);
    expect(JSON.parse(body)).toEqual(TRANSCRIPT);
    expect(body).not.toContain("\n");
  });

  it.each(["srt", "webvtt"] as const)("returns the API's own %s output", async (format) => {
    const file = format === "srt" ? "1\n00:00:18,640 --> 00:00:21,880\nWe're no strangers to love\n" : "WEBVTT\n\n00:00:18.640 --> 00:00:21.880\nWe're no strangers to love\n";
    const fetchMock = mockReply({ text: file });
    const s = await setup(fetchMock);
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ", format });
    expect(JSON.parse(String(lastRequest(fetchMock).init.body)).format).toBe(format);
    expect(textOf(result)).toBe(file);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("filters by start_seconds", async () => {
    const s = await setup(mockReply({ body: TRANSCRIPT }));
    const text = textOf(await s.call("get_transcript", { video: "dQw4w9WgXcQ", start_seconds: 22.64 }));
    expect(text).toContain("from start_seconds=22.64");
    expect(text).not.toContain("strangers");
    expect(text).toContain("[00:00:22.640] You know the rules");
  });

  it("says when start_seconds is past the end", async () => {
    const s = await setup(mockReply({ body: TRANSCRIPT }));
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ", start_seconds: 9999 });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("end of the transcript");
  });

  it("rejects start_seconds with srt without calling the API", async () => {
    const fetchMock = mockReply({ text: "" });
    const s = await setup(fetchMock);
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ", format: "srt", start_seconds: 10 });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("truncates long text with a note on how to continue", async () => {
    const snippets = Array.from({ length: 500 }, (_, i) => ({ text: `line number ${i} of a long video`, start: i * 2, duration: 2 }));
    const s = await setup(mockReply({ body: { ...TRANSCRIPT, snippets } }));
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ", max_characters: 1000 });
    expect(result.isError).toBeFalsy();
    expect(result.content).toHaveLength(2);
    const [body, note] = result.content.map((c) => (c.type === "text" ? c.text : ""));
    const transcriptPart = body!.split("\n\n")[1]!;
    expect(transcriptPart.length).toBeLessThanOrEqual(1000);
    expect(transcriptPart.endsWith("of a long video")).toBe(true);
    expect(note).toMatch(/^\[Truncated: showing [\d,]+ of [\d,]+ characters \([\d,]+ cut\)/);
    const resume = Number(/start_seconds=(\d+(?:\.\d+)?)/.exec(note!)![1]);
    const lastShown = Number(/line number (\d+)/.exec(transcriptPart.split("\n").pop()!)![1]);
    expect(resume).toBe((lastShown + 1) * 2);
  });

  it("truncates JSON at whole snippets and keeps it valid", async () => {
    const snippets = Array.from({ length: 500 }, (_, i) => ({ text: `snippet ${i}`, start: i, duration: 1 }));
    const s = await setup(mockReply({ body: { ...TRANSCRIPT, snippets } }));
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ", format: "json", max_characters: 2000 });
    const [body, note] = result.content.map((c) => (c.type === "text" ? c.text : ""));
    expect(body!.length).toBeLessThanOrEqual(2000);
    const parsed = JSON.parse(body!) as { snippets: unknown[] };
    expect(parsed.snippets.length).toBeGreaterThan(0);
    expect(parsed.snippets.length).toBeLessThan(500);
    expect(note).toContain(`start_seconds=${parsed.snippets.length}`);
  });

  it("truncates SRT at whole cues", async () => {
    const cues = Array.from({ length: 200 }, (_, i) => `${i + 1}\n00:00:0${i % 10},000 --> 00:00:0${i % 10},500\ncue ${i}`);
    const s = await setup(mockReply({ text: cues.join("\n\n") + "\n" }));
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ", format: "srt", max_characters: 1000 });
    const [body, note] = result.content.map((c) => (c.type === "text" ? c.text : ""));
    expect(body!.length).toBeLessThanOrEqual(1000);
    expect(body!.endsWith(`cue ${body!.split("\n\n").length - 1}`)).toBe(true);
    expect(note).toContain("SRT output ends early");
  });

  it("rejects too many languages before calling the API", async () => {
    const fetchMock = mockReply({ body: TRANSCRIPT });
    const s = await setup(fetchMock);
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ", languages: Array(11).fill("en") });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("translate_transcript", () => {
  const TRANSLATED = { ...TRANSCRIPT, is_generated: true, source_language: "French (auto-generated)", source_language_code: "fr", is_translated: true };
  const args = { video: "https://youtu.be/dQw4w9WgXcQ", target_language: "en" };

  it("names both languages and leaves the source to the API", async () => {
    const fetchMock = mockReply({ body: TRANSLATED });
    const s = await setup(fetchMock);
    const result = await s.call("translate_transcript", args);
    const { url, init } = lastRequest(fetchMock);
    expect(url).toBe(`${API_URL}/api/v1/transcript/translate`);
    expect(JSON.parse(String(init.body))).toEqual({ video_id: "dQw4w9WgXcQ", target_language: "en", format: "json" });
    expect(textOf(result)).toMatch(
      /^Transcript of video dQw4w9WgXcQ \| English \(en\) \| machine translation from French \(auto-generated\) \(fr\), 3 snippets, ends at 0:31\n\n\[00:00:18\.640\] We're/,
    );
  });

  it("passes the source languages and returns subtitle files as they are", async () => {
    const fetchMock = mockReply({ text: "1\n00:00:01,000 --> 00:00:02,000\nhello" });
    const s = await setup(fetchMock);
    const result = await s.call("translate_transcript", { ...args, source_languages: ["fr"], format: "srt" });
    expect(JSON.parse(String(lastRequest(fetchMock).init.body))).toMatchObject({ source_languages: ["fr"], format: "srt" });
    expect(textOf(result)).toBe("1\n00:00:01,000 --> 00:00:02,000\nhello");
  });

  it.each(["text", "json"])("says how to read on when %s output is cut", async (format) => {
    const snippets = Array.from({ length: 100 }, (_, i) => ({ text: "x".repeat(50), start: i, duration: 1 }));
    const s = await setup(mockReply({ body: { ...TRANSLATED, snippets } }));
    const text = textOf(await s.call("translate_transcript", { ...args, format, max_characters: 1000 }));
    expect(text).toMatch(/translate_transcript again with the same video and languages and start_seconds=\d+/);
    expect(text).not.toContain("get_transcript");
  });

  it.each([
    ["NotFound", 404, /isn't switched on/],
    ["UnsupportedLanguage", 400, /Translation is available into: de, en/],
    ["TranslationFailed", 502, /translation could not be completed/],
  ])("explains %s", async (code, status, pattern) => {
    const s = await setup(mockReply({ status, body: errorBody(code, "Translation is available into: de, en") }));
    const result = await s.call("translate_transcript", args);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(pattern);
  });
});

describe("list_transcripts", () => {
  it("lists languages, manual first, from the 11-character ID", async () => {
    const fetchMock = mockReply({
      body: {
        video_id: "dQw4w9WgXcQ",
        transcripts: [
          { language: "English (auto-generated)", language_code: "en", is_generated: true, is_translatable: true, translation_languages: [{ language: "French", language_code: "fr" }] },
          { language: "English", language_code: "en", is_generated: false, is_translatable: true, translation_languages: null },
          { language: "German", language_code: "de", is_generated: false, is_translatable: false },
        ],
      },
    });
    const s = await setup(fetchMock);
    const result = await s.call("list_transcripts", { video: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s" });
    expect(lastRequest(fetchMock).url).toBe(`${API_URL}/api/v1/transcript/dQw4w9WgXcQ/list`);
    expect(lastRequest(fetchMock).init.method).toBe("GET");
    const text = textOf(result);
    expect(text).toContain("has 3 transcripts");
    expect(text.indexOf("- en: English | manual")).toBeLessThan(text.indexOf("- en: English (auto-generated) | auto-generated | translatable (to 1 languages)"));
    expect(text).toContain("- de: German | manual | not translatable");
  });

  it("rejects a non-YouTube URL without calling the API", async () => {
    const fetchMock = mockReply({ body: {} });
    const s = await setup(fetchMock);
    const result = await s.call("list_transcripts", { video: "https://vimeo.com/123456" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("youtu.be/ID");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("get_video_metadata", () => {
  it("renders metadata as text from a shorts URL", async () => {
    const fetchMock = mockReply({
      body: {
        video_id: "dQw4w9WgXcQ",
        title: "Never Gonna Give You Up",
        description: "x".repeat(5000),
        author: "Rick Astley",
        channel_id: "UCuAXFkgsw1L7xaCfnd5JJOw",
        length_seconds: 213,
        view_count: 1_600_000_000,
        keywords: ["rick", "astley"],
        thumbnails: [],
        publish_date: "2009-10-25",
        is_live_content: false,
      },
    });
    const s = await setup(fetchMock);
    const result = await s.call("get_video_metadata", { video: "youtube.com/shorts/dQw4w9WgXcQ" });
    expect(lastRequest(fetchMock).url).toBe(`${API_URL}/api/v1/metadata/dQw4w9WgXcQ`);
    const text = textOf(result);
    expect(text).toContain("Title: Never Gonna Give You Up");
    expect(text).toContain("Channel: Rick Astley (UCuAXFkgsw1L7xaCfnd5JJOw)");
    expect(text).toContain("Length: 3:33 (213 s)");
    expect(text).toContain("Views: 1,600,000,000");
    expect(text).toContain("Published: 2009-10-25");
    expect(text).toContain("Keywords: rick, astley");
    expect(text).toContain("... [3,000 more characters]");
    expect(text).not.toContain("Live content");
  });
});

describe("get_channel_metadata", () => {
  const CHANNEL = {
    channel_id: "UCuAXFkgsw1L7xaCfnd5JJOw",
    handle: "RickAstleyYT",
    title: "Rick Astley",
    description: "Official channel",
    vanity_url: "https://www.youtube.com/@RickAstleyYT",
    subscriber_count_text: "4.2M subscribers",
    video_count: 300,
    view_count: null,
    keywords: [],
    country: "GB",
  };

  it.each([
    ["@RickAstleyYT", "@RickAstleyYT"],
    ["RickAstleyYT", "@RickAstleyYT"],
    ["https://www.youtube.com/@RickAstleyYT/videos", "@RickAstleyYT"],
    ["UCuAXFkgsw1L7xaCfnd5JJOw", "UCuAXFkgsw1L7xaCfnd5JJOw"],
    ["https://youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw", "UCuAXFkgsw1L7xaCfnd5JJOw"],
  ])("resolves %s to %s", async (input, ref) => {
    const fetchMock = mockReply({ body: CHANNEL });
    const s = await setup(fetchMock);
    const result = await s.call("get_channel_metadata", { channel: input });
    expect(lastRequest(fetchMock).url).toBe(`${API_URL}/api/v1/channel/${ref}`);
    const text = textOf(result);
    expect(text).toContain("Name: Rick Astley");
    expect(text).toContain("Handle: @RickAstleyYT");
    expect(text).toContain("Subscribers: 4.2M subscribers");
    expect(text).toContain("Videos: 300");
    expect(text).toContain("Description:\nOfficial channel");
    expect(text).not.toContain("Total views");
  });

  it("rejects legacy /c/ URLs", async () => {
    const fetchMock = mockReply({ body: CHANNEL });
    const s = await setup(fetchMock);
    const result = await s.call("get_channel_metadata", { channel: "https://www.youtube.com/c/RickAstley" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Legacy /c/");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("missing API key", () => {
  it.each([
    ["get_transcript", { video: "dQw4w9WgXcQ" }],
    ["list_transcripts", { video: "dQw4w9WgXcQ" }],
    ["translate_transcript", { video: "dQw4w9WgXcQ", target_language: "en" }],
    ["get_video_metadata", { video: "dQw4w9WgXcQ" }],
    ["get_channel_metadata", { channel: "@RickAstleyYT" }],
  ])("%s explains how to set TRANSCRIPTYT_API_KEY", async (name, args) => {
    const fetchMock = mockReply({ body: {} });
    const s = await setup(fetchMock, { apiKey: undefined });
    const result = await s.call(name, args);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("TRANSCRIPTYT_API_KEY");
    expect(textOf(result)).toContain("https://transcriptyt.com");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a blank key as missing", async () => {
    const fetchMock = mockReply({ body: {} });
    const s = await setup(fetchMock, { apiKey: "   " });
    expect((await s.call("get_video_metadata", { video: "dQw4w9WgXcQ" })).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function errorBody(error: string, message: string, upgrade_url: string | null = null) {
  return { error, message, detail: null, upgrade_url };
}

describe("error mapping", () => {
  const cases: Array<[string, Parameters<typeof reply>[0], RegExp[]]> = [
    ["401", { status: 401, body: errorBody("Unauthorized", "API key not found") }, [/rejected the API key \(401 Unauthorized\)/, /TRANSCRIPTYT_API_KEY/, /API key not found/]],
    ["404 NoTranscriptFound", { status: 404, body: errorBody("NoTranscriptFound", "No transcript") }, [/list_transcripts/, /type "any"/, /translate_transcript/]],
    ["404 VideoUnavailable", { status: 404, body: errorBody("VideoUnavailable", "gone") }, [/not found or is no longer available/, /private, deleted/]],
    ["404 ChannelNotFound", { status: 404, body: errorBody("ChannelNotFound", "Channel not found.") }, [/channel was not found/]],
    ["403 TranscriptsDisabled", { status: 403, body: errorBody("TranscriptsDisabled", "disabled") }, [/disabled transcripts/, /get_video_metadata/]],
    ["403 VideoUnplayable", { status: 403, body: errorBody("VideoUnplayable", "This video can't be played: Private") }, [/can't be played/, /Private/]],
    ["451 AgeRestricted", { status: 451, body: errorBody("AgeRestricted", "age") }, [/age-restricted/]],
    ["400 InvalidVideoId", { status: 400, body: errorBody("InvalidVideoId", "Invalid YouTube video ID.") }, [/invalid \(400 InvalidVideoId\)/, /Invalid YouTube video ID/]],
    [
      "429 per minute",
      { status: 429, headers: { "retry-after": "42" }, body: errorBody("RateLimitExceeded", "Rate limit exceeded. Try again in 42 seconds.", "https://transcriptyt.com/pricing?reason=minute") },
      [/per minute/, /Retry after 42 seconds \(Retry-After: 42\)/, /https:\/\/transcriptyt\.com\/pricing\?reason=minute/],
    ],
    [
      "429 monthly",
      { status: 429, headers: { "retry-after": "259200" }, body: errorBody("RateLimitExceeded", "Monthly quota exceeded. Limit resets on 2026-12-01.", "https://transcriptyt.com/pricing?reason=monthly") },
      [/monthly request quota/, /about 3 days/, /reason=monthly/, /Don't retry/],
    ],
    ["429 premium (no upgrade url)", { status: 429, headers: { "retry-after": "5" }, body: errorBody("RateLimitExceeded", "Rate limit exceeded.") }, [/https:\/\/transcriptyt\.com\/pricing/]],
    ["503", { status: 503, headers: { "retry-after": "30" }, body: errorBody("ServiceUnavailable", "YouTube is temporarily unavailable.") }, [/temporarily unavailable \(503 ServiceUnavailable\)/, /Retry after 30 seconds/]],
    ["504", { status: 504, headers: { "retry-after": "60" }, body: errorBody("GatewayTimeout", "Timed out") }, [/temporarily unavailable \(504/, /Retry after 60 seconds/]],
    ["502", { status: 502, body: errorBody("YouTubeRequestFailed", "YouTube returned an error.") }, [/Retry once/]],
    ["500 non-JSON body", { status: 500, text: "<html>oops</html>" }, [/returned an error \(500\)/]],
  ];

  it.each(cases)("maps %s", async (_name, r, patterns) => {
    const s = await setup(mockReply(r));
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ" });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    for (const pattern of patterns) expect(text).toMatch(pattern);
    expect(text).not.toContain(API_KEY);
  });

  it("reports network errors", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:9") });
    });
    const s = await setup(fetchMock);
    const result = await s.call("get_video_metadata", { video: "dQw4w9WgXcQ" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Could not reach the Transcriptyt API");
    expect(textOf(result)).toContain("ECONNREFUSED");
  });

  it("times out with AbortSignal.timeout", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
        }),
    );
    const s = await setup(fetchMock, { timeoutMs: 50 });
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("did not answer within");
  });
});

describe("API key never leaks", () => {
  it("is scrubbed even if the API echoes it", async () => {
    const s = await setup(mockReply({ status: 400, body: errorBody("ValidationError", `bad key ${API_KEY}`) }));
    const result = await s.call("get_transcript", { video: "dQw4w9WgXcQ" });
    expect(textOf(result)).toContain("[redacted]");
    expect(textOf(result)).not.toContain(API_KEY);
  });

  it("is scrubbed from network error text", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error(`proxy said ${API_KEY}`);
    });
    const s = await setup(fetchMock);
    const text = textOf(await s.call("get_channel_metadata", { channel: "@RickAstleyYT" }));
    expect(text).not.toContain(API_KEY);
  });

  it("does not appear in any successful output", async () => {
    const s = await setup(mockReply({ body: TRANSCRIPT }));
    for (const format of ["text", "json"]) {
      const text = textOf(await s.call("get_transcript", { video: "dQw4w9WgXcQ", format }));
      expect(text).not.toContain(API_KEY);
      expect(text).not.toContain("SECRET");
    }
  });
});
