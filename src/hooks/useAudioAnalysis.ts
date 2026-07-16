import { useEffect, useRef, useState } from "preact/hooks";
import { AudioAnalysis, computeAudioAnalysis, ANALYSIS_FRAME_MS } from "../utils/audioAnalysis";
import { getCachedAnalysis, putCachedAnalysis } from "../utils/audioAnalysisCache";
import { extractPcmForAnalysis, ANALYSIS_PCM_SAMPLE_RATE } from "../utils/videoPrep";
import { formatError } from "../utils/formatError";
import type { PrepDebugEvent } from "../utils/videoPrepTypes";

export type AnalysisStatus = "idle" | "waiting" | "running" | "done" | "error";

/**
 * Produces frame-level audio analysis (peaks + energy) for the loaded video.
 * Runs only when `readyToStart` is true so it never competes with the
 * playback-prep ffmpeg jobs (there is a single shared ffmpeg worker).
 */
export function useAudioAnalysis(
  sourceFile: File | null,
  readyToStart: boolean,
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

    if (!readyToStart) {
      abortRef.current?.abort();
      setAnalysis(null);
      setStatus("waiting");
      setProgress(0);
      setError("");
      return;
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
          return;
        }

        const pcm = await extractPcmForAnalysis(
          sourceFile,
          (value) => {
            if (!abortController.signal.aborted) setProgress(value);
          },
          abortController.signal,
          (event) => onDebugRef.current?.(event),
        );
        if (abortController.signal.aborted) return;

        const computed = computeAudioAnalysis(pcm, ANALYSIS_PCM_SAMPLE_RATE, ANALYSIS_FRAME_MS);
        await putCachedAnalysis(sourceFile, computed).catch(() => undefined);
        if (abortController.signal.aborted) return;

        setAnalysis(computed);
        setStatus("done");
        setProgress(1);
      } catch (err) {
        if (abortController.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        onDebugRef.current?.({ type: "state", message: `analysis failed: ${formatError(err, "unknown")}` });
        setStatus("error");
        setError(formatError(err, "Could not analyze the audio track."));
      }
    })();
  }, [sourceFile, readyToStart]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  return { analysis, status, progress, error };
}
