import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { joinBuffers, TimedBuffer } from "./joinBuffers";

class FakeAudioBuffer {
  private data: Float32Array[];
  readonly length: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  constructor(options: { length: number; numberOfChannels: number; sampleRate: number }) {
    this.length = options.length;
    this.numberOfChannels = options.numberOfChannels;
    this.sampleRate = options.sampleRate;
    this.data = Array.from({ length: options.numberOfChannels }, () => new Float32Array(options.length));
  }
  getChannelData(channel: number) {
    return this.data[channel];
  }
  copyToChannel(source: Float32Array, channel: number, offset: number) {
    this.data[channel].set(source, offset);
  }
}

beforeAll(() => void vi.stubGlobal("AudioBuffer", FakeAudioBuffer));
afterAll(() => void vi.unstubAllGlobals());

function chunk(timestamp: number, length: number, value = 1): TimedBuffer {
  const buffer = new FakeAudioBuffer({ length, numberOfChannels: 1, sampleRate: 1000 });
  buffer.getChannelData(0).fill(value);
  return { buffer: buffer as unknown as AudioBuffer, timestamp, duration: length / 1000 };
}

async function collect(chunks: TimedBuffer[]): Promise<TimedBuffer[]> {
  async function* source() {
    yield* chunks;
  }
  const result: TimedBuffer[] = [];
  for await (const item of joinBuffers(source())) result.push(item);
  return result;
}

describe("joinBuffers", () => {
  it("joins small consecutive buffers and keeps the order of samples", async () => {
    const joined = await collect([chunk(0, 50, 1), chunk(0.05, 50, 2), chunk(0.1, 30, 3)]);
    expect(joined.map((item) => [item.timestamp, item.buffer.length])).toEqual([[0, 100], [0.1, 30]]);
    expect(joined[0].buffer.getChannelData(0)[49]).toBe(1);
    expect(joined[0].buffer.getChannelData(0)[50]).toBe(2);
  });

  it("does not join across a gap", async () => {
    const joined = await collect([chunk(0, 20), chunk(1, 20)]);
    expect(joined.map((item) => item.timestamp)).toEqual([0, 1]);
  });
});
