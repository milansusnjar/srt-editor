import { describe, expect, it } from "vitest";
import { isNativeCodec } from "./mediaAudio";

describe("isNativeCodec", () => {
  it("leaves common web codecs to the media element", () => {
    for (const codec of ["aac", "opus", "mp3", "flac", "pcm-s16"]) expect(isNativeCodec(codec)).toBe(true);
  });

  it("decodes Dolby, DTS and unknown codecs in the app", () => {
    for (const codec of ["ac3", "eac3", "dts", "truehd", null]) expect(isNativeCodec(codec)).toBe(false);
  });
});
