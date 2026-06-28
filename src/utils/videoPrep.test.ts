import { describe, it, expect } from "vitest";
import { getPrepStrategies, usesAudioOnlyPrep } from "./videoPrep";

describe("videoPrep strategies", () => {
  it("uses audio-only prep for large files", () => {
    const file = { size: 2_000_000_000 } as File;
    expect(usesAudioOnlyPrep(file)).toBe(true);
    expect(getPrepStrategies(file)).toEqual([
      expect.objectContaining({ label: "audio-only preview", mode: "audio" }),
    ]);
  });

  it("allows remux strategies for small files", () => {
    const file = { size: 50_000_000 } as File;
    expect(usesAudioOnlyPrep(file)).toBe(false);
    expect(getPrepStrategies(file)[0].label).toContain("copy");
    expect(getPrepStrategies(file)[getPrepStrategies(file).length - 1]).toMatchObject({ mode: "audio" });
  });
});
