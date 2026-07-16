import { describe, expect, it } from "vitest";
import { Subtitle } from "../types";
import { AudioAnalysis } from "./audioAnalysis";
import { buildSubtitleSignal, computeAutoSync, detectSpeech, subtitleOnFraction } from "./autoSync";
import { fft } from "./fft";

function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SyntheticCase {
  subtitles: Subtitle[];
  analysis: AudioAnalysis;
}

/**
 * Generate irregular dialog segments in *video* time, then derive the
 * subtitle file times via subTime = (videoTime - offsetMs) / scale, so the
 * expected auto-sync answer is exactly (offsetMs, scale).
 */
function makeSyntheticCase(offsetMs: number, scale: number, seed = 42): SyntheticCase {
  const rand = mulberry32(seed);
  const frameMs = 10;
  const durationMs = 20 * 60 * 1000;
  const energy = new Float32Array(Math.ceil(durationMs / frameMs));
  for (let i = 0; i < energy.length; i++) energy[i] = 0.002 + rand() * 0.004;

  const subtitles: Subtitle[] = [];
  let videoTime = 60_000 + Math.abs(offsetMs);
  let index = 1;
  while (videoTime < durationMs - 60_000) {
    const speechDuration = 800 + rand() * 3200;
    const speechEnd = videoTime + speechDuration;

    for (let f = Math.floor(videoTime / frameMs); f < Math.min(energy.length, Math.ceil(speechEnd / frameMs)); f++) {
      energy[f] = 0.4 + rand() * 0.3;
    }

    const subStart = Math.round((videoTime - offsetMs) / scale);
    const subEnd = Math.round((speechEnd - offsetMs) / scale);
    subtitles.push({ index: index++, startMs: subStart, endMs: subEnd, lines: ["line"] });

    videoTime = speechEnd + 400 + rand() * 5600;
  }

  return {
    subtitles,
    analysis: { frameMs, durationMs, energy, peaks: energy },
  };
}

describe("fft", () => {
  it("round-trips through inverse", () => {
    const re = new Float64Array([1, 2, 3, 4, 0, 0, 0, 0]);
    const im = new Float64Array(8);
    fft(re, im);
    fft(re, im, true);
    expect(re[0]).toBeCloseTo(1, 9);
    expect(re[3]).toBeCloseTo(4, 9);
    expect(re[5]).toBeCloseTo(0, 9);
  });
});

describe("detectSpeech", () => {
  it("marks high-energy frames as speech", () => {
    const energy = new Float32Array([0.01, 0.5, 0.01, 0.6, 0.01, 0.01, 0.01, 0.01, 0.01, 0.01]);
    const speech = detectSpeech(energy, 0.2);
    expect(Array.from(speech)).toEqual([0, 1, 0, 1, 0, 0, 0, 0, 0, 0]);
  });
});

describe("buildSubtitleSignal", () => {
  it("marks covered frames, applying the scale", () => {
    const subtitles: Subtitle[] = [{ index: 1, startMs: 100, endMs: 200, lines: ["x"] }];
    const signal = buildSubtitleSignal(subtitles, 10, 2, 50);
    expect(signal[19]).toBe(0);
    expect(signal[20]).toBe(1);
    expect(signal[39]).toBe(1);
    expect(signal[40]).toBe(0);
  });
});

describe("subtitleOnFraction", () => {
  it("computes on-time over span, clamped", () => {
    const subtitles: Subtitle[] = [
      { index: 1, startMs: 0, endMs: 30_000, lines: ["x"] },
      { index: 2, startMs: 60_000, endMs: 100_000, lines: ["x"] },
    ];
    expect(subtitleOnFraction(subtitles)).toBeCloseTo(0.6, 5);
  });
});

describe("computeAutoSync", () => {
  it("recovers a constant offset", async () => {
    const { subtitles, analysis } = makeSyntheticCase(3210, 1);
    const result = await computeAutoSync(analysis, subtitles);
    expect(Math.abs(result.offsetMs - 3210)).toBeLessThanOrEqual(50);
    expect(result.scale).toBe(1);
    expect(result.confidence).toBe("high");
  });

  it("recovers a negative offset", async () => {
    const { subtitles, analysis } = makeSyntheticCase(-1500, 1, 7);
    const result = await computeAutoSync(analysis, subtitles);
    expect(Math.abs(result.offsetMs - -1500)).toBeLessThanOrEqual(50);
    expect(result.scale).toBe(1);
  });

  it("recovers a framerate mismatch (25 → 23.976)", async () => {
    const scale = 25 / (24000 / 1001);
    const { subtitles, analysis } = makeSyntheticCase(800, scale, 11);
    const result = await computeAutoSync(analysis, subtitles);
    expect(result.scale).toBeCloseTo(scale, 4);
    expect(Math.abs(result.offsetMs - 800)).toBeLessThanOrEqual(80);
    expect(result.fpsPair).not.toBeNull();
    expect(result.fpsPair!.subtitleFps).toBeCloseTo(25, 3);
  });

  it("is robust to non-dialog cues (title card and credits)", async () => {
    const { subtitles, analysis } = makeSyntheticCase(2500, 1, 3);
    const withExtras: Subtitle[] = [
      { index: 0, startMs: 1000, endMs: 6000, lines: ["MOVIE TITLE"] },
      ...subtitles,
      { index: 999, startMs: 19 * 60 * 1000, endMs: 19 * 60 * 1000 + 8000, lines: ["translated by xyz", "www.example.com"] },
    ];
    const result = await computeAutoSync(analysis, withExtras);
    expect(Math.abs(result.offsetMs - 2500)).toBeLessThanOrEqual(50);
    expect(result.confidence).toBe("high");
  });
});
