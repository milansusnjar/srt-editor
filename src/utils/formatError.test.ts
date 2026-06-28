import { describe, it, expect } from "vitest";
import { formatError } from "./formatError";

describe("formatError", () => {
  it("uses Error.message when available", () => {
    expect(formatError(new Error("ffmpeg exited with code 1"), "fallback")).toBe("ffmpeg exited with code 1");
  });

  it("normalizes worker string errors", () => {
    expect(formatError("Error: ErrnoError: FS error", "fallback")).toBe("ErrnoError: FS error");
  });

  it("falls back for unknown values", () => {
    expect(formatError(null, "fallback")).toBe("fallback");
  });
});
