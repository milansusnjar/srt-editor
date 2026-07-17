import { useEffect, useMemo, useRef, useState } from "preact/hooks";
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
import { computeSubInfo } from "../utils/subInfo";
import {
  cloneSubtitles,
  groupLinesForSplit,
  reindexSubtitles,
  splitIntoBalancedLines,
  splitSubtitleByLineGroups,
  subtitleChars,
  subtitleCps,
  subtitlesEqual,
} from "../utils/subtitleEdit";
import { formatShortcut, isEditableTarget, isInteractiveTarget, isMacPlatform, matchesShortcut, ShortcutBinding } from "../utils/shortcuts";
import { computeAutoSync, AutoSyncResult } from "../utils/autoSync";
import { formatError } from "../utils/formatError";
import { useMediaPlayback } from "../hooks/useMediaPlayback";
import { useAudioAnalysis } from "../hooks/useAudioAnalysis";
import { Modal } from "./Modal";
import { MediaStage } from "./sync/MediaStage";
import { SubtitleGrid, SubtitleGridEmpty } from "./sync/SubtitleGrid";
import { Transport } from "./sync/Transport";
import { Waveform } from "./sync/Waveform";
import { SyncPointsPanel, SyncMode, SyncPoint } from "./sync/SyncPointsPanel";
import { FpsPanel, FPS_23976 } from "./sync/FpsPanel";
import { AutoSyncPanel, AutoSyncStatus } from "./sync/AutoSyncPanel";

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

const RAIL_OPEN_KEY = "srt-editor:syncRailOpen";
const WAVEFORM_OPEN_KEY = "srt-editor:syncWaveformOpen";

const SHORTCUTS = {
  showShortcuts: { id: "showShortcuts", key: "?", shift: true },
  mergeSelected: { id: "mergeSelected", key: "k", primary: true },
  splitSelected: { id: "splitSelected", key: "k", primary: true, shift: true },
  smartBalance: { id: "smartBalance", key: "e", primary: true },
  playPause: { id: "playPause", key: " " },
  seekBack: { id: "seekBack", key: "arrowleft" },
  seekForward: { id: "seekForward", key: "arrowright" },
  seekBackFine: { id: "seekBackFine", key: "arrowleft", shift: true },
  seekForwardFine: { id: "seekForwardFine", key: "arrowright", shift: true },
  prevSubtitle: { id: "prevSubtitle", key: "arrowup" },
  nextSubtitle: { id: "nextSubtitle", key: "arrowdown" },
  capturePointA: { id: "capturePointA", key: "a" },
  capturePointB: { id: "capturePointB", key: "b" },
} satisfies Record<string, ShortcutBinding>;

