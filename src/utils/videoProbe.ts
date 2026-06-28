export type VideoContainer = "matroska" | "mp4" | "webm" | "avi" | "unknown";

export interface VideoProbeResult {
  needsPrep: boolean;
  reason?: string;
  container: VideoContainer;
}

const PROBE_BYTES = 8 * 1024 * 1024;

const UNSUPPORTED_AUDIO_MARKERS: Array<{ marker: string; label: string }> = [
  { marker: "A_EAC3", label: "Dolby Digital Plus (DDP)" },
  { marker: "A_AC3", label: "Dolby Digital (AC-3)" },
  { marker: "A_DTS", label: "DTS" },
  { marker: "A_TRUEHD", label: "Dolby TrueHD" },
  { marker: "A_MLP", label: "Dolby TrueHD" },
  { marker: "ec-3", label: "Dolby Digital Plus (DDP)" },
  { marker: "ac-3", label: "Dolby Digital (AC-3)" },
  { marker: "dtsx", label: "DTS:X" },
  { marker: "dtsc", label: "DTS" },
  { marker: "dts ", label: "DTS" },
];

function detectContainer(bytes: Uint8Array): VideoContainer {
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "matroska";
  }

  if (bytes.length >= 8) {
    const brand = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (brand === "ftyp") return "mp4";
  }

  if (bytes.length >= 4) {
    const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (signature === "RIFF") return "avi";
  }

  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45) {
    return "webm";
  }

  return "unknown";
}

function findUnsupportedAudio(text: string): string | null {
  for (const { marker, label } of UNSUPPORTED_AUDIO_MARKERS) {
    if (text.includes(marker)) return label;
  }
  return null;
}

export function probeVideoBytes(bytes: Uint8Array): VideoProbeResult {
  const container = detectContainer(bytes);
  const text = new TextDecoder("latin1").decode(bytes);
  const unsupported = findUnsupportedAudio(text);

  if (unsupported) {
    return {
      needsPrep: true,
      reason: `${unsupported} audio is not supported in the browser`,
      container,
    };
  }

  return { needsPrep: false, container };
}

export async function probeVideoFile(file: File): Promise<VideoProbeResult> {
  const chunk = file.slice(0, Math.min(file.size, PROBE_BYTES));
  const bytes = new Uint8Array(await chunk.arrayBuffer());
  return probeVideoBytes(bytes);
}

export function canPlayNatively(file: File): Promise<boolean> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;

    const finish = (value: boolean) => {
      clearTimeout(timeout);
      video.src = "";
      video.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };

    const timeout = window.setTimeout(() => finish(false), 12_000);

    video.onloadedmetadata = () => {
      finish(video.videoWidth > 0 && Number.isFinite(video.duration) && video.duration > 0);
    };
    video.onerror = () => finish(false);
    video.src = url;
  });
}
