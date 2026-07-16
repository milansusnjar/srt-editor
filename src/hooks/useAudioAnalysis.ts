import { useEffect, useRef, useState } from "preact/hooks";
import {
  AudioAnalysis,
  combineAnalyses,
  computeAudioAnalysis,
  ANALYSIS_FRAME_MS,
} from "../utils/audioAnalysis";
import { getCachedAnalysis, putCachedAnalysis } from "../utils/audioAnalysisCache";
import {
  extractPcmForAnalysis,
  terminateVideoPrep,
  ANALYSIS_PCM_SAMPLE_RATE,
} from "../utils/videoPrep";
import { formatError } from "../utils/formatError";
import type { PrepDebugEvent } from "../utils/videoPrepTypes";

export type AnalysisStatus = "idle" | "waiting" | "running" | "done" | "error";

/** Extract PCM in slices so neither the wasm heap nor JS ever holds a whole movie. */
const CHUNK_SECONDS = 20 * 60;
const FRAMES_PER_CHUNK = (CHUNK_SECONDS * 1000) / ANALYSIS_FRAME_MS;

/**
 * Produces frame-level audio analysis (peaks + energy) for the loaded video.
 * Runs only when `readyToStart` is true so it never competes with the
 * playback-prep ffmpeg jobs (there is a single shared ffmpeg worker). Once the
 * analysis is done the worker is terminated to release its wasm heap — it is
 * the last ffmpeg job for the loaded file.
 */
export function useAudioAnalysis(
  sourceFile: File | null,
  readyToStart: boolean,
  mediaDurationMs: number,
  onDebug?: (event: PrepDebugEvent) => void,
) {
  const [analysis, setAnalysis] = useState<AudioAnalysis | null>(null);
  const [status, setStatus] = useState<AnalysisStatus>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const runFileRef = useRef<File | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const onDebugRef = useRef(onDebug);
  onDebugRef.current = onDebug;

  useEffect(() => {
    if (!sourceFile) {
      runFileRef.current = null;
      abortRef.current?.abort();
      setAnalysis(null);
      setStatus("idle");
      setProgress(0);
      setError("");
      return;
    }

    if (runFileRef.current === sourceFile) return;

    if (!readyToStart || mediaDurationMs <= 0) {
      abortRef.current?.abort();
      setAnalysis(null);
      setStatus("waiting");
      setProgress(0);
      setError("");

      // a cached analysis needs no ffmpeg — serve it immediately instead of
      // waiting for the playback-prep chain to finish
      let stale = false;
      void getCachedAnalysis(sourceFile)
        .then((cached) => {
          if (stale || !cached || runFileRef.current === sourceFile) return;
          runFileRef.current = sourceFile;
          onDebugRef.current?.({ type: "state", message: "analysis cache hit (before prep finished)" });
          setAnalysis(cached);
          setStatus("done");
          setProgress(1);
        })
        .catch(() => undefined);
      return () => {
        stale = true;
      };
    }

    runFileRef.current = sourceFile;
    const abortController = new AbortController();
    abortRef.current = abortController;
    setAnalysis(null);
    setStatus("running");
    setProgress(0);
    setError("");

    void (async () => {
      try {
        const cached = await getCachedAnalysis(sourceFile);
        if (abortController.signal.aborted) return;
        if (cached) {
          onDebugRef.current?.({ type: "state", message: "analysis cache hit" });
          setAnalysis(cached);
          setStatus("done");
          setProgress(1);
          terminateVideoPrep();
          return;
        }

        const totalChunks = Math.max(1, Math.ceil(mediaDurationMs / 1000 / CHUNK_SECONDS));
        const chunks: AudioAnalysis[] = [];
        for (let i = 0; i < totalChunks; i++) {
          const pcm = await extractPcmForAnalysis(
            sourceFile,
            { startSeconds: i * CHUNK_SECONDS, durationSeconds: CHUNK_SECONDS },
            (value) => {
              if (!abortController.signal.aborted) setProgress((i + value) / totalChunks);
            },
            abortController.signal,
            (event) => onDebugRef.current?.(event),
          );
          if (abortController.signal.aborted) return;
          chunks.push(computeAudioAnalysis(pcm, ANALYSIS_PCM_SAMPLE_RATE, ANALYSIS_FRAME_MS));
        }

        const combined = combineAnalyses(chunks, FRAMES_PER_CHUNK);
        await putCachedAnalysis(sourceFile, combined).catch(() => undefined);
        if (abortController.signal.aborted) return;

        setAnalysis(combined);
        setStatus("done");
        setProgress(1);
        // last ffmpeg job for this file — release the wasm heap
        terminateVideoPrep();
      } catch (err) {
        if (abortController.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        onDebugRef.current?.({ type: "state", message: `analysis failed: ${formatError(err, "unknown")}` });
        setStatus("error");
        setError(formatError(err, "Could not analyze the audio track."));
        terminateVideoPrep();
      }
    })();
  }, [sourceFile, readyToStart, mediaDurationMs]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  return { analysis, status, progress, error };
}
