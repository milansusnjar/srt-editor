export const FPS_23976 = 24000 / 1001;

export const FPS_OPTIONS = [
  { value: FPS_23976, label: "23.976 Film / BluRay" },
  { value: 24, label: "24 Cinema" },
  { value: 25, label: "25 PAL DVD" },
  { value: 30000 / 1001, label: "29.97 NTSC" },
  { value: 30, label: "30" },
];

interface FpsPanelProps {
  subtitleFps: number;
  videoFps: number;
  customScale: number | null;
  onSubtitleFps: (fps: number) => void;
  onVideoFps: (fps: number) => void;
  onResetScale: () => void;
}

export function FpsPanel({
  subtitleFps,
  videoFps,
  customScale,
  onSubtitleFps,
  onVideoFps,
  onResetScale,
}: FpsPanelProps) {
  return (
    <details class="sync-panel sync-controls" open>
      <summary>FPS</summary>
      <div class="sync-panel-body sync-fps-box">
        <label class="sync-fps-input">
          <em>Subtitle was made for</em>
          <select
            value={subtitleFps}
            onChange={(e) => onSubtitleFps(parseFloat((e.target as HTMLSelectElement).value))}
          >
            {FPS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label class="sync-fps-input">
          <em>Current video FPS</em>
          <select
            value={videoFps}
            onChange={(e) => onVideoFps(parseFloat((e.target as HTMLSelectElement).value))}
          >
            {FPS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button
          class="btn-secondary sync-fps-reset"
          type="button"
          disabled={customScale === null}
          onClick={onResetScale}
        >
          Use these FPS values
        </button>
      </div>
    </details>
  );
}
