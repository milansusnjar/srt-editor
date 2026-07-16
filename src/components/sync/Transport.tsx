import { formatTimestamp } from "../../srt";

interface TransportProps {
  isPlaying: boolean;
  currentMs: number;
  durationMs: number;
  mediaReady: boolean;
  onTogglePlayback: () => void;
  onSeekBy: (deltaMs: number) => void;
  onSeekToMs: (ms: number) => void;
}

export function Transport({
  isPlaying,
  currentMs,
  durationMs,
  mediaReady,
  onTogglePlayback,
  onSeekBy,
  onSeekToMs,
}: TransportProps) {
  return (
    <div class="sync-transport">
      <button
        class="btn-primary"
        type="button"
        disabled={!mediaReady}
        title="Space"
        onClick={onTogglePlayback}
      >
        {isPlaying ? "Pause" : "Play"}
      </button>
      <div class="sync-transport-time">
        <strong>{formatTimestamp(currentMs)}</strong>
      </div>
      <label class="sync-transport-scrub">
        <input
          type="range"
          aria-label={durationMs > 0 ? `Seek through ${formatTimestamp(durationMs)}` : "Seek"}
          min={0}
          max={Math.max(durationMs, 1)}
          step={100}
          value={Math.min(currentMs, Math.max(durationMs, 1))}
          disabled={!mediaReady || durationMs <= 0}
          onInput={(e) => onSeekToMs(parseInt((e.target as HTMLInputElement).value || "0"))}
        />
      </label>
      <div class="sync-transport-adjusters">
        <button type="button" disabled={!mediaReady} title="Shift+←" onClick={() => onSeekBy(-100)}>-100ms</button>
        <button type="button" disabled={!mediaReady} title="Shift+→" onClick={() => onSeekBy(100)}>+100ms</button>
        <button type="button" disabled={!mediaReady} title="←" onClick={() => onSeekBy(-1000)}>-1s</button>
        <button type="button" disabled={!mediaReady} title="→" onClick={() => onSeekBy(1000)}>+1s</button>
      </div>
    </div>
  );
}
