/**
 * Rendering API responses as compact text for a model, and truncating long
 * transcripts so they don't fill the context window.
 */

export interface Snippet {
  text: string;
  start: number;
  duration: number;
}

export interface TranscriptResponse {
  video_id: string;
  language: string;
  language_code: string;
  is_generated: boolean;
  snippets: Snippet[];
}

export interface TranslatedTranscriptResponse extends TranscriptResponse {
  source_language: string;
  source_language_code: string;
}

export interface TranscriptListResponse {
  video_id: string;
  transcripts: Array<{
    language: string;
    language_code: string;
    is_generated: boolean;
    is_translatable: boolean;
    translation_languages?: Array<{ language: string; language_code: string }> | null;
  }>;
}

export interface VideoMetadata {
  video_id: string;
  title: string;
  description?: string;
  author?: string;
  channel_id?: string;
  length_seconds?: number;
  view_count?: number | null;
  keywords?: string[];
  publish_date?: string | null;
  is_live_content?: boolean;
  is_members_only?: boolean;
  members_only_reason?: string | null;
}

export interface ChannelMetadata {
  channel_id: string;
  handle?: string | null;
  title: string;
  description?: string;
  vanity_url?: string | null;
  subscriber_count_text?: string | null;
  video_count?: number | null;
  view_count?: number | null;
  keywords?: string[];
  country?: string | null;
}

export const DESCRIPTION_LIMIT = 2000;
const KEYWORD_LIMIT = 30;

/** Python's round(): ties go to the even neighbour, as the API's formatter does. */
function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Seconds as HH:MM:SS.mmm, identical to the API's text format. */
export function textTimestamp(seconds: number): string {
  const totalMs = roundHalfEven(Math.max(0, seconds) * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(secs, 2)}.${pad(millis, 3)}`;
}

/** One "[HH:MM:SS.mmm] text" line per snippet: the API's format=text output, byte for byte. */
export function snippetLine(snippet: Snippet): string {
  return `[${textTimestamp(snippet.start)}] ${snippet.text}`;
}

export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  return h > 0 ? `${h}:${pad(m, 2)}:${pad(rest, 2)}` : `${m}:${pad(rest, 2)}`;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

export function transcriptHeader(t: TranscriptResponse): string {
  const last = t.snippets[t.snippets.length - 1];
  const length = last ? `, ${t.snippets.length} snippets, ends at ${duration(last.start + Math.max(0, last.duration))}` : ", empty";
  return (
    `Transcript of video ${t.video_id} | ${t.language} (${t.language_code}) | ` +
    `${t.is_generated ? "auto-generated" : "manual (human-made)"}${length}`
  );
}

export function translationHeader(t: TranslatedTranscriptResponse): string {
  const last = t.snippets[t.snippets.length - 1];
  const length = last ? `, ${t.snippets.length} snippets, ends at ${duration(last.start + Math.max(0, last.duration))}` : ", empty";
  return (
    `Transcript of video ${t.video_id} | ${t.language} (${t.language_code}) | machine translation from ` +
    `${t.source_language} (${t.source_language_code})${length}`
  );
}

export interface Truncated {
  body: string;
  note?: string;
}

const AGAIN = "get_transcript again with the same video, languages and type";

function cutNote(shown: number, total: number, resume: string): string {
  return (
    `[Truncated: showing ${shown.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} characters ` +
    `(${(total - shown).toLocaleString("en-US")} cut) to fit max_characters. ${resume}]`
  );
}

/**
 * Text format: whole lines up to maxChars. The note says where to resume with start_seconds.
 */
export function truncateTextSnippets(snippets: Snippet[], maxChars: number, again = AGAIN): Truncated {
  const lines = snippets.map(snippetLine);
  const full = lines.join("\n");
  if (full.length <= maxChars) return { body: full };
  let used = 0;
  let count = 0;
  for (const line of lines) {
    const add = line.length + (count > 0 ? 1 : 0);
    if (used + add > maxChars) break;
    used += add;
    count++;
  }
  const next = snippets[count]!;
  const resume =
    `The rest starts at ${textTimestamp(next.start)}: call ${again} ` +
    `and start_seconds=${next.start} to read on, or with a larger max_characters.`;
  return { body: lines.slice(0, count).join("\n"), note: cutNote(used, full.length, resume) };
}

/**
 * JSON format: the response with as many whole snippets as fit in maxChars, so it stays valid JSON.
 */
export function truncateJson(t: TranscriptResponse, maxChars: number, again = AGAIN): Truncated {
  const full = JSON.stringify(t);
  if (full.length <= maxChars) return { body: full };
  const base = JSON.stringify({ ...t, snippets: [] }).length;
  let used = base;
  let count = 0;
  for (const s of t.snippets) {
    const add = JSON.stringify(s).length + (count > 0 ? 1 : 0);
    if (used + add > maxChars) break;
    used += add;
    count++;
  }
  const body = JSON.stringify({ ...t, snippets: t.snippets.slice(0, count) });
  const next = t.snippets[count]!;
  const resume =
    `${count} of ${t.snippets.length} snippets included. Call ${again} and start_seconds=${next.start} ` +
    `to get the snippets from ${textTimestamp(next.start)} on, or use a larger max_characters.`;
  return { body, note: cutNote(body.length, full.length, resume) };
}

/** SRT/WebVTT: whole cues (blank-line separated blocks) up to maxChars. */
export function truncateCues(text: string, maxChars: number, format: string): Truncated {
  if (text.length <= maxChars) return { body: text };
  const blocks = text.split(/\n\n/);
  let used = 0;
  let count = 0;
  for (const block of blocks) {
    const add = block.length + (count > 0 ? 2 : 0);
    if (used + add > maxChars) break;
    used += add;
    count++;
  }
  const resume =
    `The ${format.toUpperCase()} output ends early. Raise max_characters to get more cues, or read the rest ` +
    'as plain text with format "text" and start_seconds set to the last timestamp shown.';
  return { body: blocks.slice(0, count).join("\n\n"), note: cutNote(used, text.length, resume) };
}

export function renderTranscriptList(list: TranscriptListResponse): string {
  if (list.transcripts.length === 0) return `Video ${list.video_id} has no transcripts.`;
  const sorted = [...list.transcripts].sort((a, b) => Number(a.is_generated) - Number(b.is_generated));
  const lines = sorted.map((t) => {
    const kind = t.is_generated ? "auto-generated" : "manual";
    const translations = t.translation_languages?.length;
    const translatable = t.is_translatable
      ? `translatable${translations ? ` (to ${translations} languages)` : ""}`
      : "not translatable";
    return `- ${t.language_code}: ${t.language} | ${kind} | ${translatable}`;
  });
  return (
    `Video ${list.video_id} has ${list.transcripts.length} transcript${list.transcripts.length === 1 ? "" : "s"} ` +
    "(language_code: name | type | translation):\n" +
    lines.join("\n") +
    '\nPass a language_code in get_transcript\'s languages; use type "manual" or "generated" to pick one kind. ' +
    "For a language that isn't listed, use translate_transcript."
  );
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}... [${(text.length - max).toLocaleString("en-US")} more characters]` : text;
}

