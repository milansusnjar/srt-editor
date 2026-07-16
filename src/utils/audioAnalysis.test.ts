import { describe, expect, it } from "vitest";
import { computeAudioAnalysis } from "./audioAnalysis";

describe("computeAudioAnalysis", () => {
  it("computes peaks and energy per frame", () => {
    // 8000 Hz, 10ms frames → 80 samples per frame
    const pcm = new Int16Array(160);
    pcm.fill(16384, 0, 80); // first frame: constant half amplitude
    pcm.fill(0, 80, 160); // second frame: silence

    const analysis = computeAudioAnalysis(pcm, 8000, 10);

    expect(analysis.peaks.length).toBe(2);
    expect(analysis.peaks[0]).toBeCloseTo(0.5, 5);
    expect(analysis.energy[0]).toBeCloseTo(0.5, 5);
    expect(analysis.peaks[1]).toBe(0);
    expect(analysis.energy[1]).toBe(0);
    expect(analysis.durationMs).toBe(20);
  });

  it("handles a trailing partial frame", () => {
    const pcm = new Int16Array(100);
    pcm.fill(-32768, 80, 100);

    const analysis = computeAudioAnalysis(pcm, 8000, 10);

    expect(analysis.peaks.length).toBe(2);
    expect(analysis.peaks[1]).toBeCloseTo(1, 5);
    expect(analysis.energy[1]).toBeCloseTo(1, 5);
  });

  it("handles empty input", () => {
    const analysis = computeAudioAnalysis(new Int16Array(0), 8000, 10);
    expect(analysis.peaks.length).toBe(0);
    expect(analysis.durationMs).toBe(0);
  });
});
