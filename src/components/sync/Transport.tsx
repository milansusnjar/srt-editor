import { formatTimestamp } from "../../srt";

interface TransportProps {
  isPlaying: boolean;
  currentMs: number;
  mediaReady: boolean;
  onTogglePlayback: () => void;
  onSeekBy: (deltaMs: number) => void;
}

export function Transport({
  isPlaying,
  currentMs,
  mediaReady,
  onTogglePlayback,
  onSeekBy,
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
      <div class="sync-transport-adjusters">
        <button type="button" disabled={!mediaReady} title="Shift+←" onClick={() => onSeekBy(-100)}>-100ms</button>
        <button type="button" disabled={!mediaReady} title="Shift+→" onClick={() => onSeekBy(100)}>+100ms</button>
        <button type="button" disabled={!mediaReady} title="←" onClick={() => onSeekBy(-1000)}>-1s</button>
        <button type="button" disabled={!mediaReady} title="→" onClick={() => onSeekBy(1000)}>+1s</button>
      </div>
      <span class="sync-transport-hint">Click the waveform to seek — use the “All” zoom to jump anywhere.</span>
    </div>
  );
}
