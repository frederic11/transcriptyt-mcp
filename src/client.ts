/**
 * Minimal HTTP client for the Transcriptyt API, with errors mapped to messages
 * a model can act on. The API key is only ever placed in the Authorization
 * header; every message that leaves this module is scrubbed of it.
 */

export const DEFAULT_API_URL = "https://api.transcriptyt.com";
export const DEFAULT_TIMEOUT_MS = 90_000;
const SIGNUP_URL = "https://transcriptyt.com";
const PRICING_URL = "https://transcriptyt.com/pricing";

export const MISSING_KEY_MESSAGE =
  "No Transcriptyt API key is configured, so this tool can't call the API. " +
  `To fix it: sign up at ${SIGNUP_URL}, create an API key in your dashboard, then set it as the ` +
  "TRANSCRIPTYT_API_KEY environment variable in this MCP server's configuration " +
  '(for example "env": {"TRANSCRIPTYT_API_KEY": "<your key>"} in claude_desktop_config.json, ' +
  "or `claude mcp add transcriptyt --env TRANSCRIPTYT_API_KEY=<your key> -- npx -y transcriptyt-mcp`), " +
  "and restart the MCP client. Tell the user this; don't retry until the key is set.";

export interface ClientOptions {
  apiKey: string | undefined;
  apiUrl?: string;
  userAgent: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** An error whose message is safe and useful to show the model. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

interface ErrorBody {
  error?: unknown;
  message?: unknown;
  upgrade_url?: unknown;
}

export interface ApiResponse {
  text: string;
  contentType: string;
}

export class TranscriptytClient {
  private readonly apiKey: string | undefined;
  private readonly apiUrl: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ClientOptions) {
    const key = options.apiKey?.trim();
    this.apiKey = key ? key : undefined;
    this.apiUrl = (options.apiUrl?.trim() || DEFAULT_API_URL).replace(/\/+$/, "");
    this.userAgent = options.userAgent;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
  }

  get hasKey(): boolean {
    return this.apiKey !== undefined;
  }

  /** Remove the API key from any text before it is shown or logged. */
  scrub(text: string): string {
    return this.apiKey ? text.split(this.apiKey).join("[redacted]") : text;
  }

  async getJson<T>(path: string): Promise<T> {
    return JSON.parse((await this.request("GET", path)).text) as T;
  }

  async postJson<T>(path: string, body: unknown): Promise<T> {
    return JSON.parse((await this.request("POST", path, body)).text) as T;
  }

