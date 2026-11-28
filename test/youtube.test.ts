import { describe, expect, it } from "vitest";

import { textTimestamp } from "../src/format.js";
import { InputError, extractVideoId, normalizeChannelRef } from "../src/youtube.js";

const ID = "dQw4w9WgXcQ";

describe("extractVideoId", () => {
  it.each([
    ID,
    `  ${ID}  `,
    `https://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?feature=share&v=${ID}&t=10s`,
    `http://youtube.com/watch?v=${ID}`,
    `youtube.com/watch?v=${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}&list=RDAMVM`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abc&t=5`,
    `youtu.be/${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/embed/${ID}?start=3`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/live/${ID}?feature=share`,
    `https://www.youtube.com/v/${ID}`,
    `HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`,
  ])("accepts %s", (input) => {
    expect(extractVideoId(input)).toBe(ID);
  });

  it.each([
    "",
    "short",
    "dQw4w9WgXcQx",
    "https://vimeo.com/123456789",
    `https://notyoutube.com/watch?v=${ID}`,
    `https://youtube.com.evil.com/watch?v=${ID}`,
    `https://user@youtube.com/watch?v=${ID}`,
    `ftp://youtube.com/watch?v=${ID}`,
    `javascript:alert(1)`,
    "https://www.youtube.com/watch?v=tooShort",
    "https://www.youtube.com/@RickAstleyYT",
    "https://www.youtube.com/playlist?list=PL123",
    `https://youtube.com\\@evil.com/watch?v=${ID}`,
  ])("rejects %s", (input) => {
    expect(() => extractVideoId(input)).toThrow(InputError);
  });

  it("error message lists the accepted forms", () => {
    expect(() => extractVideoId("nope")).toThrow(/youtu\.be\/ID.*shorts/);
  });
});

describe("normalizeChannelRef", () => {
  it.each([
    ["UCuAXFkgsw1L7xaCfnd5JJOw", "UCuAXFkgsw1L7xaCfnd5JJOw"],
    ["@RickAstleyYT", "@RickAstleyYT"],
    ["RickAstleyYT", "@RickAstleyYT"],
    ["https://www.youtube.com/@RickAstleyYT", "@RickAstleyYT"],
    ["youtube.com/@RickAstleyYT/videos", "@RickAstleyYT"],
    ["https://m.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw/about", "UCuAXFkgsw1L7xaCfnd5JJOw"],
  ])("accepts %s", (input, expected) => {
    expect(normalizeChannelRef(input)).toBe(expected);
  });

  it.each([
    "",
    "@a",
    "has space",
    "https://www.youtube.com/c/RickAstley",
    "https://www.youtube.com/user/RickAstley",
    "https://example.com/@RickAstleyYT",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  ])("rejects %s", (input) => {
    expect(() => normalizeChannelRef(input)).toThrow(InputError);
  });
});

describe("textTimestamp matches the API's TextFormatter", () => {
  it.each([
    [0, "00:00:00.000"],
    [-1, "00:00:00.000"],
    [18.64, "00:00:18.640"],
    [3661.5, "01:01:01.500"],
    [0.0005, "00:00:00.000"], // Python round(0.5) == 0 (half to even)
    [0.0015, "00:00:00.002"], // round(1.5) == 2
    [36000, "10:00:00.000"],
  ])("%s -> %s", (seconds, expected) => {
    expect(textTimestamp(seconds)).toBe(expected);
  });
});
