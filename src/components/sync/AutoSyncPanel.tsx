import { AutoSyncResult } from "../../utils/autoSync";
import type { AnalysisStatus } from "../../hooks/useAudioAnalysis";

export type AutoSyncStatus = "idle" | "running" | "done" | "error";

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
    ? ` (${formatFps(result.fpsPair.subtitleFps)} fps subs → ${formatFps(result.fpsPair.videoFps)} fps video)`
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
      ? `Waiting for audio analysis… ${Math.round(analysisProgress * 100)}%`
      : analysisStatus === "waiting"
        ? "Waiting for audio analysis…"
        : analysisStatus === "error"
          ? "Audio analysis failed, so auto-sync is unavailable."
          : analysisStatus !== "done"
            ? "Load a video to enable auto-sync."
            : "";

  return (
    <details class="sync-panel sync-autosync" open>
      <summary>Auto Sync</summary>
      <div class="sync-panel-body">
        <p class="sync-autosync-explain">
          Aligns subtitles to speech in the audio track — detects both the offset and a framerate mismatch.
        </p>
        <button
          class="btn-primary sync-autosync-run"
          type="button"
          disabled={!canRun}
          onClick={onRun}
        >
          {status === "running" ? "Syncing…" : "Auto-sync from audio"}
        </button>
        {status === "running" && <p class="sync-autosync-status">{message}</p>}
        {status === "error" && <p class="sync-autosync-status sync-autosync-error">{error}</p>}
        {status === "done" && result && (
          <div class={`sync-autosync-result confidence-${result.confidence}`}>
            <p>
              <strong>Applied:</strong> {describeResult(result)}
            </p>
            <p class="sync-autosync-confidence">
              Confidence: <strong>{result.confidence}</strong> (score {result.score.toFixed(2)})
              {result.confidence === "low" &&
                " — the match is weak; double-check against the video or use manual sync."}
            </p>
          </div>
        )}
        {hint && status !== "running" && <p class="sync-autosync-status">{hint}</p>}
      </div>
    </details>
  );
}
