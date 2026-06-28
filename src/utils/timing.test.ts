import { describe, it, expect } from "vitest";
import {
  calculateOffsetFromPoint,
  calculateTwoPointTransform,
  getTimingScale,
  transformTimestamp,
  transformSubtitles,
} from "./timing";
import { Subtitle } from "../types";

const sub = (startMs: number, endMs: number): Subtitle => ({
  index: 1,
  startMs,
  endMs,
  lines: ["Line"],
});

describe("timing transform", () => {
  it("keeps timestamps unchanged when FPS values match and offset is zero", () => {
    expect(transformTimestamp(154156, {
      subtitleFps: 23.976,
      videoFps: 23.976,
      offsetMs: 0,
    })).toBe(154156);
  });

  it("stretches 25 fps subtitle timing for 23.976 fps video", () => {
    const scale = getTimingScale(25, 23.976);

    expect(scale).toBeCloseTo(1.042709, 6);
    expect(transformTimestamp(60_000, {
      subtitleFps: 25,
      videoFps: 23.976,
      offsetMs: 0,
    })).toBe(62_563);
  });

  it("applies scale before offset", () => {
    expect(transformTimestamp(10_000, {
      subtitleFps: 25,
      videoFps: 23.976,
      offsetMs: 500,
    })).toBe(10_927);
  });

  it("uses a custom scale when one is provided", () => {
    expect(transformTimestamp(10_000, {
      subtitleFps: 25,
      videoFps: 23.976,
      customScale: 1.01,
      offsetMs: 200,
    })).toBe(10_300);
  });

  it("calculates custom scale and offset from two matched points", () => {
    const result = calculateTwoPointTransform(10_000, 12_000, 110_000, 113_000);

    expect(result).toEqual({ scale: 1.01, offsetMs: 1900 });
  });

  it("calculates a one-point offset using the current fps transform", () => {
    expect(calculateOffsetFromPoint(10_000, 12_500, {
      subtitleFps: 25,
      videoFps: 23.976,
      offsetMs: 0,
    })).toBe(2073);
  });

  it("rejects invalid two-point anchors", () => {
    expect(calculateTwoPointTransform(10_000, 12_000, 10_000, 13_000)).toBeNull();
    expect(calculateTwoPointTransform(10_000, 12_000, 20_000, 11_000)).toBeNull();
  });

  it("clips starts at zero and drops subtitles ending before zero", () => {
    const result = transformSubtitles(
      [sub(500, 900), sub(2000, 3000)],
      { subtitleFps: 23.976, videoFps: 23.976, offsetMs: -1000 },
    );

    expect(result).toHaveLength(1);
    expect(result[0].startMs).toBe(1000);
    expect(result[0].endMs).toBe(2000);
  });
});
