import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { SrtFile, Subtitle } from "../types";
import { detectEncoding, decode, encode } from "../encoding";
import { formatTimestamp, parseSrt, parseTimestamp, serializeSrt } from "../srt";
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
import { computeSubInfo, CPS_THRESHOLDS, SHORT_DURATION_THRESHOLDS } from "../utils/subInfo";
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
import { formatShortcut, isEditableTarget, matchesShortcut, ShortcutBinding } from "../utils/shortcuts";
import type { PlaybackMode, PreparedPlayback, PrepDebugEvent, VideoLoadPhase } from "../utils/videoPrepTypes";

function formatOffset(ms: number): string {
  const sign = ms >= 0 ? "+" : "-";
  const abs = Math.abs(ms);
  const seconds = Math.floor(abs / 1000);
  const remainder = abs % 1000;
  return `${sign}${seconds}.${String(remainder).padStart(3, "0")}s`;
}

function formatInfoCps(value: number): string {
  return Math.round(value).toString();
}

function formatInfoDuration(value: number): string {
  return `${value.toFixed(2)}s`;
}

function syncedDownloadName(name: string): string {
  return name.replace(/\.srt$/i, ".synced.srt");
}

function cloneSubtitles(subtitles: Subtitle[]): Subtitle[] {
  return subtitles.map((sub) => ({ ...sub, lines: [...sub.lines] }));
}

