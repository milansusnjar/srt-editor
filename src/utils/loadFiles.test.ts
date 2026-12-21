import { describe, it, expect } from "vitest";
import { loadSrtFiles } from "./loadFiles";
import { createSampleFile } from "../sample";

const srt = (time: string) => `1\n${time}\nHello\n`;
const good = srt("00:00:01,000 --> 00:00:02,000");

describe("loadSrtFiles", () => {
  it("loads good files and explains the rejected ones", async () => {
    const { files, errors } = await loadSrtFiles([
      new File([good], "a.srt"),
      new File(["hi"], "notes.txt"),
      new File([srt("00:00:01 --> 00:00:02")], "bad.srt"),
      new File(["garbage"], "empty.srt"),
      new File([good], "UPPER.SRT"),
    ]);
    expect(files.map((f) => f.name)).toEqual(["a.srt", "UPPER.SRT"]);
    expect(errors).toEqual([
      "notes.txt: not an .srt file",
      'bad.srt: Invalid timestamp: "00:00:01"',
      "empty.srt: no subtitles found",
    ]);
  });

  it("accepts a dot before the milliseconds", async () => {
    const { files } = await loadSrtFiles([new File([srt("00:00:01.500 --> 00:00:02.000")], "dot.srt")]);
    expect(files[0].subtitles[0]).toMatchObject({ startMs: 1500, endMs: 2000 });
  });

  it("loads the sample file", async () => {
    const { files, errors } = await loadSrtFiles([createSampleFile()]);
    expect(errors).toEqual([]);
    expect(files[0].subtitles).toHaveLength(8);
  });
});
