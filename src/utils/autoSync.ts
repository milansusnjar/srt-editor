/**
 * Automatic subtitle-to-audio alignment, ffsubsync-style:
 *
 * 1. Turn the audio into a binary speech/silence signal (energy threshold,
 *    self-calibrated from how much of the runtime the subtitles cover).
 * 2. Turn the subtitles into the same kind of on/off signal.
 * 3. Find the shift that maximizes their cross-correlation (via FFT), trying
 *    a handful of framerate-conversion ratios for the scale.
 * 4. Refine the winning offset at full 10 ms resolution.
 *
 * Non-dialog cues (title cards, translator credits) and VAD misfires are a
 * tiny fraction of the signal, so they don't move the correlation peak.
 */
import { Subtitle } from "../types";
import { AudioAnalysis } from "./audioAnalysis";
import { fft, nextPowerOfTwo } from "./fft";

const COARSE_FRAME_MS = 40;
const FINE_SEARCH_SPAN_MS = 600;
const MIN_ENERGY_THRESHOLD = 0.008;

interface FpsPair {
  subtitleFps: number;
  videoFps: number;
}

const KNOWN_FPS = [24000 / 1001, 24, 25, 30000 / 1001, 30];

/** Scale ratios worth trying: 1 plus common framerate conversions (both directions). */
export const SCALE_CANDIDATES: number[] = (() => {
  const base = [24 / (24000 / 1001), 25 / (24000 / 1001), 25 / 24];
  return [1, ...base, ...base.map((ratio) => 1 / ratio)];
})();

export interface AutoSyncResult {
  offsetMs: number;
  scale: number;
  /** Normalized correlation score, 0..1. */
  score: number;
  confidence: "high" | "medium" | "low";
  /** Human-readable framerate interpretation of the scale, when one matches. */
  fpsPair: FpsPair | null;
}

export interface AutoSyncProgress {
  step: number;
  totalSteps: number;
  message: string;
}

/** Fraction of the subtitle span that has a subtitle on screen (clamped). */
export function subtitleOnFraction(subtitles: Subtitle[]): number {
  if (subtitles.length === 0) return 0.35;
  let onMs = 0;
  let spanEnd = 0;
  for (const sub of subtitles) {
    onMs += Math.max(0, sub.endMs - sub.startMs);
    if (sub.endMs > spanEnd) spanEnd = sub.endMs;
  }
  if (spanEnd <= 0) return 0.35;
  return Math.min(0.6, Math.max(0.15, onMs / spanEnd));
}

/**
 * Binary speech signal: a frame is "speech" when its energy is above the
 * (1 - expectedOnFraction) quantile of all frame energies.
 */
export function detectSpeech(energy: Float32Array, expectedOnFraction: number): Uint8Array {
  const speech = new Uint8Array(energy.length);
  if (energy.length === 0) return speech;

  const sorted = Float32Array.from(energy).sort();
  const quantileIndex = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor(sorted.length * (1 - expectedOnFraction))),
  );
  const threshold = Math.max(MIN_ENERGY_THRESHOLD, sorted[quantileIndex]);

  for (let i = 0; i < energy.length; i++) {
    if (energy[i] >= threshold) speech[i] = 1;
  }
  return speech;
}

/** Subtitle on/off signal at frameMs resolution, with times scaled by `scale`. */
export function buildSubtitleSignal(
  subtitles: Subtitle[],
  frameMs: number,
  scale: number,
  frameCount: number,
): Uint8Array {
  const signal = new Uint8Array(frameCount);
  for (const sub of subtitles) {
    const start = Math.max(0, Math.floor((sub.startMs * scale) / frameMs));
    const end = Math.min(frameCount, Math.ceil((sub.endMs * scale) / frameMs));
    for (let i = start; i < end; i++) signal[i] = 1;
  }
  return signal;
}

function centeredSignal(signal: Uint8Array, length: number): Float64Array {
  const result = new Float64Array(length);
  let sum = 0;
  for (let i = 0; i < signal.length; i++) sum += signal[i];
  const mean = signal.length > 0 ? sum / signal.length : 0;
  for (let i = 0; i < signal.length; i++) result[i] = signal[i] - mean;
  return result;
}

function signalNorm(signal: Float64Array, length: number): number {
  let sum = 0;
  for (let i = 0; i < length; i++) sum += signal[i] * signal[i];
  return Math.sqrt(sum);
}

