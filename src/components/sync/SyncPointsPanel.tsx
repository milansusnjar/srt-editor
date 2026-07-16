import { Subtitle } from "../../types";
import { formatTimestamp } from "../../srt";

export type SyncMode = "offset" | "two-point";

export interface SyncPoint {
  line: number;
  videoMs: number | null;
}

function subtitleOptionLabel(subtitle: Subtitle, line: number): string {
  const text = subtitle.lines.join(" / ").replace(/\s+/g, " ").trim() || "(empty subtitle)";
  return `${text.slice(0, 90)}${text.length > 90 ? "..." : ""} - #${line}`;
}

interface SyncPointRowProps {
  label: string;
  point: SyncPoint;
  pointSubtitle: Subtitle | null;
  subtitles: Subtitle[];
  mediaReady: boolean;
  captureKey: string;
  onLineChange: (line: number) => void;
  onSeek: () => void;
  onCapture: () => void;
}

function SyncPointRow({
  label,
  point,
  pointSubtitle,
  subtitles,
  mediaReady,
  captureKey,
  onLineChange,
  onSeek,
  onCapture,
}: SyncPointRowProps) {
  return (
    <div class="sync-point-row">
      <label class="sync-stat sync-line-input">
        <span>{label}</span>
        <select
          value={point.line}
          onChange={(e) => onLineChange(parseInt((e.target as HTMLSelectElement).value || "1"))}
        >
          {subtitles.map((subtitle, index) => (
            <option key={index + 1} value={index + 1}>
              {subtitleOptionLabel(subtitle, index + 1)}
            </option>
          ))}
        </select>
      </label>
      <div class="sync-stat">
        <span>Subtitle Time</span>
        <strong>{pointSubtitle ? formatTimestamp(pointSubtitle.startMs) : "--:--:--,---"}</strong>
      </div>
      <div class="sync-stat">
        <span>Video Time</span>
        <strong>{point.videoMs !== null ? formatTimestamp(point.videoMs) : "--:--:--,---"}</strong>
      </div>
      <div class="sync-point-buttons">
        <button
          class="btn-secondary"
          type="button"
          disabled={!mediaReady || !pointSubtitle}
          onClick={onSeek}
        >
          Seek
        </button>
        <button
          class="btn-secondary"
          type="button"
          disabled={!mediaReady || !pointSubtitle}
          title={`Capture current video time (${captureKey})`}
          onClick={onCapture}
        >
          Use <kbd>{captureKey}</kbd>
        </button>
      </div>
    </div>
  );
}

interface SyncPointsPanelProps {
  syncMode: SyncMode;
  syncPointA: SyncPoint;
  syncPointB: SyncPoint;
  pointASubtitle: Subtitle | null;
  pointBSubtitle: Subtitle | null;
  subtitles: Subtitle[];
  mediaReady: boolean;
  onSyncMode: (mode: SyncMode) => void;
  onLineChange: (point: "a" | "b", line: number) => void;
  onSeekToLine: (subtitle: Subtitle | null) => void;
  onCapture: (point: "a" | "b") => void;
  onApply: () => void;
}

export function SyncPointsPanel({
  syncMode,
  syncPointA,
  syncPointB,
  pointASubtitle,
  pointBSubtitle,
  subtitles,
  mediaReady,
  onSyncMode,
  onLineChange,
  onSeekToLine,
  onCapture,
  onApply,
}: SyncPointsPanelProps) {
  return (
    <details class="sync-panel sync-two-point" open>
      <summary class="sync-panel-tab-summary">
        <span>Offset / Two point sync</span>
        <div class="sync-mode-switch" role="tablist" aria-label="Sync mode">
          <button
            type="button"
            role="tab"
            aria-selected={syncMode === "offset"}
            class={syncMode === "offset" ? "active" : ""}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSyncMode("offset");
            }}
          >
            Offset
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={syncMode === "two-point"}
            class={syncMode === "two-point" ? "active" : ""}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSyncMode("two-point");
            }}
          >
            Two point
          </button>
        </div>
      </summary>
      <div class="sync-panel-body">
        <SyncPointRow
          label="Point A subtitle"
          captureKey="A"
          point={syncPointA}
          pointSubtitle={pointASubtitle}
          subtitles={subtitles}
          mediaReady={mediaReady}
          onLineChange={(line) => onLineChange("a", line)}
          onSeek={() => onSeekToLine(pointASubtitle)}
          onCapture={() => onCapture("a")}
        />

        {syncMode === "two-point" && (
          <SyncPointRow
            label="Point B subtitle"
            captureKey="B"
            point={syncPointB}
            pointSubtitle={pointBSubtitle}
            subtitles={subtitles}
            mediaReady={mediaReady}
            onLineChange={(line) => onLineChange("b", line)}
            onSeek={() => onSeekToLine(pointBSubtitle)}
            onCapture={() => onCapture("b")}
          />
        )}

        <div class="sync-two-point-actions">
          <button
            class="btn-secondary"
            type="button"
            disabled={
              !pointASubtitle ||
              syncPointA.videoMs === null ||
              (syncMode === "two-point" && (!pointBSubtitle || syncPointB.videoMs === null))
            }
            onClick={onApply}
          >
            {syncMode === "two-point" ? "Apply Two Point" : "Apply Offset"}
          </button>
        </div>
      </div>
    </details>
  );
}
