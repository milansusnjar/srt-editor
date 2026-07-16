import { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";
import { fetchFile } from "@ffmpeg/util";
import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";
import workerURL from "@ffmpeg/ffmpeg/worker?url";
import { formatError } from "./formatError";
import type { PreparedPlayback, PrepDebugEvent, PrepProgress, PlaybackMode } from "./videoPrepTypes";

export type { PrepProgress, PreparedPlayback, PlaybackMode } from "./videoPrepTypes";

/** Above this size, remux/copy would create a file too large for browser memory. */
const COPY_SAFE_MAX_BYTES = 150 * 1024 * 1024;
const MAX_MEMFS_INPUT_BYTES = 750 * 1024 * 1024;
const AUDIO_PREVIEW_SECONDS = 5 * 60;
const AUDIO_PREVIEW_MINUTES = AUDIO_PREVIEW_SECONDS / 60;

interface PrepStrategy {
  label: string;
  mode: PlaybackMode;
  outputName: string;
  mimeType: string;
  outputArgs: string[];
}

const STREAM_MAP = ["-map", "0:v:0", "-map", "0:a:0", "-sn", "-dn"];

// Plain copy first: MKV stores H.264 in AVCC form, which maps directly to MP4.
// The dump_extra variant injects Annex-B extradata into the AVCC stream and
// corrupts it ("Invalid NAL unit size") for normal files, so it is only a
// fallback for streams where the plain copy fails outright.
const COPY_STRATEGIES: PrepStrategy[] = [
  {
    label: "copy video stream",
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
  {
    label: "copy video with dump_extra bitstream filter",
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

const AUDIO_PREVIEW_STRATEGY: PrepStrategy = {
  ...AUDIO_ONLY_STRATEGY,
  label: "audio preview",
  outputName: "preview.m4a",
  outputArgs: [
    "-map", "0:a:0",
    "-vn",
    "-t", String(AUDIO_PREVIEW_SECONDS),
    "-c:a", "aac",
    "-b:a", "64k",
    "-ac", "2",
  ],
};

let ffmpegInstance: FFmpeg | null = null;
let loadingFfmpeg: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;
let prepState: "idle" | "loading-tools" | "preparing" = "idle";
let prepRunId = 0;

class FfmpegLogCapture {
  private lines: string[] = [];
  private onDebug?: (event: PrepDebugEvent) => void;

  constructor(onDebug?: (event: PrepDebugEvent) => void) {
    this.onDebug = onDebug;
  }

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
    const line = message.trim();
    this.lines.push(line);
    if (line) this.onDebug?.({ type: "ffmpeg", message: line });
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
    loadPromise = loadFfmpeg(onLoading).catch((error) => {
      loadingFfmpeg?.terminate();
      loadingFfmpeg = null;
      loadPromise = null;
      throw error;
    });
  }

  return loadPromise;
}

async function loadFfmpeg(onLoading?: () => void): Promise<FFmpeg> {
  onLoading?.();
  const ffmpeg = new FFmpeg();
  loadingFfmpeg = ffmpeg;
  try {
    await ffmpeg.load({
      coreURL,
      wasmURL,
      classWorkerURL: workerURL,
    });
    ffmpegInstance = ffmpeg;
    return ffmpeg;
  } finally {
    if (loadingFfmpeg === ffmpeg) loadingFfmpeg = null;
  }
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

async function deleteStaleOutputs(ffmpeg: FFmpeg): Promise<void> {
  for (const staleOutput of ["output.mp4", "output.m4a", "preview.m4a", "analysis.pcm"]) {
    try {
      await ffmpeg.deleteFile(staleOutput);
    } catch {
      // no previous output
    }
  }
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
  onDebug?: (event: PrepDebugEvent) => void,
): Promise<PreparedPlayback> {
  const runId = ++prepRunId;
  const strategies = getPrepStrategies(file);
  const audioOnly = usesAudioOnlyPrep(file);

  onDebug?.({ type: "state", message: `prepare start: ${file.name} (${Math.round(file.size / 1024 / 1024)} MB)` });

  if (!ffmpegInstance?.loaded) {
    prepState = "loading-tools";
    onDebug?.({ type: "state", message: "ffmpeg load start" });
    onProgress({ phase: "loading-tools", progress: 0, message: "Loading video tools…" });
  } else {
    onDebug?.({ type: "state", message: "ffmpeg already loaded; reusing worker" });
  }

  const logs = new FfmpegLogCapture(onDebug);
  const ffmpeg = await getFFmpeg(() => {
    onProgress({ phase: "loading-tools", progress: 0.02, message: "Loading video tools…" });
  });

  onDebug?.({ type: "state", message: "ffmpeg ready" });
  if (runId === prepRunId) prepState = "preparing";
  onDebug?.({ type: "state", message: `prep run active: ${runId === prepRunId ? "yes" : "no"}` });
  logs.attach(ffmpeg);

  if (signal?.aborted) {
    onDebug?.({ type: "state", message: "prepare aborted before mount" });
    throw new DOMException("Aborted", "AbortError");
  }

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
  onDebug?.({ type: "state", message: "progress listener attached" });

  try {
    onDebug?.({ type: "state", message: "preparing progress update" });
    onProgress({
      phase: "preparing",
      progress: 0.05,
      message: audioOnly
        ? "Converting audio only for fast sync (no video re-encode)…"
        : "Preparing video for browser playback…",
    });

    logs.reset();
    onDebug?.({ type: "state", message: "mount input start" });
    const mounted = await mountInputFile(ffmpeg, file);
    onDebug?.({ type: "state", message: `mount input done: ${mounted.inputPath}` });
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
      onDebug?.({
        type: "state",
        message: `exec start: ffmpeg -i ${mounted.inputPath} ${strategy.outputArgs.join(" ")} ${strategy.outputName}`,
      });

      try {
        const exitCode = await runPrepStrategy(ffmpeg, mounted.inputPath, strategy, signal);
        onDebug?.({ type: "state", message: `exec finished with code ${exitCode}` });
        if (exitCode !== 0) {
          lastFailure = new Error(`ffmpeg exited with code ${exitCode}`);
          continue;
        }

        onDebug?.({ type: "state", message: `read output start: ${strategy.outputName}` });
        const data = await ffmpeg.readFile(strategy.outputName);
        onDebug?.({ type: "state", message: `read output done: ${Math.round((data as Uint8Array).byteLength / 1024 / 1024)} MB` });
        await ffmpeg.deleteFile(strategy.outputName);
        await cleanup();
        onDebug?.({ type: "state", message: "cleanup done" });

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
    onDebug?.({ type: "state", message: `prepare error: ${formatError(error, "unknown")}` });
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
    onDebug?.({ type: "state", message: "prepare finished" });
    if (runId === prepRunId) prepState = "idle";
  }
}

export async function prepareAudioPreviewForBrowser(
  file: File,
  onProgress: (progress: PrepProgress) => void,
  signal?: AbortSignal,
  onDebug?: (event: PrepDebugEvent) => void,
): Promise<PreparedPlayback> {
  const runId = ++prepRunId;
  onDebug?.({ type: "state", message: `preview start: ${file.name} (${Math.round(file.size / 1024 / 1024)} MB)` });

  if (!ffmpegInstance?.loaded) {
    prepState = "loading-tools";
    onDebug?.({ type: "state", message: "ffmpeg load start" });
    onProgress({ phase: "loading-tools", progress: 0, message: "Loading video tools…" });
  } else {
    onDebug?.({ type: "state", message: "ffmpeg already loaded; reusing worker" });
  }

  const logs = new FfmpegLogCapture(onDebug);
  const ffmpeg = await getFFmpeg(() => {
    onProgress({ phase: "loading-tools", progress: 0.02, message: "Loading video tools…" });
  });

  onDebug?.({ type: "state", message: "ffmpeg ready" });
  if (runId === prepRunId) prepState = "preparing";
  logs.attach(ffmpeg);

  if (signal?.aborted) {
    onDebug?.({ type: "state", message: "preview aborted before mount" });
    throw new DOMException("Aborted", "AbortError");
  }

  let cleanup = async () => {};
  const handleProgress = ({ progress }: { progress: number }) => {
    const previewProgress = Math.min(1, progress / 0.05);
    onProgress({
      phase: "preparing",
      progress: 0.08 + previewProgress * 0.9,
      message: `Preparing preview audio… ${Math.round(previewProgress * 100)}%`,
    });
  };

  ffmpeg.on("progress", handleProgress);

  try {
    onProgress({
      phase: "preparing",
      progress: 0.05,
      message: `Preparing first ${AUDIO_PREVIEW_MINUTES} minutes of audio…`,
    });

    logs.reset();
    onDebug?.({ type: "state", message: "preview mount input start" });
    const mounted = await mountInputFile(ffmpeg, file);
    cleanup = mounted.cleanup;
    onDebug?.({ type: "state", message: `preview mount input done: ${mounted.inputPath}` });

    await deleteStaleOutputs(ffmpeg);
    onDebug?.({
      type: "state",
      message: `preview exec start: ffmpeg -i ${mounted.inputPath} ${AUDIO_PREVIEW_STRATEGY.outputArgs.join(" ")} ${AUDIO_PREVIEW_STRATEGY.outputName}`,
    });

    const exitCode = await runPrepStrategy(ffmpeg, mounted.inputPath, AUDIO_PREVIEW_STRATEGY, signal);
    onDebug?.({ type: "state", message: `preview exec finished with code ${exitCode}` });
    if (exitCode !== 0) throw new Error(`ffmpeg exited with code ${exitCode}`);

    onDebug?.({ type: "state", message: `preview read output start: ${AUDIO_PREVIEW_STRATEGY.outputName}` });
    const data = await ffmpeg.readFile(AUDIO_PREVIEW_STRATEGY.outputName);
    onDebug?.({ type: "state", message: `preview read output done: ${Math.round((data as Uint8Array).byteLength / 1024 / 1024)} MB` });
    await ffmpeg.deleteFile(AUDIO_PREVIEW_STRATEGY.outputName);
    await cleanup();
    onDebug?.({ type: "state", message: "preview cleanup done" });

    onProgress({ phase: "preview-ready", progress: 1, message: "Preview ready" });
    return {
      blob: new Blob([data as BlobPart], { type: AUDIO_PREVIEW_STRATEGY.mimeType }),
      mode: "audio",
    };
  } catch (error) {
    onDebug?.({ type: "state", message: `preview error: ${formatError(error, "unknown")}` });
    await deleteStaleOutputs(ffmpeg);
    await cleanup();
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    if (error instanceof Error && !/allocation failed|RangeError/i.test(error.message)) throw error;
    throw buildPrepError(logs, error);
  } finally {
    ffmpeg.off("progress", handleProgress);
    logs.detach(ffmpeg);
    onDebug?.({ type: "state", message: "preview finished" });
    if (runId === prepRunId) prepState = "idle";
  }
}

export const ANALYSIS_PCM_SAMPLE_RATE = 8000;

export interface PcmChunkRange {
  startSeconds: number;
  durationSeconds: number;
}

/**
 * Decode a slice of the first audio track to low-rate mono PCM (s16le) for
 * waveform and auto-sync analysis. Callers extract the file in chunks so the
 * wasm filesystem never holds more than one slice — a whole movie's PCM at
 * once grows the ffmpeg heap past what the renderer can afford.
 */
export async function extractPcmForAnalysis(
  file: File,
  range: PcmChunkRange,
  onProgress: (progress: number) => void,
  signal?: AbortSignal,
  onDebug?: (event: PrepDebugEvent) => void,
): Promise<Int16Array> {
  const runId = ++prepRunId;
  onDebug?.({ type: "state", message: `pcm analysis start: ${file.name}` });

  if (!ffmpegInstance?.loaded) prepState = "loading-tools";
  const logs = new FfmpegLogCapture(onDebug);
  const ffmpeg = await getFFmpeg();

  if (runId === prepRunId) prepState = "preparing";
  logs.attach(ffmpeg);

  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  let cleanup = async () => {};
  const handleProgress = ({ progress }: { progress: number }) => {
    onProgress(Math.max(0, Math.min(1, progress)));
  };
  ffmpeg.on("progress", handleProgress);

  try {
    logs.reset();
    const mounted = await mountInputFile(ffmpeg, file);
    cleanup = mounted.cleanup;
    await deleteStaleOutputs(ffmpeg);

    const args = [
      "-ss", String(range.startSeconds),
      "-t", String(range.durationSeconds),
      "-i", mounted.inputPath,
      "-map", "0:a:0",
      "-vn",
      "-ac", "1",
      "-ar", String(ANALYSIS_PCM_SAMPLE_RATE),
      "-f", "s16le",
      "analysis.pcm",
    ];
    onDebug?.({ type: "state", message: `pcm exec start: ffmpeg ${args.join(" ")}` });
    const exitCode = await ffmpeg.exec(args, undefined, { signal });
    onDebug?.({ type: "state", message: `pcm exec finished with code ${exitCode}` });
    if (exitCode !== 0) throw buildPrepError(logs, new Error(`ffmpeg exited with code ${exitCode}`));

    const data = await ffmpeg.readFile("analysis.pcm");
    onDebug?.({ type: "state", message: `pcm read done: ${Math.round((data as Uint8Array).byteLength / 1024 / 1024)} MB` });
    await ffmpeg.deleteFile("analysis.pcm");
    await cleanup();

    const bytes = data as Uint8Array;
    return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  } catch (error) {
    onDebug?.({ type: "state", message: `pcm error: ${formatError(error, "unknown")}` });
    await deleteStaleOutputs(ffmpeg);
    await cleanup();
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    if (error instanceof Error && !/allocation failed|RangeError/i.test(error.message)) throw error;
    throw buildPrepError(logs, error);
  } finally {
    ffmpeg.off("progress", handleProgress);
    logs.detach(ffmpeg);
    onDebug?.({ type: "state", message: "pcm analysis finished" });
    if (runId === prepRunId) prepState = "idle";
  }
}

export function cancelActiveVideoPrep(): boolean {
  if (prepState === "idle") return false;
  terminateVideoPrep();
  return true;
}

export function terminateVideoPrep(): void {
  prepRunId += 1;
  prepState = "idle";
  if (loadingFfmpeg) {
    loadingFfmpeg.terminate();
    loadingFfmpeg = null;
  }
  if (ffmpegInstance) {
    ffmpegInstance.terminate();
    ffmpegInstance = null;
  }
  loadPromise = null;
}

/** @deprecated Use usesAudioOnlyPrep */
export function usesSyncProxy(file: File): boolean {
  return usesAudioOnlyPrep(file);
}
