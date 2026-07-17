import { useEffect, useRef, useState } from "preact/hooks";
import { Subtitle } from "../../types";
import { formatTimestamp, parseTimestamp } from "../../srt";
import { CPS_THRESHOLDS, SHORT_DURATION_THRESHOLDS, SubtitleInfo } from "../../utils/subInfo";
import { subtitleChars, subtitleCps } from "../../utils/subtitleEdit";
import { TimingTransform, transformTimestamp } from "../../utils/timing";

export const TIMESTAMP_STEP_MS = 100;

function parseEditableTimestamp(value: string): number | null {
  try {
    return parseTimestamp(value.trim().replace(/\./g, ","));
  } catch {
    return null;
  }
}

function parseDecimalInput(value: string): number | null {
  const parsed = Number(value.trim().replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

interface SubtitleGridProps {
  subtitles: Subtitle[];
  timingTransform: TimingTransform;
  activeSubtitleIndex: number;
  selectedSubtitleIndexes: Set<number>;
  selectedCount: number;
  subtitleInfo: SubtitleInfo;
  activeCpsThreshold: number | null;
  activeDurationThreshold: number | null;
  onFocusRow: (index: number) => void;
  onCycleCpsThreshold: (threshold: number) => void;
  onCycleDurationThreshold: (threshold: number) => void;
  shortcutLabels: { merge: string; split: string; balance: string };
  undoLabel: string;
  canUndo: boolean;
  selectedEditorIndex: number;
  selectedEditorSubtitle: Subtitle | null;
  onSelectRow: (index: number, event: MouseEvent) => void;
  onUndo: () => void;
  onUpdateStart: (index: number, startMs: number) => void;
  onUpdateEnd: (index: number, endMs: number) => void;
  onStepStart: (index: number, deltaMs: number) => void;
  onStepEnd: (index: number, deltaMs: number) => void;
  onUpdateDuration: (index: number, durationSeconds: number | null) => void;
  onUpdateCps: (index: number, cps: number | null) => void;
  onUpdateLines: (index: number, lines: string[]) => void;
}

export function SubtitleGrid({
  subtitles,
  timingTransform,
  activeSubtitleIndex,
  selectedSubtitleIndexes,
  selectedCount,
  subtitleInfo,
  activeCpsThreshold,
  activeDurationThreshold,
  onFocusRow,
  onCycleCpsThreshold,
  onCycleDurationThreshold,
  shortcutLabels,
  undoLabel,
  canUndo,
  selectedEditorIndex,
  selectedEditorSubtitle,
  onSelectRow,
  onUndo,
  onUpdateStart,
  onUpdateEnd,
  onStepStart,
  onStepEnd,
  onUpdateDuration,
  onUpdateCps,
  onUpdateLines,
}: SubtitleGridProps) {
  const hasSelectedSubtitle = Boolean(selectedEditorSubtitle);
  const selectedStartValue = selectedEditorSubtitle ? formatTimestamp(selectedEditorSubtitle.startMs) : formatTimestamp(0);
  const selectedEndValue = selectedEditorSubtitle ? formatTimestamp(selectedEditorSubtitle.endMs) : formatTimestamp(0);
  const selectedDurationValue = selectedEditorSubtitle
    ? ((selectedEditorSubtitle.endMs - selectedEditorSubtitle.startMs) / 1000).toFixed(2)
    : "0.00";
  const selectedCpsValue = selectedEditorSubtitle ? subtitleCps(selectedEditorSubtitle).toFixed(1) : "0.0";
  const selectedTextValue = selectedEditorSubtitle ? selectedEditorSubtitle.lines.join("\n") : "";
  const selectedCharacterCount = selectedEditorSubtitle ? subtitleChars(selectedEditorSubtitle) : 0;

  const [statsOpen, setStatsOpen] = useState(false);
  const statsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!statsOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!statsRef.current?.contains(event.target as Node)) {
        setStatsOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [statsOpen]);

  return (
    <section class="sync-subtitle-grid" aria-label="Subtitle lines">
      <div class="sync-grid-header">
        <div>
          <strong>Subtitle lines</strong>
          <span>
            {subtitles.length} lines
            {selectedCount > 0 ? ` / ${selectedCount} selected` : ""}
          </span>
        </div>
        <div class="sync-grid-shortcuts">
          <span>Merge <kbd>{shortcutLabels.merge}</kbd></span>
          <span>Split <kbd>{shortcutLabels.split}</kbd></span>
          <span>Balance <kbd>{shortcutLabels.balance}</kbd></span>
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
          >
            {undoLabel}
          </button>
        </div>
      </div>
      <div class="sync-grid-info-bar">
        <button
          type="button"
          class="sync-info-chip"
          disabled={subtitleInfo.maxCps.line <= 0}
          title={`Highest CPS is on line ${subtitleInfo.maxCps.line}`}
          onClick={() => onFocusRow(subtitleInfo.maxCps.line - 1)}
        >
          Max CPS <b>{Math.round(subtitleInfo.maxCps.value)}</b>
        </button>
        <button
          type="button"
          class="sync-info-chip"
          disabled={subtitleInfo.maxLineLength.line <= 0}
          title={`Longest line is line ${subtitleInfo.maxLineLength.line}`}
          onClick={() => onFocusRow(subtitleInfo.maxLineLength.line - 1)}
        >
          Max line <b>{subtitleInfo.maxLineLength.value}</b>
        </button>
        <button
          type="button"
          class="sync-info-chip"
          disabled={subtitleInfo.minDuration.line <= 0}
          title={`Shortest subtitle is line ${subtitleInfo.minDuration.line}`}
          onClick={() => onFocusRow(subtitleInfo.minDuration.line - 1)}
        >
          Min dur <b>{subtitleInfo.minDuration.value.toFixed(2)}s</b>
        </button>
        {subtitleInfo.moreThanTwoLines.value > 0 && (
          <button
            type="button"
            class="sync-info-chip"
            title={`First subtitle with more than 2 lines is line ${subtitleInfo.moreThanTwoLines.line}`}
            onClick={() => onFocusRow(subtitleInfo.moreThanTwoLines.line - 1)}
          >
            &gt;2 lines <b>{subtitleInfo.moreThanTwoLines.value}</b>
          </button>
        )}
        <span class="sync-info-chip-divider" />
        {CPS_THRESHOLDS.map((threshold) => {
          const count = subtitleInfo.cpsDistribution[threshold];
          if (count <= 0) return null;
          return (
            <button
              key={`chip-cps-${threshold}`}
              type="button"
              class={`sync-info-chip sync-info-chip-cycle${activeCpsThreshold === threshold ? " active" : ""}`}
              title="Click repeatedly to cycle through matching lines"
              onClick={() => onCycleCpsThreshold(threshold)}
            >
              &gt;{threshold} CPS <b>{count}</b>
            </button>
          );
        })}
        {SHORT_DURATION_THRESHOLDS.map((threshold) => {
          const count = subtitleInfo.shortDuration[threshold];
          if (count <= 0) return null;
          return (
            <button
              key={`chip-dur-${threshold}`}
              type="button"
              class={`sync-info-chip sync-info-chip-cycle${activeDurationThreshold === threshold ? " active" : ""}`}
              title="Click repeatedly to cycle through matching lines"
              onClick={() => onCycleDurationThreshold(threshold)}
            >
              &lt;{threshold}ms <b>{count}</b>
            </button>
          );
        })}
        <div class="sync-stats-anchor" ref={statsRef}>
          <button
            type="button"
            class="sync-info-chip sync-stats-chip"
            onClick={() => setStatsOpen((prev) => !prev)}
          >
            📊 Stats
          </button>
          {statsOpen && (
            <div class="sync-stats-popover">
              <div class="sync-stats-row">
                <span>Max CPS</span>
                <button type="button" onClick={() => onFocusRow(subtitleInfo.maxCps.line - 1)}>
                  <b>{Math.round(subtitleInfo.maxCps.value)}</b> · line {subtitleInfo.maxCps.line}
                </button>
              </div>
              <div class="sync-stats-row">
                <span>Min CPS</span>
                <button type="button" onClick={() => onFocusRow(subtitleInfo.minCps.line - 1)}>
                  <b>{Math.round(subtitleInfo.minCps.value)}</b> · line {subtitleInfo.minCps.line}
                </button>
              </div>
              <div class="sync-stats-row">
                <span>Avg CPS</span>
                <b>{subtitleInfo.avgCps.toFixed(1)}</b>
              </div>
              <div class="sync-stats-row">
                <span>Max line length</span>
                <button type="button" onClick={() => onFocusRow(subtitleInfo.maxLineLength.line - 1)}>
                  <b>{subtitleInfo.maxLineLength.value}</b> · line {subtitleInfo.maxLineLength.line}
                </button>
              </div>
              <div class="sync-stats-row">
                <span>Min duration</span>
                <button type="button" onClick={() => onFocusRow(subtitleInfo.minDuration.line - 1)}>
                  <b>{subtitleInfo.minDuration.value.toFixed(2)}s</b> · line {subtitleInfo.minDuration.line}
                </button>
              </div>
              <div class="sync-stats-row">
                <span>Total duration</span>
                <b>{formatTimestamp(subtitleInfo.totalDurationMs)}</b>
              </div>
            </div>
          )}
        </div>
      </div>
      <div class="sync-grid-table-wrap">
        <table class="sync-grid-table">
          <colgroup>
            <col class="sync-col-num" />
            <col class="sync-col-time" />
            <col class="sync-col-time" />
            <col class="sync-col-duration" />
            <col class="sync-col-cps" />
            <col class="sync-col-text" />
          </colgroup>
          <thead>
            <tr>
              <th>#</th>
              <th>Start</th>
              <th>End</th>
              <th>Dur</th>
              <th>CPS</th>
              <th>Text</th>
            </tr>
          </thead>
          <tbody>
            {subtitles.map((subtitle, index) => {
              const transformedStart = transformTimestamp(subtitle.startMs, timingTransform);
              const transformedEnd = transformTimestamp(subtitle.endMs, timingTransform);
              const durationMs = Math.max(0, subtitle.endMs - subtitle.startMs);
              const cps = subtitleCps(subtitle);
              const active = index === activeSubtitleIndex;
              const selected = selectedSubtitleIndexes.has(index);
              const textPreview = subtitle.lines.join(" / ").replace(/\s+/g, " ").trim();
              return (
                <tr
                  key={`${index}-${subtitle.startMs}-${subtitle.endMs}`}
                  data-subtitle-row={index}
                  class={`${active ? "is-active" : ""} ${selected ? "is-selected" : ""} ${activeCpsThreshold !== null && cps > activeCpsThreshold ? "is-cps-marked" : ""} ${activeDurationThreshold !== null && durationMs < activeDurationThreshold ? "is-duration-marked" : ""} ${cps > 30 ? "is-hot" : cps > 24 ? "is-warn" : ""}`}
                  onClick={(e) => onSelectRow(index, e)}
                >
                  <td class="sync-grid-index">
                    {activeCpsThreshold !== null && cps > activeCpsThreshold && (
                      <span class="sync-cps-marker" title={`Above ${activeCpsThreshold} CPS`}>!</span>
                    )}
                    {subtitle.index}
                  </td>
                  <td title={`Preview: ${formatTimestamp(Math.max(0, transformedStart))}`}>{formatTimestamp(subtitle.startMs)}</td>
                  <td title={`Preview: ${formatTimestamp(Math.max(0, transformedEnd))}`}>{formatTimestamp(subtitle.endMs)}</td>
                  <td>{(durationMs / 1000).toFixed(2)}s</td>
                  <td><span class="sync-grid-cps">{cps.toFixed(1)}</span></td>
                  <td class="sync-grid-text-preview" title={textPreview}>{textPreview}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div class="sync-selected-editor">
        <div class="sync-selected-main">
          <div class="sync-selected-timing">
            <label class="sync-selected-field sync-selected-field-time">
              <span>Show</span>
              <div class="sync-time-stepper">
                <input
                  key={`selected-start-${selectedEditorSubtitle?.index ?? "none"}-${selectedEditorSubtitle?.startMs ?? 0}`}
                  class="sync-grid-time"
                  defaultValue={selectedStartValue}
                  disabled={!hasSelectedSubtitle}
                  onBlur={(e) => {
                    if (!hasSelectedSubtitle) return;
                    const startMs = parseEditableTimestamp((e.currentTarget as HTMLInputElement).value);
                    if (startMs !== null) onUpdateStart(selectedEditorIndex, startMs);
                  }}
                />
                <span class="sync-time-stepper-buttons" aria-hidden={!hasSelectedSubtitle}>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!hasSelectedSubtitle}
                    aria-label="Increase Show by 100 milliseconds"
                    onClick={() => onStepStart(selectedEditorIndex, TIMESTAMP_STEP_MS)}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!hasSelectedSubtitle}
                    aria-label="Decrease Show by 100 milliseconds"
                    onClick={() => onStepStart(selectedEditorIndex, -TIMESTAMP_STEP_MS)}
                  >
                    ▼
                  </button>
                </span>
              </div>
            </label>
            <label class="sync-selected-field sync-selected-field-number">
              <span>Dur.</span>
              <input
                key={`selected-duration-${selectedEditorSubtitle?.index ?? "none"}-${selectedEditorSubtitle?.startMs ?? 0}-${selectedEditorSubtitle?.endMs ?? 0}`}
                type="number"
                min="0"
                step="0.1"
                defaultValue={selectedDurationValue}
                disabled={!hasSelectedSubtitle}
                onBlur={(e) => {
                  if (!hasSelectedSubtitle) return;
                  onUpdateDuration(selectedEditorIndex, parseDecimalInput((e.currentTarget as HTMLInputElement).value));
                }}
              />
            </label>
            <label class="sync-selected-field sync-selected-field-time">
              <span>Hide</span>
              <div class="sync-time-stepper">
                <input
                  key={`selected-end-${selectedEditorSubtitle?.index ?? "none"}-${selectedEditorSubtitle?.endMs ?? 0}`}
                  class="sync-grid-time"
                  defaultValue={selectedEndValue}
                  disabled={!hasSelectedSubtitle}
                  onBlur={(e) => {
                    if (!hasSelectedSubtitle) return;
                    const endMs = parseEditableTimestamp((e.currentTarget as HTMLInputElement).value);
                    if (endMs !== null) onUpdateEnd(selectedEditorIndex, endMs);
                  }}
                />
                <span class="sync-time-stepper-buttons" aria-hidden={!hasSelectedSubtitle}>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!hasSelectedSubtitle}
                    aria-label="Increase Hide by 100 milliseconds"
                    onClick={() => onStepEnd(selectedEditorIndex, TIMESTAMP_STEP_MS)}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!hasSelectedSubtitle}
                    aria-label="Decrease Hide by 100 milliseconds"
                    onClick={() => onStepEnd(selectedEditorIndex, -TIMESTAMP_STEP_MS)}
                  >
                    ▼
                  </button>
                </span>
              </div>
            </label>
            <label class="sync-selected-field sync-selected-field-number">
              <span>CPS</span>
              <input
                key={`selected-cps-${selectedEditorSubtitle?.index ?? "none"}-${selectedCpsValue}`}
                type="number"
                min="0"
                step="0.1"
                defaultValue={selectedCpsValue}
                disabled={!hasSelectedSubtitle}
                onBlur={(e) => {
                  if (!hasSelectedSubtitle) return;
                  onUpdateCps(selectedEditorIndex, parseDecimalInput((e.currentTarget as HTMLInputElement).value));
                }}
              />
            </label>
          </div>
          <label class="sync-selected-text-box">
            <span>Text: {selectedCharacterCount} characters</span>
            <textarea
              class="sync-selected-text"
              value={selectedTextValue}
              disabled={!hasSelectedSubtitle}
              onInput={(e) => {
                if (!hasSelectedSubtitle) return;
                const lines = (e.currentTarget as HTMLTextAreaElement).value
                  .replace(/\r\n/g, "\n")
                  .replace(/\r/g, "\n")
                  .split("\n");
                onUpdateLines(selectedEditorIndex, lines);
              }}
            />
          </label>
        </div>
      </div>
    </section>
  );
}

export function SubtitleGridEmpty() {
  return (
    <section class="sync-subtitle-grid sync-subtitle-grid-empty" aria-label="Subtitle lines">
      <strong>Subtitle lines</strong>
      <span>Load an .srt file to show the editable subtitle grid here.</span>
    </section>
  );
}
