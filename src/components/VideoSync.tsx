import { useEffect, useRef, useState } from "preact/hooks";
import { SrtFile, Subtitle } from "../types";
import { detectEncoding, decode, encode } from "../encoding";
import { formatTimestamp, parseSrt, serializeSrt } from "../srt";
import { encodingClass, encodingLabel } from "../utils/files";
import { CloseIcon } from "../utils/icons";
import {
  calculateOffsetFromPoint,
  calculateTwoPointTransform,
  getTransformScale,
  transformSubtitles,
  transformTimestamp,
} from "../utils/timing";

function formatOffset(ms: number): string {
  const sign = ms >= 0 ? "+" : "-";
  const abs = Math.abs(ms);
  const seconds = Math.floor(abs / 1000);
  const remainder = abs % 1000;
  return `${sign}${seconds}.${String(remainder).padStart(3, "0")}s`;
}

function syncedDownloadName(name: string): string {
  return name.replace(/\.srt$/i, ".synced.srt");
}

function cloneSubtitles(subtitles: Subtitle[]): Subtitle[] {
  return subtitles.map((sub) => ({ ...sub, lines: [...sub.lines] }));
}

function subtitleOptionLabel(subtitle: Subtitle, line: number): string {
  const text = subtitle.lines.join(" / ").replace(/\s+/g, " ").trim() || "(empty subtitle)";
  return `${text.slice(0, 90)}${text.length > 90 ? "..." : ""} - #${line}`;
}

const FPS_23976 = 24000 / 1001;

const FPS_OPTIONS = [
  { value: FPS_23976, label: "23.976 Film / BluRay" },
  { value: 24, label: "24 Cinema" },
  { value: 25, label: "25 PAL DVD" },
  { value: 30000 / 1001, label: "29.97 NTSC" },
  { value: 30, label: "30" },
];

interface SyncPoint {
  line: number;
  videoMs: number | null;
}

type SyncMode = "offset" | "two-point";