function keywords(list: string[] | undefined): string | undefined {
  if (!list || list.length === 0) return undefined;
  const shown = list.slice(0, KEYWORD_LIMIT).join(", ");
  return list.length > KEYWORD_LIMIT ? `${shown} (+${list.length - KEYWORD_LIMIT} more)` : shown;
}

function num(n: number | null | undefined): string | undefined {
  return typeof n === "number" ? n.toLocaleString("en-US") : undefined;
}

function fields(rows: Array<[string, string | undefined | null]>): string {
  return rows
    .filter((row): row is [string, string] => typeof row[1] === "string" && row[1] !== "")
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

export function renderVideoMetadata(m: VideoMetadata): string {
  const head = fields([
    ["Title", m.title],
    ["Video ID", m.video_id],
    ["URL", `https://www.youtube.com/watch?v=${m.video_id}`],
    ["Channel", m.author ? `${m.author}${m.channel_id ? ` (${m.channel_id})` : ""}` : m.channel_id],
    ["Length", typeof m.length_seconds === "number" ? `${duration(m.length_seconds)} (${m.length_seconds} s)` : undefined],
    ["Views", num(m.view_count)],
    ["Published", m.publish_date ?? undefined],
    ["Live content", m.is_live_content ? "yes" : undefined],
    ["Members only", m.is_members_only ? `yes${m.members_only_reason ? ` (${m.members_only_reason})` : ""}` : undefined],
    ["Keywords", keywords(m.keywords)],
  ]);
  const description = m.description?.trim();
  return description ? `${head}\n\nDescription:\n${clip(description, DESCRIPTION_LIMIT)}` : head;
}

export function renderChannelMetadata(c: ChannelMetadata): string {
  const head = fields([
    ["Name", c.title],
    ["Handle", c.handle ? `@${c.handle.replace(/^@/, "")}` : undefined],
    ["Channel ID", c.channel_id],
    ["URL", c.vanity_url ?? `https://www.youtube.com/channel/${c.channel_id}`],
    ["Subscribers", c.subscriber_count_text ?? undefined],
    ["Videos", num(c.video_count)],
    ["Total views", num(c.view_count)],
    ["Country", c.country ?? undefined],
    ["Keywords", keywords(c.keywords)],
  ]);
  const description = c.description?.trim();
  return description ? `${head}\n\nDescription:\n${clip(description, DESCRIPTION_LIMIT)}` : head;
}
