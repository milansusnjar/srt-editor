import { describe, expect, it } from "vitest";
import { AudioAnalyzer, downmixWeights } from "./audioAnalysis";

const constant = (length: number, value: number) => new Float32Array(length).fill(value);

describe("AudioAnalyzer", () => {
  it("computes peaks and energy per 10 ms frame", () => {
    const analyzer = new AudioAnalyzer(1);
    analyzer.add([constant(480, 0.5)], 48000, 0);
    analyzer.add([constant(480, 0)], 48000, 0.01);

    const analysis = analyzer.snapshot();
    expect(analysis.peaks.length).toBe(2);
    expect(analysis.peaks[0]).toBeCloseTo(0.5, 5);
    expect(analysis.energy[0]).toBeCloseTo(0.5, 5);
    expect(analysis.peaks[1]).toBe(0);
    expect(analysis.durationMs).toBe(20);
  });

  it("places chunks by timestamp, so gaps do not shift later audio", () => {
    const analyzer = new AudioAnalyzer(1);
    analyzer.add([constant(480, 0.5)], 48000, 0);
    analyzer.add([constant(480, 0.25)], 48000, 0.05);

    const { peaks } = analyzer.snapshot();
    expect(Array.from(peaks).map((value) => value > 0)).toEqual([true, false, false, false, false, true]);
  });

  it("joins a frame that is split across chunks", () => {
    const analyzer = new AudioAnalyzer(1);
    analyzer.add([constant(240, 0.8)], 48000, 0);
    analyzer.add([constant(240, 0)], 48000, 0.005);

    const { peaks, energy } = analyzer.snapshot();
    expect(peaks.length).toBe(1);
    expect(peaks[0]).toBeCloseTo(0.8, 5);
    expect(energy[0]).toBeCloseTo(0.8 / Math.SQRT2, 5);
  });

  it("grows past the expected duration", () => {
    const analyzer = new AudioAnalyzer(0.01);
    analyzer.add([constant(480, 0.5)], 48000, 2);
    expect(analyzer.snapshot().durationMs).toBe(2010);
  });

  it("handles no audio", () => {
    expect(new AudioAnalyzer(0).snapshot().durationMs).toBe(0);
  });
});

describe("downmixWeights", () => {
  it("favors the center channel and drops the LFE in 5.1", () => {
    const weights = downmixWeights(6);
    expect(weights[2]).toBe(Math.max(...weights));
    expect(weights[3]).toBe(0);
  });

  it("always sums to 1", () => {
    for (const channels of [1, 2, 3, 4, 5, 6, 8]) {
      expect(downmixWeights(channels).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    }
  });
});