export function VideoSync() {
  const videoInputRef = useRef<HTMLInputElement>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoName, setVideoName] = useState("");
  const [subtitleFile, setSubtitleFile] = useState<SrtFile | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [offsetMs, setOffsetMs] = useState(0);
  const [subtitleFps, setSubtitleFps] = useState(FPS_23976);
  const [videoFps, setVideoFps] = useState(FPS_23976);
  const [customScale, setCustomScale] = useState<number | null>(null);
  const [syncMode, setSyncMode] = useState<SyncMode>("offset");
  const [syncPointA, setSyncPointA] = useState<SyncPoint>({ line: 1, videoMs: null });
  const [syncPointB, setSyncPointB] = useState<SyncPoint>({ line: 1, videoMs: null });
  const [videoError, setVideoError] = useState("");
  const [subtitleError, setSubtitleError] = useState("");
  const [videoDragover, setVideoDragover] = useState(false);
  const [subtitleDragover, setSubtitleDragover] = useState(false);

  const timingTransform = { subtitleFps, videoFps, offsetMs, customScale };
  const timingScale = getTransformScale(timingTransform);
  const pointASubtitle = subtitleFile?.originalSubtitles[syncPointA.line - 1] ?? null;
  const pointBSubtitle = subtitleFile?.originalSubtitles[syncPointB.line - 1] ?? null;
  const activeSubtitle = subtitleFile?.originalSubtitles.find((sub) => {
    const startMs = transformTimestamp(sub.startMs, timingTransform);
    const endMs = transformTimestamp(sub.endMs, timingTransform);
    return currentMs >= startMs && currentMs <= endMs;
  },
  ) ?? null;
  const canDownload = Boolean(subtitleFile && (offsetMs !== 0 || Math.abs(timingScale - 1) > 0.000001));

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  useEffect(() => {
    setCustomScale(null);
  }, [syncMode]);

  const loadVideoFile = (file: File) => {
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    setVideoUrl(URL.createObjectURL(file));
    setVideoName(file.name);
    setCurrentMs(0);
    setVideoError("");
  };

  const loadSubtitleFile = (file: File) => {
    if (!file.name.toLowerCase().endsWith(".srt")) {
      setSubtitleError("Select an .srt file.");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const bytes = new Uint8Array(reader.result as ArrayBuffer);
        const encoding = detectEncoding(bytes);
        const content = decode(bytes, encoding);
        const subtitles = parseSrt(content);
        setSubtitleFile({
          name: file.name,
          encoding,
          originalEncoding: encoding,
          subtitles: cloneSubtitles(subtitles),
          originalSubtitles: cloneSubtitles(subtitles),
        });
        setOffsetMs(0);
        setCustomScale(null);
        setSyncPointA({ line: 1, videoMs: null });
        setSyncPointB({ line: Math.max(1, subtitles.length), videoMs: null });
        setSubtitleError("");
      } catch (error) {
        setSubtitleError(error instanceof Error ? error.message : "Could not read subtitle file.");
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const syncCurrentTime = () => {
    const video = videoRef.current;
    if (!video) return;
    setCurrentMs(Math.round(video.currentTime * 1000));
  };

  const togglePlayback = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => setVideoError("This browser could not start playback for the selected video."));
    } else {
      video.pause();
    }
  };

  const setSubtitleFpsPreset = (fps: number) => {
    setSubtitleFps(fps);
    setCustomScale(null);
  };

  const setVideoFpsPreset = (fps: number) => {
    setVideoFps(fps);
    setCustomScale(null);
  };

  const seekBy = (deltaMs: number) => {
    const video = videoRef.current;
    if (!video) return;
    const durationMs = Number.isFinite(video.duration) ? video.duration * 1000 : Infinity;
    const nextMs = Math.max(0, Math.min(durationMs, Math.round(video.currentTime * 1000) + deltaMs));
    video.currentTime = nextMs / 1000;
    setCurrentMs(nextMs);
  };

  const clampLine = (line: number): number => {
    const count = subtitleFile?.originalSubtitles.length ?? 1;
    return Math.min(count, Math.max(1, line || 1));
  };

  const updateSyncPointLine = (point: "a" | "b", line: number) => {
    const nextLine = clampLine(line);
    if (point === "a") {
      setSyncPointA((prev) => ({ ...prev, line: nextLine }));
    } else {
      setSyncPointB((prev) => ({ ...prev, line: nextLine }));
    }
  };

  const captureSyncPoint = (point: "a" | "b") => {
    const videoMs = Math.round((videoRef.current?.currentTime ?? currentMs / 1000) * 1000);
    setCurrentMs(videoMs);
    if (point === "a") {
      setSyncPointA((prev) => ({ ...prev, videoMs }));
    } else {
      setSyncPointB((prev) => ({ ...prev, videoMs }));
    }
  };

  const seekToSyncPointLine = (subtitle: Subtitle | null) => {
    const video = videoRef.current;
    if (!video || !subtitle) return;
    const targetMs = transformTimestamp(subtitle.startMs, timingTransform);
    video.currentTime = Math.max(0, targetMs) / 1000;
    setCurrentMs(Math.max(0, targetMs));
  };

  const applySync = () => {
    if (!pointASubtitle || syncPointA.videoMs === null) {
      setSubtitleError("Select Point A and capture a video time first.");
      return;
    }

    if (syncMode === "offset") {
      setCustomScale(null);
      setOffsetMs(
        calculateOffsetFromPoint(
          pointASubtitle.startMs,
          syncPointA.videoMs,
          { subtitleFps, videoFps, offsetMs: 0, customScale: null },
        ),
      );
      setSubtitleError("");
      return;
    }

    if (!pointBSubtitle || syncPointB.videoMs === null) {
      setSubtitleError("Two-point sync needs Point B and a later captured video time.");
      return;
    }

    const result = calculateTwoPointTransform(
      pointASubtitle.startMs,
      syncPointA.videoMs,
      pointBSubtitle.startMs,
      syncPointB.videoMs,
    );
    if (!result) {
      setSubtitleError("Two-point sync needs a later subtitle line and a later video time for point B.");
      return;
    }

    setCustomScale(result.scale);
    setOffsetMs(result.offsetMs);
    setSubtitleError("");
  };

  const downloadSyncedSubtitle = () => {
    if (!subtitleFile) return;

    const transformed = transformSubtitles(cloneSubtitles(subtitleFile.originalSubtitles), timingTransform);
    const output = serializeSrt(transformed);
    const bytes = encode(output, subtitleFile.encoding);
    const blob = new Blob([bytes as unknown as ArrayBuffer], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = syncedDownloadName(subtitleFile.name);
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section class="sync-workspace">
      <div
        class={`sync-subtitle-bar${subtitleDragover ? " dragover" : ""}`}
        onClick={() => subtitleInputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setSubtitleDragover(true); }}
        onDragLeave={() => setSubtitleDragover(false)}
        onDrop={(e) => {
          e.preventDefault();
          setSubtitleDragover(false);
          const file = e.dataTransfer?.files[0];
          if (file) loadSubtitleFile(file);
        }}
      >
        {subtitleFile ? (
          <div class="file-item sync-subtitle-file">
            <button
              class="file-action-btn"
              title="Remove subtitle"
              onClick={(e) => {
                e.stopPropagation();
                setSubtitleFile(null);
                setOffsetMs(0);
                setCustomScale(null);
                setSyncPointA({ line: 1, videoMs: null });
                setSyncPointB({ line: 1, videoMs: null });
              }}
            >
              <CloseIcon />
            </button>
            <span class="file-name" title={subtitleFile.name}>{subtitleFile.name}</span>
            <span class={`encoding-tag ${encodingClass(subtitleFile.encoding)}`}>
              {encodingLabel(subtitleFile.encoding)}
            </span>
          </div>
        ) : (
          <div class="sync-subtitle-empty">
            <p>Drop .srt file here</p>
            <p class="hint">or click to select</p>
          </div>
        )}
        <input
          ref={subtitleInputRef}
          type="file"
          accept=".srt"
          style={{ display: "none" }}
          onChange={() => {
            const file = subtitleInputRef.current?.files?.[0];
            if (file) loadSubtitleFile(file);
            if (subtitleInputRef.current) subtitleInputRef.current.value = "";
          }}
        />
      </div>

      <div
        class={`sync-video-stage${videoUrl ? " has-video" : ""}${videoDragover ? " dragover" : ""}`}
        role={!videoUrl ? "button" : undefined}
        tabIndex={!videoUrl ? 0 : undefined}
        onClick={() => {
          if (!videoUrl) videoInputRef.current?.click();
        }}
        onKeyDown={(e) => {
          if (!videoUrl && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            videoInputRef.current?.click();
          }
        }}
        onDragOver={(e) => { e.preventDefault(); setVideoDragover(true); }}
        onDragLeave={() => setVideoDragover(false)}
        onDrop={(e) => {
          e.preventDefault();
          setVideoDragover(false);
          const file = e.dataTransfer?.files[0];
          if (file) loadVideoFile(file);
        }}
      >
        {videoUrl ? (
          <>
            <video
              ref={videoRef}
              src={videoUrl}
              controls
              preload="metadata"
              onTimeUpdate={syncCurrentTime}
              onSeeked={syncCurrentTime}
              onLoadedMetadata={syncCurrentTime}
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onEnded={() => setIsPlaying(false)}
              onError={() => setVideoError("This browser could not play the selected video file.")}
            />
            {activeSubtitle && (
              <div class="sync-video-subtitle">
                {activeSubtitle.lines.map((line, index) => (
                  <span key={`${index}-${line}`}>{line}</span>
                ))}
              </div>
            )}
            <span class="sync-file-chip" title={videoName}>
              {videoName}
            </span>
            <button
              class="sync-replace-video"
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                videoInputRef.current?.click();
              }}
            >
              Replace Video
            </button>
          </>
        ) : (
          <div class="sync-empty-stage">
            <p>Drop video file here</p>
            <p class="hint">or choose a source</p>
          </div>
        )}
        <input
          ref={videoInputRef}
          type="file"
          accept="video/*,.mkv,.mp4,.m4v,.mov,.webm,.avi"
          style={{ display: "none" }}
          onChange={() => {
            const file = videoInputRef.current?.files?.[0];
            if (file) loadVideoFile(file);
            if (videoInputRef.current) videoInputRef.current.value = "";
          }}
        />
      </div>

      <div class="sync-transport">
        <button
          class="btn-primary"
          type="button"
          disabled={!videoUrl}
          onClick={togglePlayback}
        >
          {isPlaying ? "Pause" : "Play"}
        </button>
        <div class="sync-transport-time">
          <span>Video Time</span>
          <strong>{formatTimestamp(currentMs)}</strong>
        </div>
        <div class="sync-transport-stack">
          <button type="button" disabled={!videoUrl} onClick={() => seekBy(-100)}>-100ms</button>
          <button type="button" disabled={!videoUrl} onClick={() => seekBy(100)}>+100ms</button>
        </div>
        <div class="sync-transport-stack">
          <button type="button" disabled={!videoUrl} onClick={() => seekBy(-1000)}>-1s</button>
          <button type="button" disabled={!videoUrl} onClick={() => seekBy(1000)}>+1s</button>
        </div>
      </div>

      {videoError && <p class="sync-error">{videoError}</p>}

      <details class="sync-panel sync-controls">
        <summary>FPS</summary>
        <div class="sync-panel-body sync-fps-box">
          <label class="sync-fps-input">
            <em>Subtitle was made for</em>
            <select
              value={subtitleFps}
              onChange={(e) => setSubtitleFpsPreset(parseFloat((e.target as HTMLSelectElement).value))}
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
              onChange={(e) => setVideoFpsPreset(parseFloat((e.target as HTMLSelectElement).value))}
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
            onClick={() => setCustomScale(null)}
          >
            Use these FPS values
          </button>
        </div>
      </details>

      {subtitleError && <p class="sync-error">{subtitleError}</p>}

      <details class="sync-panel sync-two-point">
        <summary>OFFSET / TWO POINT SYNC</summary>
        <div class="sync-panel-body">
          <div class="sync-mode-switch" role="radiogroup" aria-label="Sync mode">
            <label class="sync-mode-option">
              <input
                type="radio"
                name="sync-mode"
                value="offset"
                checked={syncMode === "offset"}
                onChange={() => setSyncMode("offset")}
              />
              <span>Offset</span>
            </label>
            <label class="sync-mode-option">
              <input
                type="radio"
                name="sync-mode"
                value="two-point"
                checked={syncMode === "two-point"}
                onChange={() => setSyncMode("two-point")}
              />
              <span>Two point sync</span>
            </label>
          </div>

        <div class="sync-point-row">
          <label class="sync-stat sync-line-input">
            <span>Point A subtitle</span>
            <select
              value={syncPointA.line}
              onChange={(e) => updateSyncPointLine("a", parseInt((e.target as HTMLSelectElement).value || "1"))}
            >
              {(subtitleFile?.originalSubtitles ?? []).map((subtitle, index) => (
                <option key={index + 1} value={index + 1}>
                  {subtitleOptionLabel(subtitle, index + 1)}
                </option>
              ))}
            </select>
          </label>
          <div class="sync-stat">
            <span>Subtitle Time</span>
            <strong>{pointASubtitle ? formatTimestamp(pointASubtitle.startMs) : "--:--:--,---"}</strong>
          </div>
          <div class="sync-stat">
            <span>Video Time</span>
            <strong>{syncPointA.videoMs !== null ? formatTimestamp(syncPointA.videoMs) : "--:--:--,---"}</strong>
          </div>
          <div class="sync-point-buttons">
            <button
              class="btn-secondary"
              type="button"
              disabled={!videoUrl || !pointASubtitle}
              onClick={() => seekToSyncPointLine(pointASubtitle)}
            >
              Seek A
            </button>
            <button
              class="btn-secondary"
              type="button"
              disabled={!videoUrl || !pointASubtitle}
              onClick={() => captureSyncPoint("a")}
            >
              Capture A
            </button>
          </div>
        </div>

        {syncMode === "two-point" && (
          <div class="sync-point-row">
            <label class="sync-stat sync-line-input">
              <span>Point B subtitle</span>
              <select
                value={syncPointB.line}
                onChange={(e) => updateSyncPointLine("b", parseInt((e.target as HTMLSelectElement).value || "1"))}
              >
                {(subtitleFile?.originalSubtitles ?? []).map((subtitle, index) => (
                  <option key={index + 1} value={index + 1}>
                    {subtitleOptionLabel(subtitle, index + 1)}
                  </option>
                ))}
              </select>
            </label>
            <div class="sync-stat">
              <span>Subtitle Time</span>
              <strong>{pointBSubtitle ? formatTimestamp(pointBSubtitle.startMs) : "--:--:--,---"}</strong>
            </div>
            <div class="sync-stat">
              <span>Video Time</span>
              <strong>{syncPointB.videoMs !== null ? formatTimestamp(syncPointB.videoMs) : "--:--:--,---"}</strong>
            </div>
            <div class="sync-point-buttons">
              <button
                class="btn-secondary"
                type="button"
                disabled={!videoUrl || !pointBSubtitle}
                onClick={() => seekToSyncPointLine(pointBSubtitle)}
              >
                Seek B
              </button>
              <button
                class="btn-secondary"
                type="button"
                disabled={!videoUrl || !pointBSubtitle}
                onClick={() => captureSyncPoint("b")}
              >
                Capture B
              </button>
            </div>
          </div>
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
            onClick={applySync}
          >
            {syncMode === "two-point" ? "Apply Two-Point Sync" : "Apply Offset"}
          </button>
        </div>
        </div>
      </details>

      <div class="sync-actions">
        <button
          class="btn-secondary"
          type="button"
          disabled={!canDownload}
          onClick={downloadSyncedSubtitle}
        >
          Download {formatOffset(offsetMs)}
        </button>
      </div>
    </section>
  );
}