  async request(method: "GET" | "POST", path: string, body?: unknown): Promise<ApiResponse> {
    if (!this.apiKey) throw new ApiError(MISSING_KEY_MESSAGE, 401, "MissingApiKey");

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json, text/plain;q=0.9, */*;q=0.8",
      "User-Agent": this.userAgent,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let response: Response;
    try {
      response = await this.fetchImpl(this.apiUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw this.networkError(error);
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw this.networkError(error);
    }
    if (!response.ok) throw this.httpError(response, text, path);
    return { text, contentType: response.headers.get("content-type") ?? "" };
  }

  private networkError(error: unknown): ApiError {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return new ApiError(
        `The Transcriptyt API did not answer within ${Math.round(this.timeoutMs / 1000)} seconds. ` +
          "Very long or uncached videos can take a while; retry once in a minute. " +
          "If it keeps timing out, tell the user the service may be slow right now.",
        undefined,
        "Timeout",
      );
    }
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
    const detail = error instanceof Error ? `${error.message}${cause}` : String(error);
    return new ApiError(
      this.scrub(
        `Could not reach the Transcriptyt API at ${this.apiUrl} (${detail}). ` +
          "Check the network connection (and TRANSCRIPTYT_API_URL if you set it), then retry.",
      ),
      undefined,
      "NetworkError",
    );
  }

  private httpError(response: Response, text: string, path: string): ApiError {
    const status = response.status;
    let body: ErrorBody = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object") body = parsed as ErrorBody;
    } catch {
      // Not JSON (e.g. a proxy's HTML error page): fall back to the status.
    }
    const code = typeof body.error === "string" ? body.error : undefined;
    const apiMessage = typeof body.message === "string" ? body.message.slice(0, 500) : undefined;
    const upgradeUrl =
      typeof body.upgrade_url === "string" ? body.upgrade_url : response.headers.get("x-upgrade-url");
    const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
    const said = apiMessage ? ` The API said: "${apiMessage}"` : "";
    const label = `${status}${code ? ` ${code}` : ""}`;

    let message: string;
    switch (true) {
      case status === 401:
        message =
          `The Transcriptyt API rejected the API key (${label}).${said} ` +
          "The key in TRANSCRIPTYT_API_KEY is wrong, revoked or expired. Ask the user to check it, or to create " +
          `a new key in their dashboard at ${SIGNUP_URL}, update TRANSCRIPTYT_API_KEY in the MCP server config ` +
          "and restart the client. Don't retry with the same key.";
        break;
      case status === 404 && code === "NoTranscriptFound":
        message =
          `No transcript matches the requested languages/type (${label}). ` +
          "Call list_transcripts for this video to see which languages exist (manual and auto-generated), " +
          'then retry get_transcript with one of those language codes, or with type "any". ' +
          "To read the video in a language it has no captions in, call translate_transcript.";
        break;
      case status === 404 && code === "VideoUnavailable":
        message =
          `The video was not found or is no longer available (${label}). ` +
          "Check the video ID or URL; the video may be private, deleted or region-blocked.";
        break;
      case status === 404 && code === "ChannelNotFound":
        message =
          `The channel was not found (${label}). Check the handle or channel ID; ` +
          "try the UC... channel ID from the channel page if the handle doesn't resolve.";
        break;
      case status === 403 && code === "TranscriptsDisabled":
        message =
          `The video's owner has disabled transcripts/captions (${label}), so no transcript exists. ` +
          "get_video_metadata can still return its title and description.";
        break;
      case status === 403:
        message = `The video can't be played, so its transcript can't be fetched (${label}).${said}`;
        break;
      case status === 451:
        message =
          `The video is age-restricted (${label}); its transcript can't be fetched. ` +
          "get_video_metadata may still return its title and description.";
        break;
      case status === 400:
        message = `The API rejected the request as invalid (${label}).${said} Fix the input and retry.`;
        break;
      case status === 422:
        message = `The API could not validate the request (${label}).${said} Fix the input and retry.`;
        break;
      case status === 429: {
        const monthly = /month/i.test(apiMessage ?? "") || (retryAfter !== undefined && retryAfter > 3600);
        message =
          (monthly
            ? `The monthly request quota of this Transcriptyt plan is used up (${label}).`
            : `Too many requests per minute for this Transcriptyt plan (${label}).`) +
          said +
          (retryAfter !== undefined ? ` Retry after ${formatSeconds(retryAfter)} (Retry-After: ${retryAfter}).` : "") +
          (monthly ? " Don't retry before then." : " Wait that long before the next call.") +
          ` Higher limits: ${upgradeUrl ?? PRICING_URL}.`;
        break;
      }
      case status === 503 || status === 504:
        message =
          `The Transcriptyt API or YouTube is temporarily unavailable (${label}).${said}` +
          (retryAfter !== undefined
            ? ` Retry after ${formatSeconds(retryAfter)} (Retry-After: ${retryAfter}).`
            : " Retry in a minute.");
        break;
      case status === 404 && code === "NotFound" && path.startsWith("/api/v1/transcript/translate"):
        message =
          `Translation isn't switched on at this Transcriptyt API (${label}). Don't retry; ` +
          "get_transcript still returns the original captions.";
        break;
      case code === "TranslationFailed":
        message = `The translation could not be completed (${label}).${said} Retry once.`;
        break;
      case status === 502:
        message = `YouTube returned an error the API couldn't handle (${label}).${said} Retry once.`;
        break;
      case status === 413:
        message = `The request was too large (${label}).`;
        break;
      default:
        message = `The Transcriptyt API returned an error (${label}).${said} Retry once; if it persists, tell the user.`;
    }
    return new ApiError(this.scrub(message), status, code);
  }
}

/** Retry-After as seconds: delta-seconds or an HTTP date. */
export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

export function formatSeconds(seconds: number): string {
  if (seconds < 120) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  if (seconds < 7200) return `about ${Math.round(seconds / 60)} minutes`;
  if (seconds < 172_800) return `about ${Math.round(seconds / 3600)} hours`;
  return `about ${Math.round(seconds / 86_400)} days`;
}
