const JOIN_SECONDS = 0.1;
const GAP_TOLERANCE_SECONDS = 0.001;

export interface TimedBuffer {
  buffer: AudioBuffer;
  timestamp: number;
  duration: number;
}

/**
 * Joins consecutive buffers into ~100 ms ones. TrueHD decodes into buffers
 * under 1 ms, far too many to schedule one by one.
 */
export async function* joinBuffers(source: AsyncIterable<TimedBuffer>): AsyncGenerator<TimedBuffer, void, unknown> {
  let pending: TimedBuffer[] = [];
  let seconds = 0;

  for await (const item of source) {
    const first = pending[0];
    if (first && !(
      Math.abs(first.timestamp + seconds - item.timestamp) < GAP_TOLERANCE_SECONDS &&
      first.buffer.sampleRate === item.buffer.sampleRate &&
      first.buffer.numberOfChannels === item.buffer.numberOfChannels
    )) {
      yield join(pending);
      pending = [];
      seconds = 0;
    }
    pending.push(item);
    seconds += item.duration;
    if (seconds >= JOIN_SECONDS) {
      yield join(pending);
      pending = [];
      seconds = 0;
    }
  }
  if (pending.length > 0) yield join(pending);
}

function join(items: TimedBuffer[]): TimedBuffer {
  if (items.length === 1) return items[0];
  const { numberOfChannels, sampleRate } = items[0].buffer;
  const length = items.reduce((sum, item) => sum + item.buffer.length, 0);
  const buffer = new AudioBuffer({ length, numberOfChannels, sampleRate });
  let offset = 0;
  for (const item of items) {
    for (let channel = 0; channel < numberOfChannels; channel++) {
      buffer.copyToChannel(item.buffer.getChannelData(channel), channel, offset);
    }
    offset += item.buffer.length;
  }
  return { buffer, timestamp: items[0].timestamp, duration: length / sampleRate };
}
