import { useEffect, useRef, useState } from "preact/hooks";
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
import type {
  AudioPrepStage,
  PlaybackMode,
  PreparedPlayback,
  PrepDebugEvent,
  VideoLoadPhase,
} from "../utils/videoPrepTypes";

const FFMPEG_TERMINATE_SETTLE_MS = 600;
const MAX_DEBUG_LOG_LINES = 4000;
const AUDIO_SYNC_DRIFT_TOLERANCE_SECONDS = 0.12;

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

/**
 * Owns the media elements, playback/seek state, and the whole video/audio
 * preparation flow (probe → cache → native / ffmpeg prep → background full
 * audio for large files).
 */
export function useMediaPlayback() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoLoadIdRef = useRef(0);
  const videoPrepAbortRef = useRef<AbortController | null>(null);
  const cacheIndexRef = useRef<Map<string, { blobSize: number; mode: PlaybackMode; createdAt: number }> | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>("video");
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [videoName, setVideoName] = useState("");
  const [videoPrepared, setVideoPrepared] = useState(false);
  const [audioPrepStage, setAudioPrepStage] = useState<AudioPrepStage>("none");
  const [videoLoadPhase, setVideoLoadPhase] = useState<VideoLoadPhase>("idle");
  const [videoPrepProgress, setVideoPrepProgress] = useState(0);
  const [videoPrepMessage, setVideoPrepMessage] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [videoError, setVideoError] = useState("");
  const [debugLog, setDebugLog] = useState<string[]>([]);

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

  const applyPreparedPlayback = (playback: PreparedPlayback, file: File, prepared: boolean) => {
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
    setVideoUrl(null);
    setAudioUrl(null);
    setPlaybackMode("video");
    setSourceFile(file);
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
          // when the index says the entry exists, a large blob read can
          // legitimately take a while — don't fall through to a full re-prep
          const cached = await withTimeout(getCachedPreparedVideo(file), cacheEntry ? 15000 : 1500);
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

            try {
              await putCachedPreparedVideo(file, fullAudio);
              cacheIndexRef.current = new Map(cacheIndexRef.current ?? []);
              cacheIndexRef.current.set(preparedVideoCacheKey(file), {
                blobSize: fullAudio.blob.size,
                mode: fullAudio.mode,
                createdAt: Date.now(),
              });
            } catch (cacheError) {
              addDebugLog(`cache write failed: ${formatError(cacheError, "unknown")} — continuing without cache`);
            }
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

        try {
          await putCachedPreparedVideo(file, prepared);
          cacheIndexRef.current = new Map(cacheIndexRef.current ?? []);
          cacheIndexRef.current.set(preparedVideoCacheKey(file), {
            blobSize: prepared.blob.size,
            mode: prepared.mode,
            createdAt: Date.now(),
          });
          addDebugLog("cache write done");
        } catch (cacheError) {
          addDebugLog(`cache write failed: ${formatError(cacheError, "unknown")} — continuing without cache`);
        }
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

  const clearVideo = () => {
    videoLoadIdRef.current += 1;
    videoPrepAbortRef.current?.abort();
    cancelActiveVideoPrep();
    stopCurrentMedia();
    setVideoUrl((currentVideoUrl) => {
      if (currentVideoUrl) URL.revokeObjectURL(currentVideoUrl);
      return null;
    });
    setAudioUrl((currentAudioUrl) => {
      if (currentAudioUrl) URL.revokeObjectURL(currentAudioUrl);
      return null;
    });
    setPlaybackMode("video");
    setSourceFile(null);
    setVideoName("");
    setVideoPrepared(false);
    setAudioPrepStage("none");
    setVideoLoadPhase("idle");
    setVideoPrepProgress(0);
    setVideoPrepMessage("");
    setCurrentMs(0);
    setDurationMs(0);
    setVideoError("");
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

  const handleVideoElementError = () => {
    if (playbackMode === "dual" && audioUrl) {
      fallbackToAudioOnly();
      return;
    }
    if (videoPrepared) {
      setVideoError("Prepared video could not be played in this browser.");
    } else {
      setVideoError("This browser could not play the selected video file.");
    }
  };

  const handleAudioElementError = () => {
    setVideoError("Prepared audio could not be played in this browser.");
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

  const seekBy = (deltaMs: number) => {
    const media = getMedia();
    if (!media) return;
    const mediaDurationMs = Number.isFinite(media.duration) ? media.duration * 1000 : Infinity;
    const nextMs = Math.max(0, Math.min(mediaDurationMs, Math.round(media.currentTime * 1000) + deltaMs));
    setPlaybackTime(nextMs / 1000);
    setCurrentMs(nextMs);
  };

  const seekToMs = (nextMs: number) => {
    const duration = durationMs > 0 ? durationMs : Infinity;
    const clampedMs = Math.max(0, Math.min(duration, nextMs));
    setPlaybackTime(clampedMs / 1000);
    setCurrentMs(clampedMs);
  };

  return {
    videoRef,
    audioRef,
    videoUrl,
    audioUrl,
    playbackMode,
    sourceFile,
    videoName,
    videoPrepared,
    audioPrepStage,
    videoLoadPhase,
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
  };
}
