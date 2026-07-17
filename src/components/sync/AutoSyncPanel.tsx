import { AutoSyncResult } from "../../utils/autoSync";
import type { AnalysisStatus } from "../../hooks/useAudioAnalysis";

export type AutoSyncStatus = "idle" | "running" | "done" | "error";

const EXPLAINER =
  "Aligns subtitles to speech in the audio track — detects both the offset and a framerate mismatch.";

function formatOffsetSeconds(ms: number): string {
  const sign = ms >= 0 ? "+" : "−";
  return `${sign}${(Math.abs(ms) / 1000).toFixed(3)}s`;
}

function formatFps(fps: number): string {
  return Number.isInteger(fps) ? String(fps) : fps.toFixed(3);
}

function describeResult(result: AutoSyncResult): string {
  const offset = `offset ${formatOffsetSeconds(result.offsetMs)}`;
  if (Math.abs(result.scale - 1) < 0.0005) return offset;
  const fps = result.fpsPair
    ? ` (${formatFps(result.fpsPair.subtitleFps)} → ${formatFps(result.fpsPair.videoFps)} fps)`
    : "";
  return `${offset}, scale ×${result.scale.toFixed(4)}${fps}`;
}

interface AutoSyncPanelProps {
  analysisStatus: AnalysisStatus;
  analysisProgress: number;
  hasSubtitles: boolean;
  status: AutoSyncStatus;
  message: string;
  result: AutoSyncResult | null;
  error: string;
  onRun: () => void;
}

export function AutoSyncPanel({
  analysisStatus,
  analysisProgress,
  hasSubtitles,
  status,
  message,
  result,
  error,
  onRun,
}: AutoSyncPanelProps) {
  const canRun = analysisStatus === "done" && hasSubtitles && status !== "running";
  const hint = !hasSubtitles
    ? "Load a subtitle file to enable auto-sync."
    : analysisStatus === "running"
      ? `Analyzing audio… ${Math.round(analysisProgress * 100)}%`
      : analysisStatus === "waiting"
        ? "Waiting for audio analysis…"
        : analysisStatus === "error"
          ? "Audio analysis failed, so auto-sync is unavailable."
          : analysisStatus !== "done"
            ? "Load a video to enable auto-sync."
            : "";

  return (
    <div class="sync-panel sync-autosync">
      <div class="sync-autosync-row">
        <button
          class="btn-primary sync-autosync-run"
          type="button"
          disabled={!canRun}
          title={EXPLAINER}
          onClick={onRun}
        >
          {status === "running" ? "Syncing…" : "Auto-sync from audio"}
        </button>
        {status === "running" ? (
          <span class="sync-autosync-status">{message}</span>
        ) : status === "error" ? (
          <span class="sync-autosync-status sync-autosync-error">{error}</span>
        ) : hint ? (
          <span class="sync-autosync-status">{hint}</span>
        ) : status !== "done" ? (
          <span class="sync-autosync-status">Detects offset and framerate mismatch from speech.</span>
        ) : null}
      </div>
      {status === "done" && result && (
        <div class={`sync-autosync-result confidence-${result.confidence}`}>
          <p>
            <strong>Applied:</strong> {describeResult(result)} · confidence{" "}
            <strong>{result.confidence}</strong> (score {result.score.toFixed(2)})
          </p>
          {result.confidence === "low" && (
            <p class="sync-autosync-confidence">
              The match is weak — double-check against the video or use manual sync.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
