import { describe, it, expect } from "vitest";
import { probeVideoBytes } from "./videoProbe";

function withSuffix(suffix: string): Uint8Array {
  const prefix = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
  const tail = new TextEncoder().encode(suffix);
  const bytes = new Uint8Array(prefix.length + tail.length);
  bytes.set(prefix);
  bytes.set(tail, prefix.length);
  return bytes;
}

describe("videoProbe", () => {
  it("detects Dolby Digital Plus in Matroska headers", () => {
    const result = probeVideoBytes(withSuffix("A_EAC3"));

    expect(result.container).toBe("matroska");
    expect(result.needsPrep).toBe(true);
    expect(result.reason).toContain("DDP");
  });

  it("allows Matroska with AAC audio", () => {
    const result = probeVideoBytes(withSuffix("A_AAC"));

    expect(result.container).toBe("matroska");
    expect(result.needsPrep).toBe(false);
  });

  it("detects ec-3 in MP4 sample descriptions", () => {
    const bytes = new TextEncoder().encode("....ftypisom....ec-3");
    const result = probeVideoBytes(bytes);

    expect(result.container).toBe("mp4");
    expect(result.needsPrep).toBe(true);
  });
});
