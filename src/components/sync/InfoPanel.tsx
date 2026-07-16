import { CPS_THRESHOLDS, SHORT_DURATION_THRESHOLDS, SubtitleInfo } from "../../utils/subInfo";

interface InfoPanelProps {
  subtitleInfo: SubtitleInfo;
  activeCpsThreshold: number | null;
  activeDurationThreshold: number | null;
  onFocusRow: (index: number) => void;
  onCycleCpsThreshold: (threshold: number) => void;
  onCycleDurationThreshold: (threshold: number) => void;
}

function formatInfoCps(value: number): string {
  return Math.round(value).toString();
}

function formatInfoDuration(value: number): string {
  return `${value.toFixed(2)}s`;
}

export function InfoPanel({
  subtitleInfo,
  activeCpsThreshold,
  activeDurationThreshold,
  onFocusRow,
  onCycleCpsThreshold,
  onCycleDurationThreshold,
}: InfoPanelProps) {
  return (
    <details class="sync-panel sync-info-panel" open>
      <summary>Info</summary>
      <div class="sync-panel-body">
        <div class="sync-info-list">
          <div class="sync-info-row">
            <span>Max CPS</span>
            <button
              type="button"
              disabled={subtitleInfo.maxCps.line <= 0}
              onClick={() => onFocusRow(subtitleInfo.maxCps.line - 1)}
            >
              {formatInfoCps(subtitleInfo.maxCps.value)} <em>line {subtitleInfo.maxCps.line}</em>
            </button>
          </div>
          <div class="sync-info-row">
            <span>Max line length</span>
            <button
              type="button"
              disabled={subtitleInfo.maxLineLength.line <= 0}
              onClick={() => onFocusRow(subtitleInfo.maxLineLength.line - 1)}
            >
              {subtitleInfo.maxLineLength.value} <em>line {subtitleInfo.maxLineLength.line}</em>
            </button>
          </div>
          <div class="sync-info-row">
            <span>Max duration</span>
            <button
              type="button"
              disabled={subtitleInfo.maxDuration.line <= 0}
              onClick={() => onFocusRow(subtitleInfo.maxDuration.line - 1)}
            >
              {formatInfoDuration(subtitleInfo.maxDuration.value)} <em>line {subtitleInfo.maxDuration.line}</em>
            </button>
          </div>
          <div class="sync-info-row">
            <span>Min duration</span>
            <button
              type="button"
              disabled={subtitleInfo.minDuration.line <= 0}
              onClick={() => onFocusRow(subtitleInfo.minDuration.line - 1)}
            >
              {formatInfoDuration(subtitleInfo.minDuration.value)} <em>line {subtitleInfo.minDuration.line}</em>
            </button>
          </div>
          <div class="sync-info-row">
            <span>&gt; 2 lines</span>
            {subtitleInfo.moreThanTwoLines.value > 0 ? (
              <button
                type="button"
                onClick={() => onFocusRow(subtitleInfo.moreThanTwoLines.line - 1)}
              >
                {subtitleInfo.moreThanTwoLines.value} <em>first {subtitleInfo.moreThanTwoLines.line}</em>
              </button>
            ) : (
              <strong>None</strong>
            )}
          </div>
        </div>

        <div class="sync-info-nav-group">
          {CPS_THRESHOLDS.map((threshold) => {
            const count = subtitleInfo.cpsDistribution[threshold];
            if (count <= 0) return null;
            return (
              <button
                key={`info-cps-${threshold}`}
                type="button"
                class={activeCpsThreshold === threshold ? "active" : ""}
                onClick={() => onCycleCpsThreshold(threshold)}
              >
                &gt;{threshold} CPS <b>{count}</b>
              </button>
            );
          })}
        </div>

        <div class="sync-info-nav-group">
          {SHORT_DURATION_THRESHOLDS.map((threshold) => {
            const count = subtitleInfo.shortDuration[threshold];
            if (count <= 0) return null;
            return (
              <button
                key={`info-duration-${threshold}`}
                type="button"
                class={activeDurationThreshold === threshold ? "active" : ""}
                onClick={() => onCycleDurationThreshold(threshold)}
              >
                &lt; {threshold} ms <b>{count}</b>
              </button>
            );
          })}
        </div>
      </div>
    </details>
  );
}
