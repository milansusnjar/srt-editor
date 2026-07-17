import { useEffect, useRef, useState } from "preact/hooks";
import { Subtitle } from "../../types";
import { AudioAnalysis } from "../../utils/audioAnalysis";
import { getTransformScale, TimingTransform, transformTimestamp } from "../../utils/timing";
import type { AnalysisStatus } from "../../hooks/useAudioAnalysis";

const WAVEFORM_HEIGHT = 96;

const ZOOM_OPTIONS = [
  { label: "10s", spanMs: 10_000 },
  { label: "30s", spanMs: 30_000 },
  { label: "2m", spanMs: 120_000 },
  { label: "All", spanMs: 0 },
];

const COLORS = {
  background: "#f8fafc",
  wave: "#8fa8c8",
  waveCenter: "#64748b",
  cue: "rgba(100, 116, 139, 0.22)",
  cueActive: "rgba(37, 99, 235, 0.30)",
  cueSelected: "rgba(37, 99, 235, 0.45)",
  playhead: "#dc2626",
  grid: "rgba(100, 116, 139, 0.15)",
};

interface WaveformProps {
  analysis: AudioAnalysis | null;
  status: AnalysisStatus;
  progress: number;
  error: string;
  currentMs: number;
  durationMs: number;
  subtitles: Subtitle[];
  timingTransform: TimingTransform;
  activeSubtitleIndex: number;
  selectedSubtitleIndexes: Set<number>;
  onSeekToMs: (ms: number) => void;
  onSelectSubtitle: (index: number) => void;
}