function subtitlesEqual(a: Subtitle[], b: Subtitle[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((sub, i) => {
    const other = b[i];
    return sub.startMs === other.startMs &&
      sub.endMs === other.endMs &&
      sub.lines.join("\n") === other.lines.join("\n");
  });
}

function subtitleOptionLabel(subtitle: Subtitle, line: number): string {
  const text = subtitle.lines.join(" / ").replace(/\s+/g, " ").trim() || "(empty subtitle)";
  return `${text.slice(0, 90)}${text.length > 90 ? "..." : ""} - #${line}`;
}

function stripSubtitleTags(text: string): string {
  return text
    .replace(/<\/?(?:b|i|u|font)(?: [^>]*)?\s*>/gi, "")
    .replace(/\{\/?\s*[biu]\s*}/gi, "");
}

function subtitleChars(subtitle: Subtitle): number {
  return stripSubtitleTags(subtitle.lines.join("")).length;
}

function subtitleCps(subtitle: Subtitle): number {
  const duration = Math.max(0, subtitle.endMs - subtitle.startMs) / 1000;
  return duration > 0 ? subtitleChars(subtitle) / duration : 0;
}

function splitIntoBalancedLines(text: string): string[] {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  if (words.length <= 1) return [text.trim()];

  const totalVisible = stripSubtitleTags(text).length;
  const target = totalVisible / 2;
  let bestIndex = 0;
  let bestDiff = Infinity;
  let visibleBeforeBreak = 0;

  for (let i = 0; i < words.length - 1; i++) {
    visibleBeforeBreak += stripSubtitleTags(words[i]).length;
    if (i > 0) visibleBeforeBreak++;
    const diff = Math.abs(visibleBeforeBreak - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIndex = i;
    }
  }

  return [
    words.slice(0, bestIndex + 1).join(" "),
    words.slice(bestIndex + 1).join(" "),
  ];
}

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

function reindexSubtitles(subtitles: Subtitle[]): Subtitle[] {
  return subtitles.map((sub, i) => ({ ...sub, index: i + 1 }));
}

function groupLinesForSplit(lines: string[]): string[][] {
  const nonEmptyLines = lines.map((line) => line.trim()).filter(Boolean);
  if (nonEmptyLines.length <= 1) return [];
  if (nonEmptyLines.length === 2) return [[nonEmptyLines[0]], [nonEmptyLines[1]]];
  if (nonEmptyLines.length === 3 || nonEmptyLines.length >= 5) {
    return splitIntoBalancedLines(nonEmptyLines.join(" "))
      .map((line) => splitIntoBalancedLines(line));
  }
  if (nonEmptyLines.length === 4) return [nonEmptyLines.slice(0, 2), nonEmptyLines.slice(2)];

  const midpoint = Math.ceil(nonEmptyLines.length / 2);
  return [nonEmptyLines.slice(0, midpoint), nonEmptyLines.slice(midpoint)];
}

function splitSubtitleByLineGroups(subtitle: Subtitle, groups: string[][], gapMs = 125): Subtitle[] {
  const groupCount = groups.length;
  if (groupCount <= 1) return [subtitle];

  const totalDuration = Math.max(0, subtitle.endMs - subtitle.startMs);
  const actualGap = totalDuration > groupCount
    ? Math.min(gapMs, Math.floor((totalDuration - groupCount) / (groupCount - 1)))
    : 0;
  const displayDuration = Math.max(groupCount, totalDuration - actualGap * (groupCount - 1));
  const charCounts = groups.map((group) => Math.max(1, stripSubtitleTags(group.join("")).length));
  const totalChars = charCounts.reduce((sum, count) => sum + count, 0);

  let cursor = subtitle.startMs;
  return groups.map((group, index) => {
    const isLast = index === groupCount - 1;
    const proportionalDuration = Math.max(1, Math.round(displayDuration * (charCounts[index] / totalChars)));
    const endMs = isLast ? subtitle.endMs : Math.min(subtitle.endMs, cursor + proportionalDuration);
    const next: Subtitle = {
      ...subtitle,
      startMs: cursor,
      endMs,
      lines: group,
    };
    cursor = endMs + actualGap;
    return next;
  });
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
const TIMESTAMP_STEP_MS = 100;
const SHORTCUTS = {
  mergeSelected: { id: "mergeSelected", key: "k", primary: true },
  splitSelected: { id: "splitSelected", key: "k", primary: true, shift: true },
  smartBalance: { id: "smartBalance", key: "e", primary: true },
} satisfies Record<string, ShortcutBinding>;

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
  const [selectedSubtitleIndexes, setSelectedSubtitleIndexes] = useState<Set<number>>(new Set());
  const [lastSelectedSubtitleIndex, setLastSelectedSubtitleIndex] = useState<number | null>(null);
  const [undoSubtitles, setUndoSubtitles] = useState<Subtitle[] | null>(null);
  const [undoLabel, setUndoLabel] = useState("Undo");
  const [activeCpsThreshold, setActiveCpsThreshold] = useState<number | null>(null);
  const [activeCpsCursor, setActiveCpsCursor] = useState(-1);
  const [activeDurationThreshold, setActiveDurationThreshold] = useState<number | null>(null);
  const [activeDurationCursor, setActiveDurationCursor] = useState(-1);

  const timingTransform = { subtitleFps, videoFps, offsetMs, customScale };
  const timingScale = getTransformScale(timingTransform);
  const editableSubtitles = subtitleFile?.subtitles ?? [];
  const hasSubtitleEdits = subtitleFile ? !subtitlesEqual(subtitleFile.subtitles, subtitleFile.originalSubtitles) : false;
  const pointASubtitle = editableSubtitles[syncPointA.line - 1] ?? null;
  const pointBSubtitle = editableSubtitles[syncPointB.line - 1] ?? null;
  const activeSubtitle = editableSubtitles.find((sub) => {
    const startMs = transformTimestamp(sub.startMs, timingTransform);
    const endMs = transformTimestamp(sub.endMs, timingTransform);
    return currentMs >= startMs && currentMs <= endMs;
  },
  ) ?? null;
  const activeSubtitleIndex = activeSubtitle ? editableSubtitles.indexOf(activeSubtitle) : -1;
  const subtitleInfo = useMemo(() => computeSubInfo(editableSubtitles), [editableSubtitles]);
  const activeCpsMatches = useMemo(
    () => activeCpsThreshold === null
      ? []
      : editableSubtitles
        .map((sub, index) => ({ index, cps: subtitleCps(sub) }))
        .filter((item) => item.cps > activeCpsThreshold)
        .map((item) => item.index),
    [activeCpsThreshold, editableSubtitles],
  );
  const activeDurationMatches = useMemo(
    () => activeDurationThreshold === null
      ? []
      : editableSubtitles
        .map((sub, index) => ({ index, durationMs: sub.endMs - sub.startMs }))
        .filter((item) => item.durationMs < activeDurationThreshold)
        .map((item) => item.index),
    [activeDurationThreshold, editableSubtitles],
  );
  const selectedIndexes = useMemo(
    () => [...selectedSubtitleIndexes].filter((index) => index >= 0 && index < editableSubtitles.length).sort((a, b) => a - b),
    [selectedSubtitleIndexes, editableSubtitles.length],
  );
  const selectedRowsAreContiguous = selectedIndexes.length > 1 &&
    selectedIndexes.every((index, i) => i === 0 || index === selectedIndexes[i - 1] + 1);
  const canMergeSelectedRows = selectedRowsAreContiguous;
  const selectedEditorIndex = selectedIndexes[0] ?? activeSubtitleIndex;
  const selectedEditorSubtitle = selectedEditorIndex >= 0 ? editableSubtitles[selectedEditorIndex] ?? null : null;
  const canDownload = Boolean(subtitleFile && (hasSubtitleEdits || offsetMs !== 0 || Math.abs(timingScale - 1) > 0.000001));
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
    const hasUnsavedSyncSession = Boolean(
      subtitleFile ||
      videoName ||
      offsetMs !== 0 ||
      customScale !== null ||
      undoSubtitles,
    );
    if (!hasUnsavedSyncSession) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [subtitleFile, videoName, offsetMs, customScale, undoSubtitles]);

  useEffect(() => {
    setCustomScale(null);
  }, [syncMode]);

  useEffect(() => {
    setSelectedSubtitleIndexes((prev) => {
      const next = new Set([...prev].filter((index) => index < editableSubtitles.length));
      return next.size === prev.size ? prev : next;
    });
    setLastSelectedSubtitleIndex((prev) =>
      prev !== null && prev >= editableSubtitles.length ? null : prev,
    );
  }, [editableSubtitles.length]);

  useEffect(() => {
    if (activeCpsThreshold !== null && activeCpsMatches.length === 0) {
      setActiveCpsThreshold(null);
      setActiveCpsCursor(-1);
    }
  }, [activeCpsMatches.length, activeCpsThreshold]);

  useEffect(() => {
    if (activeDurationThreshold !== null && activeDurationMatches.length === 0) {
      setActiveDurationThreshold(null);
      setActiveDurationCursor(-1);
    }
  }, [activeDurationMatches.length, activeDurationThreshold]);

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
    setVideoPrepMessage("Preview audio ready. Preparing full audio in background…");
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
          addDebugLog("preview audio ready; preparing full audio in background");

          setAudioPrepStage("full-preparing");
          setVideoPrepProgress(0);
          try {
            const fullAudio = await prepareVideoForBrowser(
              file,
              (progress) => {
                if (loadId !== videoLoadIdRef.current) return;
                setVideoPrepProgress(progress.progress);
              },
              abortController.signal,
              addPrepDebug,
            );

            if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;

            await putCachedPreparedVideo(file, fullAudio);
            cacheIndexRef.current = new Map(cacheIndexRef.current ?? []);
            cacheIndexRef.current.set(preparedVideoCacheKey(file), {
              blobSize: fullAudio.blob.size,
              mode: fullAudio.mode,
              createdAt: Date.now(),
            });
            addDebugLog("full audio ready; swapping in without interrupting playback");
            if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;

            applyFullAudioPlayback(fullAudio);
          } catch (error) {
            if (loadId !== videoLoadIdRef.current || abortController.signal.aborted) return;
            addDebugLog(`full audio prep failed: ${formatError(error, "unknown")}`);
            setAudioPrepStage("preview");
            setVideoPrepProgress(1);
            setVideoPrepMessage("Full audio prep failed — only the preview audio is available.");
          }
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
        setSelectedSubtitleIndexes(new Set());
        setLastSelectedSubtitleIndex(null);
        setUndoSubtitles(null);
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
    const count = editableSubtitles.length || 1;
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

  const updateSubtitleAt = (index: number, patch: Partial<Subtitle>) => {
    if (!subtitleFile) return;
    const subtitles = subtitleFile.subtitles.map((sub, i) =>
      i === index ? { ...sub, ...patch } : sub,
    );
    setUndoSubtitles(null);
    setSubtitleFile({ ...subtitleFile, subtitles });
  };

  const updateSubtitleStartWithValidation = (index: number, startMs: number): boolean => {
    if (!subtitleFile) return false;
    const subtitle = editableSubtitles[index];
    if (!subtitle) return false;
    if (startMs < 0) {
      setSubtitleError("Show cannot be before 00:00:00,000.");
      return false;
    }
    if (startMs >= subtitle.endMs) {
      setSubtitleError("Show must stay before Hide.");
      return false;
    }

    const subtitles = subtitleFile.subtitles.map((sub, i) =>
      i === index ? { ...sub, startMs } : sub,
    );
    setUndoSubtitles(null);
    setSubtitleFile({ ...subtitleFile, subtitles });
    setSubtitleError("");
    return true;
  };

  const updateSubtitleEndWithValidation = (index: number, endMs: number, reason: string): boolean => {
    if (!subtitleFile) return false;
    const subtitle = editableSubtitles[index];
    if (!subtitle) return false;
    if (endMs <= subtitle.startMs) {
      setSubtitleError(`${reason} must keep Hide after Show.`);
      return false;
    }

    const nextSubtitle = editableSubtitles[index + 1] ?? null;
    const nextStartMs = endMs + 1;
    if (nextSubtitle && endMs >= nextSubtitle.endMs) {
      setSubtitleError(`${reason} would move the next subtitle Show after its Hide (${formatTimestamp(nextSubtitle.endMs)}).`);
      return false;
    }

    const subtitles = subtitleFile.subtitles.map((sub, i) => {
      if (i === index) return { ...sub, endMs };
      if (i === index + 1 && nextSubtitle && nextStartMs > nextSubtitle.startMs) {
        return { ...sub, startMs: nextStartMs };
      }
      return sub;
    });
    setUndoSubtitles(null);
    setSubtitleFile({ ...subtitleFile, subtitles });
    setSubtitleError("");
    return true;
  };

  const stepSubtitleStart = (index: number, deltaMs: number) => {
    const subtitle = editableSubtitles[index];
    if (!subtitle) return;
    updateSubtitleStartWithValidation(index, subtitle.startMs + deltaMs);
  };

  const stepSubtitleEnd = (index: number, deltaMs: number) => {
    const subtitle = editableSubtitles[index];
    if (!subtitle) return;
    updateSubtitleEndWithValidation(index, subtitle.endMs + deltaMs, "Hide");
  };

  const updateSubtitleDuration = (index: number, durationSeconds: number | null) => {
    const subtitle = editableSubtitles[index];
    if (!subtitle || durationSeconds === null || durationSeconds <= 0) {
      setSubtitleError("Duration must be a positive number.");
      return;
    }
    updateSubtitleEndWithValidation(index, subtitle.startMs + Math.round(durationSeconds * 1000), "Duration");
  };

  const updateSubtitleCps = (index: number, cps: number | null) => {
    const subtitle = editableSubtitles[index];
    if (!subtitle || cps === null || cps <= 0) {
      setSubtitleError("CPS must be a positive number.");
      return;
    }

    const chars = subtitleChars(subtitle);
    if (chars === 0) {
      setSubtitleError("CPS cannot be changed for empty subtitle text.");
      return;
    }
    updateSubtitleEndWithValidation(index, subtitle.startMs + Math.round((chars / cps) * 1000), "CPS");
  };

  const seekToSubtitle = (index: number) => {
    const subtitle = editableSubtitles[index];
    if (!subtitle) return;
    const targetMs = Math.max(0, transformTimestamp(subtitle.startMs, timingTransform));
    setPlaybackTime(targetMs / 1000);
    setCurrentMs(targetMs);
  };

  const focusSubtitleRow = (index: number) => {
    seekToSubtitle(index);
    setSelectedSubtitleIndexes(new Set([index]));
    setLastSelectedSubtitleIndex(index);
    requestAnimationFrame(() => {
      document.querySelector(`[data-subtitle-row="${index}"]`)?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });
  };

  const cycleCpsThreshold = (threshold: number) => {
    const matches = editableSubtitles
      .map((sub, index) => ({ index, cps: subtitleCps(sub) }))
      .filter((item) => item.cps > threshold)
      .map((item) => item.index);
    if (matches.length === 0) return;

    const sameThreshold = activeCpsThreshold === threshold;
    const nextCursor = sameThreshold ? (activeCpsCursor + 1) % matches.length : 0;
    setActiveCpsThreshold(threshold);
    setActiveCpsCursor(nextCursor);
    setActiveDurationThreshold(null);
    setActiveDurationCursor(-1);
    focusSubtitleRow(matches[nextCursor]);
  };

  const cycleDurationThreshold = (threshold: number) => {
    const matches = editableSubtitles
      .map((sub, index) => ({ index, durationMs: sub.endMs - sub.startMs }))
      .filter((item) => item.durationMs < threshold)
      .map((item) => item.index);
    if (matches.length === 0) return;

    const sameThreshold = activeDurationThreshold === threshold;
    const nextCursor = sameThreshold ? (activeDurationCursor + 1) % matches.length : 0;
    setActiveDurationThreshold(threshold);
    setActiveDurationCursor(nextCursor);
    setActiveCpsThreshold(null);
    setActiveCpsCursor(-1);
    focusSubtitleRow(matches[nextCursor]);
  };

  const selectSubtitleRow = (index: number, event: MouseEvent) => {
    seekToSubtitle(index);

    if (event.shiftKey && lastSelectedSubtitleIndex !== null) {
      const start = Math.min(lastSelectedSubtitleIndex, index);
      const end = Math.max(lastSelectedSubtitleIndex, index);
      setSelectedSubtitleIndexes(new Set(Array.from({ length: end - start + 1 }, (_, i) => start + i)));
      return;
    }

    if (event.metaKey || event.ctrlKey) {
      setSelectedSubtitleIndexes((prev) => {
        const next = new Set(prev);
        if (next.has(index)) next.delete(index);
        else next.add(index);
        return next;
      });
      setLastSelectedSubtitleIndex(index);
      return;
    }

    setSelectedSubtitleIndexes(new Set([index]));
    setLastSelectedSubtitleIndex(index);
  };

  const mergeSelectedSubtitles = () => {
    if (!subtitleFile || !canMergeSelectedRows) {
      setSubtitleError("Select two or more adjacent subtitle rows to merge.");
      return;
    }

    const firstIndex = selectedIndexes[0];
    const lastIndex = selectedIndexes[selectedIndexes.length - 1];
    const selected = subtitleFile.subtitles.slice(firstIndex, lastIndex + 1);
    const merged: Subtitle = {
      ...selected[0],
      endMs: selected[selected.length - 1].endMs,
      lines: [selected.map((sub) => sub.lines.join(" ").trim()).filter(Boolean).join(" ")],
    };

    const subtitles = [
      ...subtitleFile.subtitles.slice(0, firstIndex),
      merged,
      ...subtitleFile.subtitles.slice(lastIndex + 1),
    ];
    const nextSubtitles = reindexSubtitles(subtitles);
    setUndoSubtitles(cloneSubtitles(subtitleFile.subtitles));
    setUndoLabel("Undo merge");
    setSubtitleFile({ ...subtitleFile, subtitles: nextSubtitles });
    setSyncPointA((prev) => ({ ...prev, line: Math.min(nextSubtitles.length, prev.line) }));
    setSyncPointB((prev) => ({ ...prev, line: Math.min(nextSubtitles.length, prev.line) }));
    setSelectedSubtitleIndexes(new Set([firstIndex]));
    setLastSelectedSubtitleIndex(firstIndex);
    setSubtitleError("");
  };

  const undoLastSubtitleEdit = () => {
    if (!subtitleFile || !undoSubtitles) return;
    setSubtitleFile({ ...subtitleFile, subtitles: cloneSubtitles(undoSubtitles) });
    setUndoSubtitles(null);
    setUndoLabel("Undo");
    setSelectedSubtitleIndexes(new Set());
    setLastSelectedSubtitleIndex(null);
    setSubtitleError("");
  };

  const smartBalanceSelectedSubtitle = () => {
    if (!subtitleFile) return;
    const index = selectedIndexes[0] ?? activeSubtitleIndex;
    if (index < 0) {
      setSubtitleError("Select a subtitle row to balance.");
      return;
    }

    const subtitle = subtitleFile.subtitles[index];
    const text = subtitle.lines.join(" ").replace(/\s+/g, " ").trim();
    if (!text) return;

    updateSubtitleAt(index, { lines: splitIntoBalancedLines(text) });
    focusSubtitleRow(index);
    setSubtitleError("");
  };

  const splitSelectedSubtitle = () => {
    if (!subtitleFile) return;
    const index = selectedIndexes[0] ?? activeSubtitleIndex;
    if (index < 0) {
      setSubtitleError("Select a subtitle row to split.");
      return;
    }

    const subtitle = subtitleFile.subtitles[index];
    const groups = groupLinesForSplit(subtitle.lines);
    if (groups.length <= 1) return;

    const splitRows = splitSubtitleByLineGroups(subtitle, groups);
    const nextSubtitles = reindexSubtitles([
      ...subtitleFile.subtitles.slice(0, index),
      ...splitRows,
      ...subtitleFile.subtitles.slice(index + 1),
    ]);
    setUndoSubtitles(cloneSubtitles(subtitleFile.subtitles));
    setUndoLabel("Undo split");
    setSubtitleFile({ ...subtitleFile, subtitles: nextSubtitles });
    setSyncPointA((prev) => ({ ...prev, line: Math.min(nextSubtitles.length, prev.line) }));
    setSyncPointB((prev) => ({ ...prev, line: Math.min(nextSubtitles.length, prev.line) }));
    setSelectedSubtitleIndexes(new Set(splitRows.map((_, i) => index + i)));
    setLastSelectedSubtitleIndex(index);
    setSubtitleError("");
    requestAnimationFrame(() => {
      document.querySelector(`[data-subtitle-row="${index}"]`)?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });
  };

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      if (matchesShortcut(event, SHORTCUTS.mergeSelected)) {
        event.preventDefault();
        mergeSelectedSubtitles();
      }
      if (matchesShortcut(event, SHORTCUTS.splitSelected)) {
        event.preventDefault();
        splitSelectedSubtitle();
      }
      if (matchesShortcut(event, SHORTCUTS.smartBalance)) {
        event.preventDefault();
        smartBalanceSelectedSubtitle();
      }
    };

    document.addEventListener("keydown", handleShortcut);
    return () => document.removeEventListener("keydown", handleShortcut);
  });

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

    const transformed = transformSubtitles(cloneSubtitles(subtitleFile.subtitles), timingTransform);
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

  const hasSelectedSubtitle = Boolean(selectedEditorSubtitle);
  const selectedStartValue = selectedEditorSubtitle ? formatTimestamp(selectedEditorSubtitle.startMs) : formatTimestamp(0);
  const selectedEndValue = selectedEditorSubtitle ? formatTimestamp(selectedEditorSubtitle.endMs) : formatTimestamp(0);
  const selectedDurationValue = selectedEditorSubtitle
    ? ((selectedEditorSubtitle.endMs - selectedEditorSubtitle.startMs) / 1000).toFixed(2)
    : "0.00";
  const selectedCpsValue = selectedEditorSubtitle ? subtitleCps(selectedEditorSubtitle).toFixed(1) : "0.0";
  const selectedTextValue = selectedEditorSubtitle ? selectedEditorSubtitle.lines.join("\n") : "";
  const selectedCharacterCount = selectedEditorSubtitle ? subtitleChars(selectedEditorSubtitle) : 0;
  const subtitleGrid = subtitleFile ? (
    <section class="sync-subtitle-grid" aria-label="Subtitle lines">
      <div class="sync-grid-header">
        <div>
          <strong>Subtitle lines</strong>
          <span>
            {editableSubtitles.length} lines
            {selectedIndexes.length > 0 ? ` / ${selectedIndexes.length} selected` : ""}
          </span>
        </div>
        <div class="sync-grid-shortcuts">
          <span>Merge <kbd>{formatShortcut(SHORTCUTS.mergeSelected)}</kbd></span>
          <span>Split <kbd>{formatShortcut(SHORTCUTS.splitSelected)}</kbd></span>
          <span>Balance <kbd>{formatShortcut(SHORTCUTS.smartBalance)}</kbd></span>
          <button
            type="button"
            disabled={!undoSubtitles}
            onClick={undoLastSubtitleEdit}
          >
            {undoLabel}
          </button>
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
            {editableSubtitles.map((subtitle, index) => {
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
                  onClick={(e) => selectSubtitleRow(index, e)}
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
                    if (startMs !== null) updateSubtitleStartWithValidation(selectedEditorIndex, startMs);
                  }}
                />
                <span class="sync-time-stepper-buttons" aria-hidden={!hasSelectedSubtitle}>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!hasSelectedSubtitle}
                    aria-label="Increase Show by 100 milliseconds"
                    onClick={() => stepSubtitleStart(selectedEditorIndex, TIMESTAMP_STEP_MS)}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!hasSelectedSubtitle}
                    aria-label="Decrease Show by 100 milliseconds"
                    onClick={() => stepSubtitleStart(selectedEditorIndex, -TIMESTAMP_STEP_MS)}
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
                  updateSubtitleDuration(selectedEditorIndex, parseDecimalInput((e.currentTarget as HTMLInputElement).value));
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
                    if (endMs !== null) updateSubtitleEndWithValidation(selectedEditorIndex, endMs, "Hide");
                  }}
                />
                <span class="sync-time-stepper-buttons" aria-hidden={!hasSelectedSubtitle}>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!hasSelectedSubtitle}
                    aria-label="Increase Hide by 100 milliseconds"
                    onClick={() => stepSubtitleEnd(selectedEditorIndex, TIMESTAMP_STEP_MS)}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!hasSelectedSubtitle}
                    aria-label="Decrease Hide by 100 milliseconds"
                    onClick={() => stepSubtitleEnd(selectedEditorIndex, -TIMESTAMP_STEP_MS)}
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
                  updateSubtitleCps(selectedEditorIndex, parseDecimalInput((e.currentTarget as HTMLInputElement).value));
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
                updateSubtitleAt(selectedEditorIndex, { lines });
              }}
            />
          </label>
        </div>
      </div>
    </section>
  ) : (
    <section class="sync-subtitle-grid sync-subtitle-grid-empty" aria-label="Subtitle lines">
      <strong>Subtitle lines</strong>
      <span>Load an .srt file to show the editable subtitle grid here.</span>
    </section>
  );

  return (
    <section class="sync-workspace">
      <div class="sync-top-row">
        <div class="sync-media-column">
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
                onInput={(e) => seekToMs(parseInt((e.target as HTMLInputElement).value || "0"))}
              />
            </label>
            <div class="sync-transport-adjusters">
              <button type="button" disabled={!mediaReady} onClick={() => seekBy(-100)}>-100ms</button>
              <button type="button" disabled={!mediaReady} onClick={() => seekBy(100)}>+100ms</button>
              <button type="button" disabled={!mediaReady} onClick={() => seekBy(-1000)}>-1s</button>
              <button type="button" disabled={!mediaReady} onClick={() => seekBy(1000)}>+1s</button>
            </div>
          </div>

          {subtitleGrid}
        </div>

        <aside class="sync-side-panels">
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
                    setSelectedSubtitleIndexes(new Set());
                    setLastSelectedSubtitleIndex(null);
                    setUndoSubtitles(null);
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

          <div class="sync-actions">
            <button
              class="btn-secondary"
              type="button"
              disabled={!canDownload}
              onClick={downloadSyncedSubtitle}
            >
              Download {offsetMs !== 0 || Math.abs(timingScale - 1) > 0.000001 ? formatOffset(offsetMs) : "Edited SRT"}
            </button>
          </div>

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
                    setSyncMode("offset");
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
                    setSyncMode("two-point");
                  }}
                >
                  Two point
                </button>
              </div>
            </summary>
            <div class="sync-panel-body">
              <div class="sync-point-row">
                <label class="sync-stat sync-line-input">
                  <span>Point A subtitle</span>
                  <select
                    value={syncPointA.line}
                    onChange={(e) => updateSyncPointLine("a", parseInt((e.target as HTMLSelectElement).value || "1"))}
                  >
                    {editableSubtitles.map((subtitle, index) => (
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
                    Seek
                  </button>
                  <button
                    class="btn-secondary"
                    type="button"
                    disabled={!mediaReady || !pointASubtitle}
                    onClick={() => captureSyncPoint("a")}
                  >
                    Use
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
                      {editableSubtitles.map((subtitle, index) => (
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
                      Seek
                    </button>
                    <button
                      class="btn-secondary"
                      type="button"
                      disabled={!mediaReady || !pointBSubtitle}
                      onClick={() => captureSyncPoint("b")}
                    >
                      Use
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
                  {syncMode === "two-point" ? "Apply Two Point" : "Apply Offset"}
                </button>
              </div>
            </div>
          </details>

          <details class="sync-panel sync-controls" open>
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

          <details class="sync-panel sync-info-panel" open>
            <summary>Info</summary>
            <div class="sync-panel-body">
              <div class="sync-info-list">
                <div class="sync-info-row">
                  <span>Max CPS</span>
                  <button
                    type="button"
                    disabled={subtitleInfo.maxCps.line <= 0}
                    onClick={() => focusSubtitleRow(subtitleInfo.maxCps.line - 1)}
                  >
                    {formatInfoCps(subtitleInfo.maxCps.value)} <em>line {subtitleInfo.maxCps.line}</em>
                  </button>
                </div>
                <div class="sync-info-row">
                  <span>Max line length</span>
                  <button
                    type="button"
                    disabled={subtitleInfo.maxLineLength.line <= 0}
                    onClick={() => focusSubtitleRow(subtitleInfo.maxLineLength.line - 1)}
                  >
                    {subtitleInfo.maxLineLength.value} <em>line {subtitleInfo.maxLineLength.line}</em>
                  </button>
                </div>
                <div class="sync-info-row">
                  <span>Max duration</span>
                  <button
                    type="button"
                    disabled={subtitleInfo.maxDuration.line <= 0}
                    onClick={() => focusSubtitleRow(subtitleInfo.maxDuration.line - 1)}
                  >
                    {formatInfoDuration(subtitleInfo.maxDuration.value)} <em>line {subtitleInfo.maxDuration.line}</em>
                  </button>
                </div>
                <div class="sync-info-row">
                  <span>Min duration</span>
                  <button
                    type="button"
                    disabled={subtitleInfo.minDuration.line <= 0}
                    onClick={() => focusSubtitleRow(subtitleInfo.minDuration.line - 1)}
                  >
                    {formatInfoDuration(subtitleInfo.minDuration.value)} <em>line {subtitleInfo.minDuration.line}</em>
                  </button>
                </div>
                <div class="sync-info-row">
                  <span>&gt; 2 lines</span>
                  {subtitleInfo.moreThanTwoLines.value > 0 ? (
                    <button
                      type="button"
                      onClick={() => focusSubtitleRow(subtitleInfo.moreThanTwoLines.line - 1)}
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
                      onClick={() => cycleCpsThreshold(threshold)}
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
                      onClick={() => cycleDurationThreshold(threshold)}
                    >
                      &lt; {threshold} ms <b>{count}</b>
                    </button>
                  );
                })}
              </div>
            </div>
          </details>

          {debugLog.length > 0 && (
            <details class="sync-panel sync-debug-log">
              <summary>DEBUG LOG</summary>
              <div class="sync-panel-body">
                <pre>{debugLog.join("\n")}</pre>
              </div>
            </details>
          )}
        </aside>
      </div>

      {videoError && <p class="sync-error">{videoError}</p>}

      {subtitleError && <p class="sync-error">{subtitleError}</p>}

    </section>
  );
}
