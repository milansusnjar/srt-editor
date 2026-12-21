import { useEffect, useState } from "preact/hooks";
import { AudioSampleSink } from "mediabunny";
import { AudioAnalysis, AudioAnalyzer } from "../utils/audioAnalysis";
import { getCachedAnalysis, putCachedAnalysis } from "../utils/audioAnalysisCache";
import { formatError } from "../utils/formatError";
import type { MediaAudio } from "../utils/mediaAudio";

export type AnalysisStatus = "idle" | "running" | "done" | "error";

const PUBLISH_INTERVAL_MS = 1000;

/**
 * Decodes the audio track once, in the background, into frame-level peaks and
 * energy. Partial results are published while it runs, so the waveform fills in.
 */
export function useAudioAnalysis(file: File | null, audio: MediaAudio | null) {
  const [analysis, setAnalysis] = useState<AudioAnalysis | null>(null);
  const [status, setStatus] = useState<AnalysisStatus>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    setAnalysis(null);
    setProgress(0);
    setError("");
    if (!file || !audio) {
      setStatus("idle");
      return;
    }
    if (!audio.track) {
      setStatus("error");
      setError(`no audio track this browser can decode (${audio.description})`);
      return;
    }

    const track = audio.track;
    let stale = false;
    setStatus("running");

    void (async () => {
      const cached = await getCachedAnalysis(file).catch(() => null);
      if (stale) return;
      if (cached) {
        setAnalysis(cached);
        setProgress(1);
        setStatus("done");
        return;
      }

      const seconds = (await track.getDurationFromMetadata()) ?? (await track.computeDuration());
      const analyzer = new AudioAnalyzer(seconds);
      let publishedAt = performance.now();
      let planes: Float32Array<ArrayBuffer>[] = [];

      for await (const sample of new AudioSampleSink(track).samples()) {
        if (stale) {
          sample.close();
          return;
        }
        const { numberOfFrames, numberOfChannels, sampleRate, timestamp } = sample;
        if (planes.length !== numberOfChannels || planes[0].length !== numberOfFrames) {
          planes = Array.from({ length: numberOfChannels }, () => new Float32Array(numberOfFrames));
        }
        planes.forEach((plane, planeIndex) => sample.copyTo(plane, { planeIndex, format: "f32-planar" }));
        sample.close();
        analyzer.add(planes, sampleRate, timestamp);

        if (performance.now() - publishedAt > PUBLISH_INTERVAL_MS) {
          setAnalysis(analyzer.snapshot());
          setProgress(Math.min(1, timestamp / seconds));
          // let input and rendering run between chunks
          await new Promise((resolve) => setTimeout(resolve));
          publishedAt = performance.now();
        }
      }
      if (stale) return;

      const result = analyzer.snapshot();
      setAnalysis(result);
      setProgress(1);
      setStatus("done");
      await putCachedAnalysis(file, result).catch(() => undefined);
    })().catch((err) => {
      if (stale) return;
      setStatus("error");
      setError(formatError(err, "Could not analyze the audio track."));
    });

    return () => {
      stale = true;
    };
  }, [file, audio]);

  return { analysis, status, progress, error };
}
