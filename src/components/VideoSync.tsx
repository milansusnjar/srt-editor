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
import { canPlayNatively, probeVideoFile } from "../utils/videoProbe";
import {
  cancelActiveVideoPrep,
  prepareAudioPreviewForBrowser,
  prepareVideoForBrowser,
  usesAudioOnlyPrep,
} from "../utils/videoPrep";
import {
  getCachedPreparedVideo,
  getPreparedVideoCacheIndex,
  preparedVideoCacheKey,
  putCachedPreparedVideo,
} from "../utils/videoPrepCache";
import { formatError } from "../utils/formatError";
import type { PlaybackMode, PreparedPlayback, PrepDebugEvent, VideoLoadPhase } from "../utils/videoPrepTypes";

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

const FFMPEG_TERMINATE_SETTLE_MS = 600;
const MAX_DEBUG_LOG_LINES = 160;
const AUDIO_SYNC_DRIFT_TOLERANCE_SECONDS = 0.12;

interface SyncPoint {
  line: number;
  videoMs: number | null;
}

type SyncMode = "offset" | "two-point";
type AudioPrepStage = "none" | "preview" | "full-preparing" | "full";

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timeoutId = setTimeout(() => resolve(null), ms);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export function VideoSync() {
  const videoInputRef = useRef<HTMLInputElement>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoLoadIdRef = useRef(0);
  const videoPrepAbortRef = useRef<AbortController | null>(null);
  const cacheIndexRef = useRef<Map<string, { blobSize: number; mode: PlaybackMode; createdAt: number }> | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>("video");
  const [videoName, setVideoName] = useState("");
  const [videoPrepared, setVideoPrepared] = useState(false);
  const [audioPrepStage, setAudioPrepStage] = useState<AudioPrepStage>("none");
  const [videoLoadPhase, setVideoLoadPhase] = useState<VideoLoadPhase>("idle");
  const [videoPrepProgress, setVideoPrepProgress] = useState(0);
  const [videoPrepMessage, setVideoPrepMessage] = useState("");
  const [subtitleFile, setSubtitleFile] = useState<SrtFile | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [offsetMs, setOffsetMs] = useState(0);
  const [subtitleFps, setSubtitleFps] = useState(FPS_23976);
  const [videoFps, setVideoFps] = useState(FPS_23976);
  const [customScale, setCustomScale] = useState<number | null>(null);
  const [syncMode, setSyncMode] = useState<SyncMode>("offset");
  const [syncPointA, setSyncPointA] = useState<SyncPoint>({ line: 1, videoMs: null });
  const [syncPointB, setSyncPointB] = useState<SyncPoint>({ line: 1, videoMs: null });
  const [videoError, setVideoError] = useState("");
  const [debugLog, setDebugLog] = useState<string[]>([]);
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
  const mediaReady = videoLoadPhase === "ready" && (
    playbackMode === "dual"
      ? Boolean(videoUrl && audioUrl)
      : playbackMode === "audio"
        ? Boolean(audioUrl)
        : Boolean(videoUrl)
  );
  const videoBusy = videoLoadPhase === "checking" || videoLoadPhase === "loading-tools" || videoLoadPhase === "preparing";
  const fullAudioBusy = audioPrepStage === "full-preparing";
  const hasVisibleVideo = Boolean(videoUrl) && playbackMode !== "audio";

  const getMedia = (): HTMLMediaElement | null =>
    playbackMode === "audio" ? audioRef.current : videoRef.current;

  const isUsingPreviewAudio = () => audioPrepStage === "preview" || audioPrepStage === "full-preparing";

  const canUseAudioAt = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !isUsingPreviewAudio()) return true;
    return Number.isFinite(audio.duration) && seconds <= Math.max(0, audio.duration - 0.25);
  };

  const syncAudioToVideo = () => {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!video || !audio) return;
    if (!canUseAudioAt(video.currentTime)) {
      audio.pause();
      return;
    }
    if (audio.ended && isUsingPreviewAudio()) {
      audio.load();
      audio.currentTime = video.currentTime;
      if (!video.paused) void audio.play().catch(() => undefined);
      return;
    }
    if (Math.abs(video.currentTime - audio.currentTime) > AUDIO_SYNC_DRIFT_TOLERANCE_SECONDS) {
      audio.currentTime = video.currentTime;
    }
  };

  const setPlaybackTime = (seconds: number) => {
    if (playbackMode === "dual") {
      if (videoRef.current) videoRef.current.currentTime = seconds;
      if (audioRef.current) {
        if (canUseAudioAt(seconds)) {
          const shouldResumeAudio = Boolean(videoRef.current && !videoRef.current.paused);
          if (audioRef.current.ended && isUsingPreviewAudio()) {
            audioRef.current.load();
          }
          audioRef.current.currentTime = seconds;
          if (shouldResumeAudio) {
            void audioRef.current.play().catch(() => undefined);
          }
        } else {
          audioRef.current.pause();
        }
      }
      return;
    }

    const media = getMedia();
    if (media) media.currentTime = seconds;
  };

  const revokeMediaUrls = (nextVideoUrl = videoUrl, nextAudioUrl = audioUrl) => {
    if (nextVideoUrl) URL.revokeObjectURL(nextVideoUrl);
    if (nextAudioUrl) URL.revokeObjectURL(nextAudioUrl);
  };

  const stopCurrentMedia = () => {
    for (const media of [videoRef.current, audioRef.current]) {
      if (!media) continue;
      media.pause();
      media.removeAttribute("src");
      media.load();
    }
    setIsPlaying(false);
  };

  const addDebugLog = (message: string) => {
    const time = new Date().toLocaleTimeString();
    setDebugLog((lines) => [...lines, `[${time}] ${message}`].slice(-MAX_DEBUG_LOG_LINES));
  };

  const addPrepDebug = (event: PrepDebugEvent) => {
    addDebugLog(`${event.type}: ${event.message}`);
  };

  useEffect(() => {
    return () => {
      videoPrepAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  useEffect(() => {
    const startedAt = performance.now();
    void getPreparedVideoCacheIndex()
      .then((index) => {
        cacheIndexRef.current = index;
        addDebugLog(`cache index loaded: ${index.size} entries in ${Math.round(performance.now() - startedAt)}ms`);
      })
      .catch((error) => {
        cacheIndexRef.current = new Map();
        addDebugLog(`cache index failed: ${formatError(error, "unknown")}`);
      });
  }, []);

  useEffect(() => {
    setCustomScale(null);
  }, [syncMode]);

  const applyPreparedPlayback = (playback: PreparedPlayback, file: File, prepared: boolean) => {
    revokeMediaUrls();
    if (playback.mode === "video") {
      setVideoUrl(URL.createObjectURL(playback.blob));
      setAudioUrl(null);
      setPlaybackMode("video");
    } else {
      setVideoUrl(URL.createObjectURL(file));
      setAudioUrl(URL.createObjectURL(playback.blob));
      setPlaybackMode("dual");
    }
    setVideoName(file.name);
    setVideoPrepared(prepared);
    setAudioPrepStage(playback.mode === "audio" && prepared ? "full" : "none");
    setVideoLoadPhase("ready");
    setVideoPrepProgress(1);
    setVideoPrepMessage("");
    setCurrentMs(0);
    setDurationMs(0);
    setVideoError("");
  };

  const fallbackToAudioOnly = () => {
    setVideoUrl((currentVideoUrl) => {
      if (currentVideoUrl) URL.revokeObjectURL(currentVideoUrl);
      return null;
    });
    setPlaybackMode("audio");
    setVideoLoadPhase("ready");
    setVideoError("This browser could not display the raw video, so audio-only preview is active.");
  };

  const applyPreviewPlayback = (playback: PreparedPlayback, file: File) => {
    revokeMediaUrls();
    setVideoUrl(URL.createObjectURL(file));
    setAudioUrl(URL.createObjectURL(playback.blob));
    setPlaybackMode("dual");
    setVideoName(file.name);
    setVideoPrepared(true);
    setAudioPrepStage("preview");
    setVideoLoadPhase("ready");
    setVideoPrepProgress(1);
    setVideoPrepMessage("Preview audio ready. Full audio is still preparing…");
    setCurrentMs(0);
    setDurationMs(0);
    setVideoError("");
  };

  const applyFullAudioPlayback = (playback: PreparedPlayback) => {
    const currentSeconds = videoRef.current?.currentTime ?? currentMs / 1000;
    const wasPlaying = Boolean(videoRef.current && !videoRef.current.paused);
    setAudioUrl((currentAudioUrl) => {
      if (currentAudioUrl) URL.revokeObjectURL(currentAudioUrl);
      return URL.createObjectURL(playback.blob);
    });
    setAudioPrepStage("full");
    setVideoPrepared(true);
    setVideoPrepProgress(1);
    setVideoPrepMessage("");
    window.setTimeout(() => {
      if (audioRef.current) {
        audioRef.current.currentTime = currentSeconds;
        if (wasPlaying) void audioRef.current.play().catch(() => undefined);
      }
    }, 0);
  };

  const loadVideoFile = (file: File) => {
    const loadId = ++videoLoadIdRef.current;
    videoPrepAbortRef.current?.abort();
    const canceledActivePrep = cancelActiveVideoPrep();
    const abortController = new AbortController();
    videoPrepAbortRef.current = abortController;
    const audioOnlyPrep = usesAudioOnlyPrep(file);

    stopCurrentMedia();
    revokeMediaUrls();
    setVideoUrl(null);
    setAudioUrl(null);
    setPlaybackMode("video");
    setVideoName(file.name);
    setVideoPrepared(false);
    setAudioPrepStage("none");
    setVideoLoadPhase(audioOnlyPrep ? "loading-tools" : "checking");
    setVideoPrepProgress(0);
    setVideoPrepMessage(audioOnlyPrep ? "Preparing audio for sync…" : "Checking video compatibility…");
    setCurrentMs(0);
    setDurationMs(0);
    setVideoError("");
    setDebugLog([]);
    addDebugLog(`selected: ${file.name} (${Math.round(file.size / 1024 / 1024)} MB)`);
    if (canceledActivePrep) addDebugLog(`active ffmpeg job canceled; waiting ${FFMPEG_TERMINATE_SETTLE_MS}ms`);

    window.setTimeout(() => {
      void (async () => {
      try {
        const cacheKey = preparedVideoCacheKey(file);
        const cacheIndex = cacheIndexRef.current;
        const cacheEntry = cacheIndex?.get(cacheKey);
        if (cacheIndex && !cacheEntry) {
          addDebugLog("cache index miss; skipping data read");
        } else {
          const cacheReadStartedAt = performance.now();
          addDebugLog(
            cacheEntry
              ? `cache index hit: ${cacheEntry.mode}, ${Math.round(cacheEntry.blobSize / 1024 / 1024)} MB; data read start`
              : "cache index not ready; data read start",
          );
          const cached = await withTimeout(getCachedPreparedVideo(file), 1500);
          const cacheReadMs = Math.round(performance.now() - cacheReadStartedAt);
          if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;
          if (cached) {
            addDebugLog(`cache hit: ${cached.mode}, ${Math.round(cached.blob.size / 1024 / 1024)} MB in ${cacheReadMs}ms`);
            applyPreparedPlayback(cached, file, true);
            return;
          }
          addDebugLog(`cache data miss in ${cacheReadMs}ms`);
        }

        if (!audioOnlyPrep) {
          addDebugLog("video probe start");
          const probe = await probeVideoFile(file);
          if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;
          addDebugLog(`video probe done: ${probe.needsPrep ? probe.reason || "needs prep" : "native candidate"}`);

          if (!probe.needsPrep) {
            addDebugLog("native playback check start");
            const nativeOk = await canPlayNatively(file);
            if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;
            if (nativeOk) {
              addDebugLog("native playback check passed");
              applyPreparedPlayback({ blob: file, mode: "video" }, file, false);
              return;
            }
            addDebugLog("native playback check failed");
          } else {
            setVideoUrl(URL.createObjectURL(file));
            setPlaybackMode("dual");
          }

          setVideoLoadPhase("loading-tools");
          setVideoPrepMessage(
            probe.reason
              ? `${probe.reason}. Preparing audio for sync…`
              : "Preparing audio for sync…",
          );
        }

        if (audioOnlyPrep) {
          const preview = await prepareAudioPreviewForBrowser(
            file,
            (progress) => {
              if (loadId !== videoLoadIdRef.current) return;
              setVideoLoadPhase(progress.phase === "loading-tools" ? "loading-tools" : "preparing");
              setVideoPrepProgress(progress.progress);
              setVideoPrepMessage(progress.message);
            },
            abortController.signal,
            addPrepDebug,
          );

          if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;
          applyPreviewPlayback(preview, file);
          addDebugLog("preview audio ready; starting full audio prep");
          setAudioPrepStage("full-preparing");

          const prepared = await prepareVideoForBrowser(
            file,
            (progress) => {
              if (loadId !== videoLoadIdRef.current) return;
              setVideoPrepProgress(progress.progress);
              setVideoPrepMessage(progress.message);
            },
            abortController.signal,
            addPrepDebug,
          );

          if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;
          await putCachedPreparedVideo(file, prepared);
          cacheIndexRef.current = new Map(cacheIndexRef.current ?? []);
          cacheIndexRef.current.set(preparedVideoCacheKey(file), {
            blobSize: prepared.blob.size,
            mode: prepared.mode,
            createdAt: Date.now(),
          });
          addDebugLog("full audio cache write done");
          applyFullAudioPlayback(prepared);
          return;
        }

        const prepared = await prepareVideoForBrowser(
          file,
          (progress) => {
            if (loadId !== videoLoadIdRef.current) return;
            setVideoLoadPhase(progress.phase === "loading-tools" ? "loading-tools" : "preparing");
            setVideoPrepProgress(progress.progress);
            setVideoPrepMessage(progress.message);
          },
          abortController.signal,
          addPrepDebug,
        );

        if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;

        await putCachedPreparedVideo(file, prepared);
        cacheIndexRef.current = new Map(cacheIndexRef.current ?? []);
        cacheIndexRef.current.set(preparedVideoCacheKey(file), {
          blobSize: prepared.blob.size,
          mode: prepared.mode,
          createdAt: Date.now(),
        });
        addDebugLog("cache write done");
        if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;

        applyPreparedPlayback(prepared, file, true);
      } catch (error) {
        if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;
        setVideoLoadPhase("error");
        setVideoPrepProgress(0);
        setVideoPrepMessage("");
        setVideoError(
          formatError(error, "Could not prepare this video for browser playback."),
        );
      }
      })();
    }, canceledActivePrep ? FFMPEG_TERMINATE_SETTLE_MS : 0);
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
    if (playbackMode === "dual") {
      syncAudioToVideo();
    }
    const media = getMedia();
    if (!media) return;
    setCurrentMs(Math.round(media.currentTime * 1000));
    if (Number.isFinite(media.duration) && media.duration > 0) {
      setDurationMs(Math.round(media.duration * 1000));
    }
  };

  const handleLoadedMetadata = () => {
    const media = getMedia();
    if (!media) return;
    if (Number.isFinite(media.duration) && media.duration > 0) {
      setDurationMs(Math.round(media.duration * 1000));
    }
    syncCurrentTime();
  };

  const togglePlayback = () => {
    if (playbackMode === "dual") {
      const video = videoRef.current;
      const audio = audioRef.current;
      if (!video || !audio) return;

      if (video.paused) {
        video.muted = true;
        const playVideo = video.play();
        if (canUseAudioAt(video.currentTime)) {
          audio.currentTime = video.currentTime;
          void playVideo
            .then(() => audio.play())
            .catch(() => setVideoError("This browser could not start playback for the selected video."));
        } else {
          audio.pause();
          void playVideo.catch(() => setVideoError("This browser could not start playback for the selected video."));
        }
      } else {
        video.pause();
        audio.pause();
      }
      return;
    }

    const media = getMedia();
    if (!media) return;
    if (media.paused) {
      media.play().catch(() => setVideoError("This browser could not start playback for the selected video."));
    } else {
      media.pause();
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
    const media = getMedia();
    if (!media) return;
    const durationMs = Number.isFinite(media.duration) ? media.duration * 1000 : Infinity;
    const nextMs = Math.max(0, Math.min(durationMs, Math.round(media.currentTime * 1000) + deltaMs));
    setPlaybackTime(nextMs / 1000);
    setCurrentMs(nextMs);
  };

  const seekToMs = (nextMs: number) => {
    const duration = durationMs > 0 ? durationMs : Infinity;
    const clampedMs = Math.max(0, Math.min(duration, nextMs));
    setPlaybackTime(clampedMs / 1000);
    setCurrentMs(clampedMs);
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
    const media = getMedia();
    const videoMs = Math.round((media?.currentTime ?? currentMs / 1000) * 1000);
    setCurrentMs(videoMs);
    if (point === "a") {
      setSyncPointA((prev) => ({ ...prev, videoMs }));
    } else {
      setSyncPointB((prev) => ({ ...prev, videoMs }));
    }
  };

  const seekToSyncPointLine = (subtitle: Subtitle | null) => {
    const media = getMedia();
    if (!media || !subtitle) return;
    const targetMs = transformTimestamp(subtitle.startMs, timingTransform);
    setPlaybackTime(Math.max(0, targetMs) / 1000);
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
        class={`sync-video-stage${mediaReady || hasVisibleVideo ? " has-video" : ""}${playbackMode === "audio" ? " audio-only" : ""}${videoBusy ? " is-preparing" : ""}${videoDragover ? " dragover" : ""}`}
        role={!videoUrl && !audioUrl && !videoBusy ? "button" : undefined}
        tabIndex={!videoUrl && !audioUrl && !videoBusy ? 0 : undefined}
        onClick={() => {
          if (!videoUrl && !audioUrl && !videoBusy) videoInputRef.current?.click();
        }}
        onKeyDown={(e) => {
          if (!videoUrl && !audioUrl && !videoBusy && (e.key === "Enter" || e.key === " ")) {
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
        {videoBusy && !hasVisibleVideo ? (
          <div class="sync-prep-overlay">
            <p class="sync-prep-title">Preparing video for playback</p>
            <p class="sync-prep-message">{videoPrepMessage}</p>
            <div class="sync-prep-bar" aria-hidden="true">
              <span style={{ width: `${Math.round(videoPrepProgress * 100)}%` }} />
            </div>
            <p class="sync-prep-hint">
              Large files use audio-only prep — no video re-encode. Listen, match subtitles, download the .srt.
              Your source file is not modified.
            </p>
          </div>
        ) : mediaReady || hasVisibleVideo ? (
          <>
            {playbackMode === "audio" ? (
              <>
                <div class="sync-audio-stage">
                  <p class="sync-audio-label">Audio preview</p>
                  <p class="sync-audio-hint">Video is not re-encoded. Sync by listening and reading the subtitles below.</p>
                </div>
                <audio
                  ref={audioRef}
                  src={audioUrl!}
                  controls
                  preload="metadata"
                  class="sync-audio-element"
                  onTimeUpdate={syncCurrentTime}
                  onSeeked={syncCurrentTime}
                  onLoadedMetadata={handleLoadedMetadata}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onEnded={() => setIsPlaying(false)}
                  onError={() => setVideoError("Prepared audio could not be played in this browser.")}
                />
              </>
            ) : (
              <>
                <video
                  ref={videoRef}
                  src={videoUrl!}
                  muted={playbackMode === "dual"}
                  controls={playbackMode !== "dual"}
                  preload="metadata"
                  onTimeUpdate={syncCurrentTime}
                  onSeeked={syncCurrentTime}
                  onLoadedMetadata={handleLoadedMetadata}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onEnded={() => setIsPlaying(false)}
                  onError={() => {
                    if (playbackMode === "dual" && audioUrl) {
                      fallbackToAudioOnly();
                      return;
                    }
                    if (videoPrepared) {
                      setVideoError("Prepared video could not be played in this browser.");
                    } else {
                      setVideoError("This browser could not play the selected video file.");
                    }
                  }}
                />
                {playbackMode === "dual" && (
                  <audio
                    ref={audioRef}
                    src={audioUrl ?? undefined}
                    preload="metadata"
                    class="sync-hidden-audio"
                    onTimeUpdate={syncCurrentTime}
                    onSeeked={syncCurrentTime}
                    onLoadedMetadata={handleLoadedMetadata}
                    onError={() => setVideoError("Prepared audio could not be played in this browser.")}
                  />
                )}
              </>
            )}
            {videoBusy && playbackMode === "dual" && (
              <div
                class="sync-prep-banner"
                style={{ "--sync-prep-progress": `${Math.round(videoPrepProgress * 100)}%` }}
              >
                <p>{videoPrepMessage}</p>
                <div class="sync-prep-bar" aria-hidden="true">
                  <span style={{ width: `${Math.round(videoPrepProgress * 100)}%` }} />
                </div>
              </div>
            )}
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
            {videoPrepared && (
              <span
                class={`sync-prepared-chip${fullAudioBusy ? " is-progress" : ""}`}
                title="A local preview was built for browser playback"
                style={{ "--sync-prep-progress": `${Math.round(videoPrepProgress * 100)}%` }}
              >
                {audioPrepStage === "preview"
                  ? "Preview audio"
                  : audioPrepStage === "full-preparing"
                    ? `Full audio preparing (${Math.round(videoPrepProgress * 100)}%)`
                    : playbackMode === "dual"
                      ? "Synced audio"
                      : playbackMode === "audio"
                        ? "Audio preview"
                        : "Browser copy"}
              </span>
            )}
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
          disabled={!mediaReady}
          onClick={togglePlayback}
        >
          {isPlaying ? "Pause" : "Play"}
        </button>
        <div class="sync-transport-time">
          <span>{playbackMode === "audio" ? "Audio Time" : "Video Time"}</span>
          <strong>{formatTimestamp(currentMs)}</strong>
        </div>
        <label class="sync-transport-scrub">
          <span>{durationMs > 0 ? formatTimestamp(durationMs) : "--:--:--,---"}</span>
          <input
            type="range"
            min={0}
            max={Math.max(durationMs, 1)}
            step={100}
            value={Math.min(currentMs, Math.max(durationMs, 1))}
            disabled={!mediaReady || durationMs <= 0}
            onInput={(e) => seekToMs(parseInt((e.target as HTMLInputElement).value || "0"))}
          />
        </label>
        <div class="sync-transport-stack">
          <button type="button" disabled={!mediaReady} onClick={() => seekBy(-100)}>-100ms</button>
          <button type="button" disabled={!mediaReady} onClick={() => seekBy(100)}>+100ms</button>
        </div>
        <div class="sync-transport-stack">
          <button type="button" disabled={!mediaReady} onClick={() => seekBy(-1000)}>-1s</button>
          <button type="button" disabled={!mediaReady} onClick={() => seekBy(1000)}>+1s</button>
        </div>
      </div>

      {videoError && <p class="sync-error">{videoError}</p>}

      {debugLog.length > 0 && (
        <details class="sync-panel sync-debug-log">
          <summary>DEBUG LOG</summary>
          <div class="sync-panel-body">
            <pre>{debugLog.join("\n")}</pre>
          </div>
        </details>
      )}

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
              disabled={!mediaReady || !pointASubtitle}
              onClick={() => seekToSyncPointLine(pointASubtitle)}
            >
              Seek A
            </button>
            <button
              class="btn-secondary"
              type="button"
              disabled={!mediaReady || !pointASubtitle}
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
                disabled={!mediaReady || !pointBSubtitle}
                onClick={() => seekToSyncPointLine(pointBSubtitle)}
              >
                Seek B
              </button>
              <button
                class="btn-secondary"
                type="button"
                disabled={!mediaReady || !pointBSubtitle}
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
