import { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";
import { fetchFile } from "@ffmpeg/util";
import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";
import workerURL from "@ffmpeg/ffmpeg/worker?url";
import { formatError } from "./formatError";
import type { PreparedPlayback, PrepProgress, PlaybackMode } from "./videoPrepTypes";

export type { PrepProgress, PreparedPlayback, PlaybackMode } from "./videoPrepTypes";

/** Above this size, remux/copy would create a file too large for browser memory. */
const COPY_SAFE_MAX_BYTES = 150 * 1024 * 1024;
const MAX_MEMFS_INPUT_BYTES = 750 * 1024 * 1024;

interface PrepStrategy {
  label: string;
  mode: PlaybackMode;
  outputName: string;
  mimeType: string;
  outputArgs: string[];
}

const STREAM_MAP = ["-map", "0:v:0", "-map", "0:a:0", "-sn", "-dn"];

const COPY_STRATEGIES: PrepStrategy[] = [
  {
    label: "copy video stream",
    mode: "video",
    outputName: "output.mp4",
    mimeType: "video/mp4",
    outputArgs: [
      ...STREAM_MAP,
      "-c:v", "copy",
      "-bsf:v", "dump_extra",
      "-tag:v", "avc1",
      "-c:a", "aac",
      "-b:a", "128k",
      "-ac", "2",
      "-movflags", "+faststart",
    ],
  },
  {
    label: "copy video without bitstream filter",
    mode: "video",
    outputName: "output.mp4",
    mimeType: "video/mp4",
    outputArgs: [
      ...STREAM_MAP,
      "-c:v", "copy",
      "-c:a", "aac",
      "-b:a", "128k",
      "-ac", "2",
      "-movflags", "+faststart",
    ],
  },
];

const AUDIO_ONLY_STRATEGY: PrepStrategy = {
  label: "audio-only preview",
  mode: "audio",
  outputName: "output.m4a",
  mimeType: "audio/mp4",
  outputArgs: [
    "-map", "0:a:0",
    "-vn",
    "-c:a", "aac",
    "-b:a", "64k",
    "-ac", "2",
  ],
};

let ffmpegInstance: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;

class FfmpegLogCapture {
  private lines: string[] = [];

  attach(ffmpeg: FFmpeg): void {
    ffmpeg.on("log", this.handler);
  }

  detach(ffmpeg: FFmpeg): void {
    ffmpeg.off("log", this.handler);
  }

  reset(): void {
    this.lines = [];
  }

  private handler = ({ message }: { message: string }) => {
    this.lines.push(message.trim());
    if (this.lines.length > 40) this.lines.shift();
  };

  lastErrorLine(): string | undefined {
    return [...this.lines].reverse().find((line) => /error|invalid|failed|not found|unsupported|cannot|allocation/i.test(line));
  }

  tail(count = 4): string {
    return this.lines.slice(-count).filter(Boolean).join(" ");
  }
}

export function usesAudioOnlyPrep(file: File): boolean {
  return file.size > COPY_SAFE_MAX_BYTES;
}

export function getPrepStrategies(file: File): PrepStrategy[] {
  if (usesAudioOnlyPrep(file)) return [AUDIO_ONLY_STRATEGY];
  return [...COPY_STRATEGIES, AUDIO_ONLY_STRATEGY];
}

async function getFFmpeg(onLoading?: () => void): Promise<FFmpeg> {
  if (ffmpegInstance?.loaded) return ffmpegInstance;

  if (!loadPromise) {
    loadPromise = (async () => {
      onLoading?.();
      const ffmpeg = new FFmpeg();
      await ffmpeg.load({
        coreURL,
        wasmURL,
        classWorkerURL: workerURL,
      });
      ffmpegInstance = ffmpeg;
      return ffmpeg;
    })().catch((error) => {
      loadPromise = null;
      throw error;
    });
  }

  return loadPromise;
}

function inputNameForFile(file: File): string {
  const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "mkv";
  return `source.${ext}`;
}

async function cleanupMount(ffmpeg: FFmpeg, mountPoint: string): Promise<void> {
  try {
    await ffmpeg.unmount(mountPoint);
  } catch {
    // mount may not exist
  }
  try {
    await ffmpeg.deleteDir(mountPoint);
  } catch {
    // dir may not exist
  }
}

async function mountInputFile(
  ffmpeg: FFmpeg,
  file: File,
): Promise<{ inputPath: string; cleanup: () => Promise<void> }> {
  const inputName = inputNameForFile(file);
  const mountPoint = "/input";
  const inputPath = `${mountPoint}/${inputName}`;

  await cleanupMount(ffmpeg, mountPoint);
  await ffmpeg.createDir(mountPoint);

  const mounted = await ffmpeg.mount(
    FFFSType.WORKERFS,
    { blobs: [{ name: inputName, data: file }] },
    mountPoint,
  );

  if (mounted !== false) {
    return {
      inputPath,
      cleanup: async () => {
        await cleanupMount(ffmpeg, mountPoint);
      },
    };
  }

  await cleanupMount(ffmpeg, mountPoint);

  if (file.size > MAX_MEMFS_INPUT_BYTES) {
    throw new Error(
      "This video is too large to prepare without streaming file access, and the browser blocked direct file mounting.",
    );
  }

  await ffmpeg.writeFile(inputName, await fetchFile(file));
  return {
    inputPath: inputName,
    cleanup: async () => {
      try {
        await ffmpeg.deleteFile(inputName);
      } catch {
        // file may already be gone
      }
    },
  };
}

async function runPrepStrategy(
  ffmpeg: FFmpeg,
  inputPath: string,
  strategy: PrepStrategy,
  signal?: AbortSignal,
): Promise<number> {
  for (const staleOutput of ["output.mp4", "output.m4a"]) {
    try {
      await ffmpeg.deleteFile(staleOutput);
    } catch {
      // no previous output
    }
  }

  return ffmpeg.exec(["-i", inputPath, ...strategy.outputArgs, strategy.outputName], undefined, { signal });
}

function buildPrepError(logs: FfmpegLogCapture, cause: unknown): Error {
  const detail = logs.lastErrorLine() || logs.tail();
  const base = formatError(cause, "Video preparation failed");

  if (/allocation failed|RangeError|out of memory/i.test(`${base} ${detail}`)) {
    return new Error(
      "The browser ran out of memory while preparing this video. Try closing other tabs, then reload and try again.",
    );
  }

  return new Error(detail ? `${base}. ${detail}` : base);
}

export async function prepareVideoForBrowser(
  file: File,
  onProgress: (progress: PrepProgress) => void,
  signal?: AbortSignal,
): Promise<PreparedPlayback> {
  const strategies = getPrepStrategies(file);
  const audioOnly = usesAudioOnlyPrep(file);

  onProgress({ phase: "loading-tools", progress: 0, message: "Loading video tools…" });

  const logs = new FfmpegLogCapture();
  const ffmpeg = await getFFmpeg(() => {
    onProgress({ phase: "loading-tools", progress: 0.02, message: "Loading video tools…" });
  });

  logs.attach(ffmpeg);

  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  let cleanup = async () => {};

  const handleProgress = ({ progress }: { progress: number }) => {
    onProgress({
      phase: "preparing",
      progress: 0.08 + progress * 0.9,
      message: audioOnly
        ? `Preparing audio for sync… ${Math.round(progress * 100)}%`
        : `Converting audio for browser playback… ${Math.round(progress * 100)}%`,
    });
  };

  ffmpeg.on("progress", handleProgress);

  try {
    onProgress({
      phase: "preparing",
      progress: 0.05,
      message: audioOnly
        ? "Converting audio only for fast sync (no video re-encode)…"
        : "Preparing video for browser playback…",
    });

    logs.reset();
    const mounted = await mountInputFile(ffmpeg, file);
    cleanup = mounted.cleanup;

    let lastFailure: unknown = new Error("Video preparation failed");

    for (const strategy of strategies) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      onProgress({
        phase: "preparing",
        progress: 0.08,
        message: audioOnly
          ? "Converting audio for browser playback…"
          : `Preparing video (${strategy.label})…`,
      });

      logs.reset();

      try {
        const exitCode = await runPrepStrategy(ffmpeg, mounted.inputPath, strategy, signal);
        if (exitCode !== 0) {
          lastFailure = new Error(`ffmpeg exited with code ${exitCode}`);
          continue;
        }

        const data = await ffmpeg.readFile(strategy.outputName);
        await ffmpeg.deleteFile(strategy.outputName);
        await cleanup();

        onProgress({ phase: "done", progress: 1, message: "Ready" });
        return {
          blob: new Blob([data as BlobPart], { type: strategy.mimeType }),
          mode: strategy.mode,
        };
      } catch (error) {
        lastFailure = error;
        if (/allocation failed|RangeError|out of memory/i.test(formatError(error, ""))) {
          for (const staleOutput of ["output.mp4", "output.m4a"]) {
            try {
              await ffmpeg.deleteFile(staleOutput);
            } catch {
              // partial output may not exist
            }
          }
          continue;
        }
        throw error;
      }
    }

    throw buildPrepError(logs, lastFailure);
  } catch (error) {
    for (const staleOutput of ["output.mp4", "output.m4a"]) {
      try {
        await ffmpeg.deleteFile(staleOutput);
      } catch {
        // output may not exist
      }
    }
    await cleanup();
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    if (error instanceof Error && !/allocation failed|RangeError/i.test(error.message)) throw error;
    throw buildPrepError(logs, error);
  } finally {
    ffmpeg.off("progress", handleProgress);
    logs.detach(ffmpeg);
  }
}

export function terminateVideoPrep(): void {
  if (ffmpegInstance) {
    ffmpegInstance.terminate();
    ffmpegInstance = null;
    loadPromise = null;
  }
}

/** @deprecated Use usesAudioOnlyPrep */
export function usesSyncProxy(file: File): boolean {
  return usesAudioOnlyPrep(file);
}
