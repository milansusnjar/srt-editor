/**
 * Frame-level audio analysis used by the waveform view and auto-sync.
 * Computed once from low-rate mono PCM and kept in memory (~3 MB per movie
 * instead of ~100 MB of raw samples).
 */

export const ANALYSIS_SAMPLE_RATE = 8000;
export const ANALYSIS_FRAME_MS = 10;

export interface AudioAnalysis {
  /** Duration of one frame in ms. */
  frameMs: number;
  /** Max |sample| per frame, normalized 0..1. Drives the waveform drawing. */
  peaks: Float32Array;
  /** RMS energy per frame, normalized 0..1. Drives speech detection. */
  energy: Float32Array;
  durationMs: number;
}

export function computeAudioAnalysis(
  pcm: Int16Array,
  sampleRate: number = ANALYSIS_SAMPLE_RATE,
  frameMs: number = ANALYSIS_FRAME_MS,
): AudioAnalysis {
  const samplesPerFrame = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const frameCount = Math.ceil(pcm.length / samplesPerFrame);
  const peaks = new Float32Array(frameCount);
  const energy = new Float32Array(frameCount);

  for (let frame = 0; frame < frameCount; frame++) {
    const start = frame * samplesPerFrame;
    const end = Math.min(pcm.length, start + samplesPerFrame);
    let maxAbs = 0;
    let sumSquares = 0;
    for (let i = start; i < end; i++) {
      const value = pcm[i];
      const abs = value < 0 ? -value : value;
      if (abs > maxAbs) maxAbs = abs;
      sumSquares += value * value;
    }
    peaks[frame] = maxAbs / 32768;
    energy[frame] = Math.sqrt(sumSquares / Math.max(1, end - start)) / 32768;
  }

  return {
    frameMs,
    peaks,
    energy,
    durationMs: Math.round((pcm.length / sampleRate) * 1000),
  };
}