export function VideoSync() {
  const videoInputRef = useRef<HTMLInputElement>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const {
    videoRef,
    audioRef,
    videoUrl,
    audioUrl,
    playbackMode,
    sourceFile,
    videoName,
    videoPrepared,
    audioPrepStage,
    videoPrepProgress,
    videoPrepMessage,
    isPlaying,
    setIsPlaying,
    currentMs,
    setCurrentMs,
    durationMs,
    videoError,
    debugLog,
    mediaReady,
    videoBusy,
    fullAudioBusy,
    hasVisibleVideo,
    getMedia,
    loadVideoFile,
    clearVideo,
    togglePlayback,
    seekBy,
    seekToMs,
    setPlaybackTime,
    syncCurrentTime,
    handleLoadedMetadata,
    handleVideoElementError,
    handleAudioElementError,
  } = useMediaPlayback();

  const analysisReady = Boolean(sourceFile) && mediaReady && !videoBusy && !fullAudioBusy;
  const audioAnalysis = useAudioAnalysis(sourceFile, analysisReady, durationMs);
  const [autoSyncStatus, setAutoSyncStatus] = useState<AutoSyncStatus>("idle");
  const [autoSyncMessage, setAutoSyncMessage] = useState("");
  const [autoSyncResult, setAutoSyncResult] = useState<AutoSyncResult | null>(null);
  const [autoSyncError, setAutoSyncError] = useState("");
  const [showDebugLog, setShowDebugLog] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [videoEnlarged, setVideoEnlarged] = useState(false);
  const [videoMenuOpen, setVideoMenuOpen] = useState(false);
  const videoMenuRef = useRef<HTMLDivElement>(null);
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem(RAIL_OPEN_KEY) !== "0");
  const [waveformOpen, setWaveformOpen] = useState(() => localStorage.getItem(WAVEFORM_OPEN_KEY) !== "0");
  const [subtitleFile, setSubtitleFile] = useState<SrtFile | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [subtitleFps, setSubtitleFps] = useState(FPS_23976);
  const [videoFps, setVideoFps] = useState(FPS_23976);
  const [customScale, setCustomScale] = useState<number | null>(null);
  const [syncMode, setSyncMode] = useState<SyncMode>("offset");
  const [syncPointA, setSyncPointA] = useState<SyncPoint>({ line: 1, videoMs: null });
  const [syncPointB, setSyncPointB] = useState<SyncPoint>({ line: 1, videoMs: null });
  const [subtitleError, setSubtitleError] = useState("");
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
    localStorage.setItem(RAIL_OPEN_KEY, railOpen ? "1" : "0");
  }, [railOpen]);

  useEffect(() => {
    localStorage.setItem(WAVEFORM_OPEN_KEY, waveformOpen ? "1" : "0");
  }, [waveformOpen]);

  useEffect(() => {
    if (!videoMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!videoMenuRef.current?.contains(event.target as Node)) {
        setVideoMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [videoMenuOpen]);

  useEffect(() => {
    setAutoSyncStatus("idle");
    setAutoSyncResult(null);
    setAutoSyncError("");
  }, [subtitleFile?.name, sourceFile]);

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

  const setSubtitleFpsPreset = (fps: number) => {
    setSubtitleFps(fps);
    setCustomScale(null);
  };

  const setVideoFpsPreset = (fps: number) => {
    setVideoFps(fps);
    setCustomScale(null);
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

  const stepSelectedSubtitleRow = (delta: number) => {
    if (editableSubtitles.length === 0) return;
    const current = selectedEditorIndex >= 0 ? selectedEditorIndex : activeSubtitleIndex;
    const next = current < 0
      ? (delta > 0 ? 0 : editableSubtitles.length - 1)
      : Math.max(0, Math.min(editableSubtitles.length - 1, current + delta));
    focusSubtitleRow(next);
  };

  const handleShortcut = (event: KeyboardEvent) => {
    if (isEditableTarget(event.target)) return;
    if (event.key === "Escape" && videoEnlarged) {
      setVideoEnlarged(false);
      return;
    }
    if (matchesShortcut(event, SHORTCUTS.showShortcuts)) {
      event.preventDefault();
      setShowShortcuts((prev) => !prev);
    }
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
    if (matchesShortcut(event, SHORTCUTS.playPause) && !isInteractiveTarget(event.target)) {
      if (!mediaReady) return;
      event.preventDefault();
      togglePlayback();
    }
    if (matchesShortcut(event, SHORTCUTS.seekBack) || matchesShortcut(event, SHORTCUTS.seekBackFine)) {
      if (!mediaReady) return;
      event.preventDefault();
      seekBy(event.shiftKey ? -100 : -1000);
    }
    if (matchesShortcut(event, SHORTCUTS.seekForward) || matchesShortcut(event, SHORTCUTS.seekForwardFine)) {
      if (!mediaReady) return;
      event.preventDefault();
      seekBy(event.shiftKey ? 100 : 1000);
    }
    if (matchesShortcut(event, SHORTCUTS.prevSubtitle)) {
      event.preventDefault();
      stepSelectedSubtitleRow(-1);
    }
    if (matchesShortcut(event, SHORTCUTS.nextSubtitle)) {
      event.preventDefault();
      stepSelectedSubtitleRow(1);
    }
    if (matchesShortcut(event, SHORTCUTS.capturePointA)) {
      if (!mediaReady || !pointASubtitle) return;
      event.preventDefault();
      captureSyncPoint("a");
    }
    if (matchesShortcut(event, SHORTCUTS.capturePointB)) {
      if (!mediaReady || !pointBSubtitle || syncMode !== "two-point") return;
      event.preventDefault();
      captureSyncPoint("b");
    }
  };

  const shortcutHandlerRef = useRef(handleShortcut);
  shortcutHandlerRef.current = handleShortcut;

  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcutHandlerRef.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  const clearSubtitleFile = () => {
    setSubtitleFile(null);
    setSelectedSubtitleIndexes(new Set());
    setLastSelectedSubtitleIndex(null);
    setUndoSubtitles(null);
    setOffsetMs(0);
    setCustomScale(null);
    setSyncPointA({ line: 1, videoMs: null });
    setSyncPointB({ line: 1, videoMs: null });
  };

  const handleWorkspaceDrop = (event: DragEvent) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith(".srt")) {
      loadSubtitleFile(file);
    } else {
      loadVideoFile(file);
    }
  };

  const runAutoSync = async () => {
    if (!audioAnalysis.analysis || !subtitleFile) return;
    setAutoSyncStatus("running");
    setAutoSyncMessage("Detecting speech…");
    setAutoSyncError("");
    try {
      const result = await computeAutoSync(
        audioAnalysis.analysis,
        subtitleFile.subtitles,
        (progress) => setAutoSyncMessage(`${progress.message} (${progress.step}/${progress.totalSteps})`),
      );
      if (Math.abs(result.scale - 1) < 0.0005) {
        setCustomScale(null);
        setSubtitleFps(FPS_23976);
        setVideoFps(FPS_23976);
      } else if (result.fpsPair) {
        setCustomScale(null);
        setSubtitleFps(result.fpsPair.subtitleFps);
        setVideoFps(result.fpsPair.videoFps);
      } else {
        setCustomScale(result.scale);
      }
      setOffsetMs(result.offsetMs);
      setAutoSyncResult(result);
      setAutoSyncStatus("done");
      setSubtitleError("");
    } catch (error) {
      setAutoSyncStatus("error");
      setAutoSyncError(formatError(error, "Auto-sync failed."));
    }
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

  const shortcutLabels = {
    merge: formatShortcut(SHORTCUTS.mergeSelected),
    split: formatShortcut(SHORTCUTS.splitSelected),
    balance: formatShortcut(SHORTCUTS.smartBalance),
  };

  const subtitleGrid = subtitleFile ? (
    <SubtitleGrid
      subtitles={editableSubtitles}
      timingTransform={timingTransform}
      activeSubtitleIndex={activeSubtitleIndex}
      selectedSubtitleIndexes={selectedSubtitleIndexes}
      selectedCount={selectedIndexes.length}
      subtitleInfo={subtitleInfo}
      activeCpsThreshold={activeCpsThreshold}
      activeDurationThreshold={activeDurationThreshold}
      onFocusRow={focusSubtitleRow}
      onCycleCpsThreshold={cycleCpsThreshold}
      onCycleDurationThreshold={cycleDurationThreshold}
      shortcutLabels={shortcutLabels}
      undoLabel={undoLabel}
      canUndo={Boolean(undoSubtitles)}
      selectedEditorIndex={selectedEditorIndex}
      selectedEditorSubtitle={selectedEditorSubtitle}
      onSelectRow={selectSubtitleRow}
      onUndo={undoLastSubtitleEdit}
      onUpdateStart={updateSubtitleStartWithValidation}
      onUpdateEnd={(index, endMs) => updateSubtitleEndWithValidation(index, endMs, "Hide")}
      onStepStart={stepSubtitleStart}
      onStepEnd={stepSubtitleEnd}
      onUpdateDuration={updateSubtitleDuration}
      onUpdateCps={updateSubtitleCps}
      onUpdateLines={(index, lines) => updateSubtitleAt(index, { lines })}
    />
  ) : (
    <SubtitleGridEmpty />
  );

  return (
    <section
      class="sync-workspace"
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleWorkspaceDrop}
    >
      <div class="sync-file-bar">
        {videoName && (
          <div class="sync-file-pill sync-video-pill" ref={videoMenuRef} title={videoName}>
            <span class="file-icon" aria-hidden="true">🎬</span>
            <span class="file-name">{videoName}</span>
            <button
              class="file-menu-trigger"
              type="button"
              aria-label="Video options"
              aria-expanded={videoMenuOpen}
              onClick={() => setVideoMenuOpen((prev) => !prev)}
            >
              ▾
            </button>
            {videoMenuOpen && (
              <div class="sync-file-menu">
                <button
                  type="button"
                  onClick={() => {
                    setVideoMenuOpen(false);
                    videoInputRef.current?.click();
                  }}
                >
                  Replace video
                </button>
                <button
                  type="button"
                  class="is-destructive"
                  onClick={() => {
                    setVideoMenuOpen(false);
                    clearVideo();
                  }}
                >
                  Remove video
                </button>
              </div>
            )}
          </div>
        )}
        {subtitleFile ? (
          <div class="sync-file-pill" title={subtitleFile.name}>
            <button
              class="file-action-btn"
              title="Remove subtitle"
              onClick={clearSubtitleFile}
            >
              <CloseIcon />
            </button>
            <span class="file-name">{subtitleFile.name}</span>
            <span class={`encoding-tag ${encodingClass(subtitleFile.encoding)}`}>
              {encodingLabel(subtitleFile.encoding)}
            </span>
          </div>
        ) : (
          <button
            class="btn-secondary sync-file-load"
            type="button"
            onClick={() => subtitleInputRef.current?.click()}
          >
            Load .srt — or drop it anywhere
          </button>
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
        <div class="sync-file-bar-actions">
          <button
            class="btn-secondary"
            type="button"
            disabled={!canDownload}
            onClick={downloadSyncedSubtitle}
          >
            Download {offsetMs !== 0 || Math.abs(timingScale - 1) > 0.000001 ? formatOffset(offsetMs) : "Edited SRT"}
          </button>
          <button
            class="sync-debug-open"
            type="button"
            title="Keyboard shortcuts (?)"
            onClick={() => setShowShortcuts(true)}
          >
            Shortcuts
          </button>
          <button
            class="sync-debug-open"
            type="button"
            title="Show processing debug log"
            onClick={() => setShowDebugLog(true)}
          >
            Debug Log
          </button>
          <button
            class={`sync-debug-open${railOpen ? " sync-rail-toggle-active" : ""}`}
            type="button"
            title={railOpen ? "Hide sync tools" : "Show sync tools"}
            onClick={() => setRailOpen((prev) => !prev)}
          >
            {railOpen ? "⇥ Hide sync" : "⇤ Sync tools"}
          </button>
        </div>
      </div>

      <div class={`sync-body${railOpen ? "" : " rail-closed"}`}>
        <div class="sync-main">
          <div class="sync-video-row">
            <MediaStage
              videoRef={videoRef}
              audioRef={audioRef}
              videoInputRef={videoInputRef}
              videoUrl={videoUrl}
              audioUrl={audioUrl}
              playbackMode={playbackMode}
              videoPrepared={videoPrepared}
              audioPrepStage={audioPrepStage}
              fullAudioBusy={fullAudioBusy}
              videoBusy={videoBusy}
              mediaReady={mediaReady}
              hasVisibleVideo={hasVisibleVideo}
              videoPrepProgress={videoPrepProgress}
              videoPrepMessage={videoPrepMessage}
              activeSubtitle={activeSubtitle}
              enlarged={videoEnlarged}
              onToggleEnlarged={() => setVideoEnlarged((prev) => !prev)}
              onLoadVideoFile={loadVideoFile}
              onTimeUpdate={syncCurrentTime}
              onLoadedMetadata={handleLoadedMetadata}
              onPlayingChange={setIsPlaying}
              onVideoElementError={handleVideoElementError}
              onAudioElementError={handleAudioElementError}
            />
          </div>

          {waveformOpen && (
            <Waveform
              analysis={audioAnalysis.analysis}
              status={audioAnalysis.status}
              progress={audioAnalysis.progress}
              error={audioAnalysis.error}
              currentMs={currentMs}
              durationMs={durationMs}
              subtitles={editableSubtitles}
              timingTransform={timingTransform}
              activeSubtitleIndex={activeSubtitleIndex}
              selectedSubtitleIndexes={selectedSubtitleIndexes}
              onSeekToMs={seekToMs}
              onSelectSubtitle={focusSubtitleRow}
            />
          )}

          <Transport
            isPlaying={isPlaying}
            currentMs={currentMs}
            mediaReady={mediaReady}
            waveformOpen={waveformOpen}
            onTogglePlayback={togglePlayback}
            onSeekBy={seekBy}
            onToggleWaveform={() => setWaveformOpen((prev) => !prev)}
          />

          {subtitleGrid}
        </div>

        <aside class="sync-rail">
          <div class="sync-rail-inner">
            <div class="sync-rail-header">
              <span class="sync-rail-label">Sync tools</span>
              <button class="sync-rail-hide" type="button" onClick={() => setRailOpen(false)}>
                Hide ⇥
              </button>
            </div>

            <AutoSyncPanel
              analysisStatus={audioAnalysis.status}
              analysisProgress={audioAnalysis.progress}
              hasSubtitles={Boolean(subtitleFile)}
              status={autoSyncStatus}
              message={autoSyncMessage}
              result={autoSyncResult}
              error={autoSyncError}
              onRun={() => void runAutoSync()}
            />

            <SyncPointsPanel
              syncMode={syncMode}
              syncPointA={syncPointA}
              syncPointB={syncPointB}
              pointASubtitle={pointASubtitle}
              pointBSubtitle={pointBSubtitle}
              subtitles={editableSubtitles}
              mediaReady={mediaReady}
              onSyncMode={setSyncMode}
              onLineChange={updateSyncPointLine}
              onSeekToLine={seekToSyncPointLine}
              onCapture={captureSyncPoint}
              onApply={applySync}
            />

            <FpsPanel
              subtitleFps={subtitleFps}
              videoFps={videoFps}
              customScale={customScale}
              onSubtitleFps={setSubtitleFpsPreset}
              onVideoFps={setVideoFpsPreset}
              onResetScale={() => setCustomScale(null)}
            />
          </div>
        </aside>

        {!railOpen && (
          <button
            class="sync-rail-edge-tab"
            type="button"
            title="Show sync tools"
            onClick={() => setRailOpen(true)}
          >
            ◂ SYNC
          </button>
        )}
      </div>

      {videoError && <p class="sync-error">{videoError}</p>}

      {subtitleError && <p class="sync-error">{subtitleError}</p>}

      {showShortcuts && (
        <Modal title="Keyboard Shortcuts" onClose={() => setShowShortcuts(false)}>
          <div class="sync-shortcuts-sheet">
            <section>
              <h4>Playback</h4>
              <ul>
                <li><kbd>{formatShortcut(SHORTCUTS.playPause)}</kbd> Play / pause</li>
                <li><kbd>{formatShortcut(SHORTCUTS.seekBack)}</kbd> / <kbd>{formatShortcut(SHORTCUTS.seekForward)}</kbd> Seek ±1s</li>
                <li><kbd>{formatShortcut(SHORTCUTS.seekBackFine)}</kbd> / <kbd>{formatShortcut(SHORTCUTS.seekForwardFine)}</kbd> Seek ±100ms</li>
                <li><kbd>Esc</kbd> Shrink the enlarged player</li>
              </ul>
            </section>
            <section>
              <h4>Navigation</h4>
              <ul>
                <li><kbd>{formatShortcut(SHORTCUTS.prevSubtitle)}</kbd> / <kbd>{formatShortcut(SHORTCUTS.nextSubtitle)}</kbd> Previous / next subtitle line</li>
                <li>Click the waveform to seek; drag to scrub</li>
                <li>Click a cue block on the waveform to select its line</li>
              </ul>
            </section>
            <section>
              <h4>Sync</h4>
              <ul>
                <li><kbd>{formatShortcut(SHORTCUTS.capturePointA)}</kbd> Capture video time for Point A</li>
                <li><kbd>{formatShortcut(SHORTCUTS.capturePointB)}</kbd> Capture video time for Point B (two-point mode)</li>
              </ul>
            </section>
            <section>
              <h4>Editing</h4>
              <ul>
                <li><kbd>{formatShortcut(SHORTCUTS.mergeSelected)}</kbd> Merge selected rows</li>
                <li><kbd>{formatShortcut(SHORTCUTS.splitSelected)}</kbd> Split the selected row</li>
                <li><kbd>{formatShortcut(SHORTCUTS.smartBalance)}</kbd> Balance line lengths</li>
                <li><kbd>Shift</kbd>+click range-selects rows; <kbd>{isMacPlatform() ? "⌘" : "Ctrl"}</kbd>+click toggles a row</li>
              </ul>
            </section>
          </div>
        </Modal>
      )}

      {showDebugLog && (
        <Modal title="Debug Log" onClose={() => setShowDebugLog(false)}>
          <pre class="sync-debug-modal">{debugLog.join("\n") || "No log entries yet."}</pre>
        </Modal>
      )}
    </section>
  );
}