export function Waveform({
  analysis,
  status,
  progress,
  error,
  currentMs,
  durationMs,
  subtitles,
  timingTransform,
  activeSubtitleIndex,
  selectedSubtitleIndexes,
  onSeekToMs,
  onSelectSubtitle,
}: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    rect: DOMRect;
    windowStartMs: number;
    spanMs: number;
    startX: number;
    moved: boolean;
  } | null>(null);
  const [spanMsSetting, setSpanMsSetting] = useState(30_000);
  const [width, setWidth] = useState(0);

  const totalMs = analysis?.durationMs || durationMs;
  const scale = getTransformScale(timingTransform);
  const offsetMs = timingTransform.offsetMs;

  // container only exists while status !== "idle", so re-attach on status change
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver((entries) => {
      setWidth(Math.round(entries[0]?.contentRect.width ?? 0));
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [status]);

  const spanMs = spanMsSetting === 0 ? Math.max(totalMs, 1) : spanMsSetting;
  const windowStartMs = Math.max(0, Math.min(currentMs - spanMs / 2, totalMs - spanMs));

  const msToX = (ms: number) => ((ms - windowStartMs) / spanMs) * width;
  const xToMs = (x: number) => windowStartMs + (x / Math.max(1, width)) * spanMs;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis || width <= 0) return;

    const height = WAVEFORM_HEIGHT;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = COLORS.background;
    ctx.fillRect(0, 0, width, height);

    // light vertical gridlines
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    const gridStepMs = spanMs / 6;
    for (let i = 1; i < 6; i++) {
      const x = Math.round(msToX(windowStartMs + i * gridStepMs)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // waveform peaks: one column per pixel, max over the frame range
    const { peaks, frameMs } = analysis;
    const mid = height / 2;
    ctx.fillStyle = COLORS.wave;
    for (let x = 0; x < width; x++) {
      const startFrame = Math.floor((windowStartMs + (x / width) * spanMs) / frameMs);
      const endFrame = Math.max(startFrame + 1, Math.floor((windowStartMs + ((x + 1) / width) * spanMs) / frameMs));
      let peak = 0;
      for (let f = startFrame; f < endFrame && f < peaks.length; f++) {
        if (peaks[f] > peak) peak = peaks[f];
      }
      const barHeight = Math.max(1, peak * (height - 8));
      ctx.fillRect(x, mid - barHeight / 2, 1, barHeight);
    }

    // subtitle cues (transformed to video time)
    for (let i = 0; i < subtitles.length; i++) {
      const sub = subtitles[i];
      const startMs = transformTimestamp(sub.startMs, timingTransform);
      const endMs = transformTimestamp(sub.endMs, timingTransform);
      if (endMs < windowStartMs || startMs > windowStartMs + spanMs) continue;
      const x0 = Math.max(0, msToX(startMs));
      const x1 = Math.min(width, msToX(endMs));
      ctx.fillStyle = selectedSubtitleIndexes.has(i)
        ? COLORS.cueSelected
        : i === activeSubtitleIndex
          ? COLORS.cueActive
          : COLORS.cue;
      ctx.fillRect(x0, 2, Math.max(1, x1 - x0), height - 4);
    }

    // playhead
    const playheadX = Math.round(msToX(currentMs)) + 0.5;
    if (playheadX >= 0 && playheadX <= width) {
      ctx.strokeStyle = COLORS.playhead;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(playheadX, 0);
      ctx.lineTo(playheadX, height);
      ctx.stroke();
    }
    // scale/offset participate via transformTimestamp; keep deps in sync
  }, [analysis, width, currentMs, spanMs, windowStartMs, subtitles, scale, offsetMs, activeSubtitleIndex, selectedSubtitleIndexes]);

  // Drag scrubs with the window frozen at mousedown, so the waveform does not
  // slide under the cursor while the playhead-following window re-centers.
  const dragMs = (drag: NonNullable<typeof dragRef.current>, clientX: number): number => {
    const x = clientX - drag.rect.left;
    return Math.max(0, Math.round(drag.windowStartMs + (x / Math.max(1, drag.rect.width)) * drag.spanMs));
  };

  const handleDragMove = (event: MouseEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (Math.abs(event.clientX - drag.startX) > 3) drag.moved = true;
    if (drag.moved) onSeekToMs(dragMs(drag, event.clientX));
  };

  const handleDragEnd = (event: MouseEvent) => {
    const drag = dragRef.current;
    dragRef.current = null;
    document.removeEventListener("mousemove", handleDragMove);
    document.removeEventListener("mouseup", handleDragEnd);
    if (!drag) return;

    const ms = dragMs(drag, event.clientX);
    if (!drag.moved) {
      const hitIndex = subtitles.findIndex((sub) => {
        const startMs = transformTimestamp(sub.startMs, timingTransform);
        const endMs = transformTimestamp(sub.endMs, timingTransform);
        return ms >= startMs && ms <= endMs;
      });
      if (hitIndex >= 0) onSelectSubtitle(hitIndex);
    }
    onSeekToMs(ms);
  };

  const handleCanvasMouseDown = (event: MouseEvent) => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis || event.button !== 0) return;
    event.preventDefault();
    dragRef.current = {
      rect: canvas.getBoundingClientRect(),
      windowStartMs,
      spanMs,
      startX: event.clientX,
      moved: false,
    };
    document.addEventListener("mousemove", handleDragMove);
    document.addEventListener("mouseup", handleDragEnd);
  };

  useEffect(() => {
    return () => {
      document.removeEventListener("mousemove", handleDragMove);
      document.removeEventListener("mouseup", handleDragEnd);
    };
  }, []);

  if (status === "idle") return null;

  return (
    <div class="sync-waveform" ref={containerRef}>
      {status === "done" && analysis ? (
        <>
          <canvas
            ref={canvasRef}
            class="sync-waveform-canvas"
            style={{ width: "100%", height: `${WAVEFORM_HEIGHT}px` }}
            onMouseDown={handleCanvasMouseDown}
          />
          <div class="sync-waveform-zoom">
            {ZOOM_OPTIONS.map((option) => (
              <button
                key={option.label}
                type="button"
                class={spanMsSetting === option.spanMs ? "active" : ""}
                onClick={() => setSpanMsSetting(option.spanMs)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </>
      ) : status === "error" ? (
        <p class="sync-waveform-status sync-waveform-error">Waveform unavailable: {error}</p>
      ) : (
        <p class="sync-waveform-status">
          {status === "waiting"
            ? "Waveform will be built after playback is ready…"
            : `Analyzing audio for waveform… ${Math.round(progress * 100)}%`}
        </p>
      )}
    </div>
  );
}