function coarsen(energy: Float32Array, factor: number): Float32Array {
  const result = new Float32Array(Math.ceil(energy.length / factor));
  for (let i = 0; i < result.length; i++) {
    let max = 0;
    const start = i * factor;
    const end = Math.min(energy.length, start + factor);
    for (let j = start; j < end; j++) {
      if (energy[j] > max) max = energy[j];
    }
    result[i] = max;
  }
  return result;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface ScaleCandidateResult {
  scale: number;
  lag: number;
  score: number;
}

/**
 * Best lag (in frames, may be negative) of `sub` against `speech` by FFT
 * cross-correlation. `speechFftRe/Im` is the precomputed FFT of the centered
 * speech signal, reused across scale candidates.
 */
function bestLagViaFft(
  speechFftRe: Float64Array,
  speechFftIm: Float64Array,
  speechNorm: number,
  speechLength: number,
  sub: Uint8Array,
  fftSize: number,
): { lag: number; score: number } {
  const subCentered = centeredSignal(sub, fftSize);
  const subNorm = signalNorm(subCentered, sub.length);
  const re = subCentered;
  const im = new Float64Array(fftSize);
  fft(re, im);

  // R = speechFft · conj(subFft) → r[k] = Σ speech[n + k] · sub[n]
  for (let i = 0; i < fftSize; i++) {
    const a = speechFftRe[i];
    const b = speechFftIm[i];
    const c = re[i];
    const d = -im[i];
    re[i] = a * c - b * d;
    im[i] = a * d + b * c;
  }
  fft(re, im, true);

  const maxPositiveLag = speechLength;
  const maxNegativeLag = sub.length;
  let bestLag = 0;
  let bestValue = -Infinity;
  for (let lag = 0; lag < maxPositiveLag; lag++) {
    if (re[lag] > bestValue) {
      bestValue = re[lag];
      bestLag = lag;
    }
  }
  for (let lag = 1; lag < maxNegativeLag; lag++) {
    const value = re[fftSize - lag];
    if (value > bestValue) {
      bestValue = value;
      bestLag = -lag;
    }
  }

  const norm = speechNorm * subNorm;
  return { lag: bestLag, score: norm > 0 ? bestValue / norm : 0 };
}

function refineOffsetFine(
  analysis: AudioAnalysis,
  subtitles: Subtitle[],
  scale: number,
  coarseOffsetMs: number,
  expectedOnFraction: number,
): number {
  const frameMs = analysis.frameMs;
  const speech = centeredSignal(detectSpeech(analysis.energy, expectedOnFraction), analysis.energy.length);
  const lastSubEnd = subtitles.reduce((max, sub) => Math.max(max, sub.endMs * scale), 0);
  const subFrames = Math.ceil(lastSubEnd / frameMs);
  const sub = centeredSignal(buildSubtitleSignal(subtitles, frameMs, scale, subFrames), subFrames);

  const centerLag = Math.round(coarseOffsetMs / frameMs);
  const searchRadius = Math.round(FINE_SEARCH_SPAN_MS / frameMs);
  let bestLag = centerLag;
  let bestValue = -Infinity;

  for (let lag = centerLag - searchRadius; lag <= centerLag + searchRadius; lag++) {
    let value = 0;
    const start = Math.max(0, lag);
    const end = Math.min(speech.length, sub.length + lag);
    for (let i = start; i < end; i++) {
      value += speech[i] * sub[i - lag];
    }
    if (value > bestValue) {
      bestValue = value;
      bestLag = lag;
    }
  }

  return bestLag * frameMs;
}

function matchFpsPair(scale: number): FpsPair | null {
  for (const subtitleFps of KNOWN_FPS) {
    for (const videoFps of KNOWN_FPS) {
      if (Math.abs(scale - subtitleFps / videoFps) < 0.0005) {
        return { subtitleFps, videoFps };
      }
    }
  }
  return null;
}

export async function computeAutoSync(
  analysis: AudioAnalysis,
  subtitles: Subtitle[],
  onProgress?: (progress: AutoSyncProgress) => void,
): Promise<AutoSyncResult> {
  if (subtitles.length === 0) throw new Error("Load a subtitle file first.");
  if (analysis.energy.length === 0) throw new Error("No audio to analyze.");

  const expectedOnFraction = subtitleOnFraction(subtitles);
  const coarseFactor = Math.max(1, Math.round(COARSE_FRAME_MS / analysis.frameMs));
  const coarseFrameMs = analysis.frameMs * coarseFactor;
  const coarseEnergy = coarsen(analysis.energy, coarseFactor);
  const speech = detectSpeech(coarseEnergy, expectedOnFraction);

  const lastSubEndMs = subtitles.reduce((max, sub) => Math.max(max, sub.endMs), 0);
  const maxSubFrames = Math.ceil((lastSubEndMs * Math.max(...SCALE_CANDIDATES)) / coarseFrameMs);
  const fftSize = nextPowerOfTwo(speech.length + maxSubFrames);

  const speechCentered = centeredSignal(speech, fftSize);
  const speechNorm = signalNorm(speechCentered, speech.length);
  const speechFftIm = new Float64Array(fftSize);
  fft(speechCentered, speechFftIm);

  const totalSteps = SCALE_CANDIDATES.length + 1;
  const candidates: ScaleCandidateResult[] = [];

  for (let i = 0; i < SCALE_CANDIDATES.length; i++) {
    const scale = SCALE_CANDIDATES[i];
    onProgress?.({
      step: i + 1,
      totalSteps,
      message: `Correlating speech and subtitles (scale ${scale.toFixed(4)})…`,
    });
    await yieldToUi();

    const subFrames = Math.ceil((lastSubEndMs * scale) / coarseFrameMs);
    const sub = buildSubtitleSignal(subtitles, coarseFrameMs, scale, subFrames);
    const { lag, score } = bestLagViaFft(speechCentered, speechFftIm, speechNorm, speech.length, sub, fftSize);
    candidates.push({ scale, lag, score });
  }

  const best = candidates.reduce((a, b) => (b.score > a.score ? b : a));

  onProgress?.({ step: totalSteps, totalSteps, message: "Refining offset…" });
  await yieldToUi();

  const offsetMs = refineOffsetFine(
    analysis,
    subtitles,
    best.scale,
    best.lag * coarseFrameMs,
    expectedOnFraction,
  );

  return {
    offsetMs,
    scale: best.scale,
    score: best.score,
    confidence: best.score > 0.3 ? "high" : best.score > 0.15 ? "medium" : "low",
    fpsPair: matchFpsPair(best.scale),
  };
}
