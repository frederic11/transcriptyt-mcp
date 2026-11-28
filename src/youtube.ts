/**
 * Client-side parsing of YouTube video and channel references.
 *
 * The transcript POST endpoint accepts URLs itself, but the metadata GET path
 * takes only the 11-character ID, so video URLs are reduced to an ID here.
 * Channel URLs are reduced to a UC... ID or an @handle so the request path
 * never carries a full URL.
 */

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
// YouTube handles: 3-30 characters of letters, digits, "_", "-" and ".".
const HANDLE = /^[A-Za-z0-9._-]{3,30}$/;

export const VIDEO_FORMS_HELP =
  "Pass the 11-character video ID (e.g. dQw4w9WgXcQ) or a YouTube video URL: " +
  "youtube.com/watch?v=ID, youtu.be/ID, youtube.com/shorts/ID, youtube.com/embed/ID, " +
  "youtube.com/live/ID (m.youtube.com and music.youtube.com work too).";

export const CHANNEL_FORMS_HELP =
  "Pass a channel ID (UC followed by 22 characters), an @handle, or a channel URL " +
  "(youtube.com/@handle or youtube.com/channel/UC...). Legacy /c/ and /user/ URLs are not supported.";

export class InputError extends Error {}

/** "youtu.be" or "youtube.com" for those hosts and their subdomains, null otherwise. */
function youtubeSite(host: string): "youtu.be" | "youtube.com" | null {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "youtu.be" || h === "www.youtu.be") return "youtu.be";
  for (const domain of ["youtube.com", "youtube-nocookie.com"]) {
    if (h === domain || h.endsWith("." + domain)) return "youtube.com";
  }
  return null;
}

/** Parse an http(s) URL, adding https:// when there is no scheme. Null if it isn't one. */
function parseUrl(raw: string): URL | null {
  // Backslashes and control characters are never part of a URL we accept.
  if (/[\\\u0000-\u001f\u007f-\u009f]/.test(raw)) return null;
  let text = raw;
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(text) && !/^[^:/]+\.[^:/]+[:/]/.test(text)) return null;
    text = "https://" + text;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url;
}

/**
 * The 11-character video ID from an ID or a YouTube video URL.
 * Throws InputError with guidance for anything else.
 */
export function extractVideoId(input: string): string {
  const value = input.trim();
  if (VIDEO_ID.test(value)) return value;

  const url = parseUrl(value);
  const site = url ? youtubeSite(url.hostname) : null;
  let candidate: string | null = null;
  if (url && site === "youtu.be") {
    candidate = url.pathname.replace(/^\/+/, "").split("/")[0] ?? null;
  } else if (url && site === "youtube.com") {
    candidate = url.searchParams.get("v");
    if (!candidate) {
      const match = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(url.pathname);
      candidate = match?.[1] ?? null;
    }
  }
  if (candidate && VIDEO_ID.test(candidate)) return candidate;
  throw new InputError(`Not a YouTube video ID or video URL: "${truncate(value, 100)}". ${VIDEO_FORMS_HELP}`);
}

/**
 * A channel reference as the API's path expects it: "UC..." or "@handle".
 * Throws InputError with guidance for anything else.
 */
export function normalizeChannelRef(input: string): string {
  const value = input.trim();
  if (CHANNEL_ID.test(value)) return value;
  if (!value.includes("/")) {
    const handle = value.startsWith("@") ? value.slice(1) : value;
    if (HANDLE.test(handle)) return "@" + handle;
    throw new InputError(`Not a YouTube channel reference: "${truncate(value, 100)}". ${CHANNEL_FORMS_HELP}`);
  }
  const url = parseUrl(value);
  if (url && youtubeSite(url.hostname) === "youtube.com") {
    const path = decodeURIComponent(url.pathname);
    const id = /^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/|$)/.exec(path);
    if (id?.[1]) return id[1];
    const handle = /^\/@([^/?#]+)/.exec(path);
    if (handle?.[1] && HANDLE.test(handle[1])) return "@" + handle[1];
    if (/^\/(?:c|user)\/[^/]+/.test(path)) {
      throw new InputError(
        "Legacy /c/ and /user/ channel URLs are not supported. Use the channel's @handle or its UC... channel ID.",
      );
    }
  }
  throw new InputError(`Not a YouTube channel reference: "${truncate(value, 100)}". ${CHANNEL_FORMS_HELP}`);
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + "..." : text;
}
