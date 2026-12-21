import { ALL_FORMATS, BlobSource, Input, InputAudioTrack } from "mediabunny";
import { registerAc3Decoder } from "@mediabunny/ac3";
import { registerDtsDecoder } from "@mediabunny/dts";
import { registerTrueHdDecoder } from "@mediabunny/truehd";

registerAc3Decoder();
registerDtsDecoder();
registerTrueHdDecoder();

/** Codecs media elements play themselves; the app decodes everything else. */
const NATIVE_CODECS = new Set(["aac", "mp3", "opus", "vorbis", "flac"]);

export interface MediaAudio {
  input: Input;
  /** Track the app decodes for the waveform and, when needed, for sound. */
  track: InputAudioTrack | null;
  /** True when the media element plays the file's default audio track itself. */
  native: boolean;
  description: string;
}

export function isNativeCodec(codec: string | null): boolean {
  return codec !== null && (NATIVE_CODECS.has(codec) || codec.startsWith("pcm-"));
}

/**
 * Reads the file's track list without loading the file. Falls back to the first
 * decodable track when the default one is unsupported.
 */
export async function openMediaAudio(file: File): Promise<MediaAudio> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const tracks = await input.getAudioTracks();
    if (tracks.length === 0) return { input, track: null, native: true, description: "no audio track" };

    const native = isNativeCodec(await tracks[0].getCodec());
    let track: InputAudioTrack | null = null;
    for (const candidate of tracks) {
      if (await candidate.canDecode()) {
        track = candidate;
        break;
      }
    }

    const codecs = await Promise.all(
      tracks.map(async (item) => (await item.getCodec()) ?? String(await item.getInternalCodecId())),
    );
    return { input, track, native, description: `audio tracks: ${codecs.join(", ")}` };
  } catch (error) {
    input.dispose();
    throw error;
  }
}
