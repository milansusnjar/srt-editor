import { Subtitle } from "../types";

export interface TimingTransform {
  subtitleFps: number;
  videoFps: number;
  offsetMs: number;
  customScale?: number | null;
}

export function getTimingScale(subtitleFps: number, videoFps: number): number {
  if (subtitleFps <= 0 || videoFps <= 0) return 1;
  return subtitleFps / videoFps;
}

export function getTransformScale(transform: TimingTransform): number {
  if (typeof transform.customScale === "number" && transform.customScale > 0) {
    return transform.customScale;
  }
  return getTimingScale(transform.subtitleFps, transform.videoFps);
}

export function transformTimestamp(ms: number, transform: TimingTransform): number {
  const scale = getTransformScale(transform);
  return Math.round(ms * scale + transform.offsetMs);
}

export function calculateTwoPointTransform(
  subtitleTimeA: number,
  videoTimeA: number,
  subtitleTimeB: number,
  videoTimeB: number,
): { scale: number; offsetMs: number } | null {
  const subtitleDelta = subtitleTimeB - subtitleTimeA;
  const videoDelta = videoTimeB - videoTimeA;
  if (subtitleDelta <= 0 || videoDelta <= 0) return null;

  const scale = videoDelta / subtitleDelta;
  return {
    scale,
    offsetMs: Math.round(videoTimeA - subtitleTimeA * scale),
  };
}

export function calculateOffsetFromPoint(
  subtitleTime: number,
  videoTime: number,
  transform: TimingTransform,
): number {
  return Math.round(videoTime - subtitleTime * getTransformScale(transform));
}

export function transformSubtitles(
  subtitles: Subtitle[],
  transform: TimingTransform,
): Subtitle[] {
  return subtitles
    .map((sub) => ({
      ...sub,
      startMs: Math.max(0, transformTimestamp(sub.startMs, transform)),
      endMs: transformTimestamp(sub.endMs, transform),
      lines: [...sub.lines],
    }))
    .filter((sub) => sub.endMs > sub.startMs);
}
