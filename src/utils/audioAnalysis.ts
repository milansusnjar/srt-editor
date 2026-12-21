/**
 * Frame-level audio analysis used by the waveform view and auto-sync.
 * Kept in memory as ~4 MB per movie instead of the raw samples.
 */

export const ANALYSIS_FRAME_MS = 10;

export interface AudioAnalysis {
  /** Duration of one frame in ms. */
  frameMs: number;
  /** Max |sample| per frame, 0..1. Drives the waveform drawing. */
  peaks: Float32Array;
  /** RMS energy per frame, 0..1. Drives speech detection. */
  energy: Float32Array;
  durationMs: number;
}

/**
 * Mono mix weights for the usual channel orders. Dialogue sits in the center
 * channel, so it counts the most; the LFE channel is left out.
 */
export function downmixWeights(channels: number): number[] {
  const raw = channels >= 6
    ? [Math.SQRT1_2, Math.SQRT1_2, 1, 0, ...Array<number>(channels - 4).fill(0.5)]
    : channels === 5
      ? [Math.SQRT1_2, Math.SQRT1_2, 1, 0.5, 0.5]
      : channels === 3
        ? [Math.SQRT1_2, Math.SQRT1_2, 1]
        : Array<number>(channels).fill(1);
  const total = raw.reduce((sum, weight) => sum + weight, 0);
  return raw.map((weight) => weight / total);
}

/** Builds an AudioAnalysis from decoded audio chunks placed by timestamp. */
export class AudioAnalyzer {
  private peaks: Float32Array;
  private squares: Float64Array;
  private counts: Uint32Array;
  private frames = 0;

  constructor(expectedSeconds: number) {
    const capacity = Math.max(1, Math.ceil((expectedSeconds * 1000) / ANALYSIS_FRAME_MS) + 1);
    this.peaks = new Float32Array(capacity);
    this.squares = new Float64Array(capacity);
    this.counts = new Uint32Array(capacity);
  }

  add(planes: Float32Array[], sampleRate: number, timestampSeconds: number): void {
    const weights = downmixWeights(planes.length);
    const length = planes[0]?.length ?? 0;
    const framesPerSample = 1000 / ANALYSIS_FRAME_MS / sampleRate;
    // the epsilon keeps rounded timestamps from slipping into the previous frame
    const firstFrame = (timestampSeconds * 1000) / ANALYSIS_FRAME_MS + 1e-6;
    this.reserve(Math.ceil(firstFrame + length * framesPerSample) + 1);

    for (let i = 0; i < length; i++) {
      const frame = Math.floor(firstFrame + i * framesPerSample);
      if (frame < 0) continue;
      let value = 0;
      for (let c = 0; c < planes.length; c++) value += planes[c][i] * weights[c];
      const abs = Math.min(1, Math.abs(value));
      if (abs > this.peaks[frame]) this.peaks[frame] = abs;
      this.squares[frame] += abs * abs;
      this.counts[frame]++;
      if (frame >= this.frames) this.frames = frame + 1;
    }
  }

  /** Copy of everything analyzed so far. */
  snapshot(): AudioAnalysis {
    const energy = new Float32Array(this.frames);
    for (let i = 0; i < this.frames; i++) {
      if (this.counts[i] > 0) energy[i] = Math.sqrt(this.squares[i] / this.counts[i]);
    }
    return {
      frameMs: ANALYSIS_FRAME_MS,
      peaks: this.peaks.slice(0, this.frames),
      energy,
      durationMs: this.frames * ANALYSIS_FRAME_MS,
    };
  }

  private reserve(frames: number): void {
    if (frames <= this.peaks.length) return;
    const capacity = Math.max(frames, this.peaks.length * 2);
    const grow = <T extends Float32Array | Float64Array | Uint32Array>(next: T, previous: T): T => {
      next.set(previous);
      return next;
    };
    this.peaks = grow(new Float32Array(capacity), this.peaks);
    this.squares = grow(new Float64Array(capacity), this.squares);
    this.counts = grow(new Uint32Array(capacity), this.counts);
  }
}
