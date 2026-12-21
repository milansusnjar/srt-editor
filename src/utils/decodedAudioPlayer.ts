import { AudioBufferSink, InputAudioTrack } from "mediabunny";
import { joinBuffers } from "./joinBuffers";

const SCHEDULE_AHEAD_SECONDS = 3;
const SCHEDULE_POLL_MS = 100;
const DRIFT_CHECK_MS = 1000;
const DRIFT_TOLERANCE_SECONDS = 0.04;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Plays a decoded audio track through Web Audio, following an external clock
 * (the video's currentTime) or, without one, its own.
 */
export class DecodedAudioPlayer {
  private readonly sink: AudioBufferSink;
  private readonly onError: (error: unknown) => void;
  private context: AudioContext | null = null;
  private nodes = new Set<AudioBufferSourceNode>();
  private run = 0;
  private playing = false;
  private anchored = false;
  private anchorContext = 0;
  private anchorMedia = 0;
  private driftTimer: ReturnType<typeof setInterval> | undefined;

  constructor(track: InputAudioTrack, onError: (error: unknown) => void) {
    this.sink = new AudioBufferSink(track);
    this.onError = onError;
  }

  /** Media time that is audible right now. */
  get currentTime(): number {
    if (!this.playing || !this.anchored || !this.context) return this.anchorMedia;
    return Math.max(this.anchorMedia, this.scheduledTime() - this.latency());
  }

  start(fromSeconds: number, clock?: () => number): void {
    this.stop();
    this.context ??= new AudioContext();
    this.playing = true;
    this.anchorMedia = fromSeconds;
    const run = ++this.run;
    void this.pump(run, fromSeconds, clock).catch((error) => {
      if (run === this.run) this.onError(error);
    });

    if (clock) {
      this.driftTimer = setInterval(() => {
        if (this.anchored && Math.abs(this.currentTime - clock()) > DRIFT_TOLERANCE_SECONDS) {
          this.start(clock(), clock);
        }
      }, DRIFT_CHECK_MS);
    }
  }

  stop(): void {
    this.anchorMedia = this.currentTime;
    this.run++;
    this.playing = false;
    this.anchored = false;
    clearInterval(this.driftTimer);
    for (const node of this.nodes) node.stop();
    this.nodes.clear();
  }

  dispose(): void {
    this.stop();
    void this.context?.close();
    this.context = null;
  }

  private scheduledTime(): number {
    return this.anchorMedia + this.context!.currentTime - this.anchorContext;
  }

  private latency(): number {
    return this.context?.outputLatency || this.context?.baseLatency || 0;
  }

  private async pump(run: number, fromSeconds: number, clock?: () => number): Promise<void> {
    const context = this.context!;
    // until the audio device runs, currentTime stands still and would anchor wrong
    await context.resume();

    for await (const { buffer, timestamp, duration } of joinBuffers(this.sink.buffers(fromSeconds))) {
      if (run !== this.run) return;

      if (!this.anchored) {
        this.anchorContext = context.currentTime;
        this.anchorMedia = clock ? clock() + this.latency() : fromSeconds;
        this.anchored = true;
      }

      const startAt = this.anchorContext + timestamp - this.anchorMedia;
      const late = Math.max(0, context.currentTime - startAt);
      if (late < duration) {
        const node = context.createBufferSource();
        node.buffer = buffer;
        node.connect(context.destination);
        node.onended = () => this.nodes.delete(node);
        node.start(startAt + late, late);
        this.nodes.add(node);
      }

      while (startAt - context.currentTime > SCHEDULE_AHEAD_SECONDS) {
        await wait(SCHEDULE_POLL_MS);
        if (run !== this.run) return;
      }
    }
  }
}
