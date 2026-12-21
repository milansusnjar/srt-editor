import { useEffect, useRef, useState } from "preact/hooks";
import { DecodedAudioPlayer } from "../utils/decodedAudioPlayer";
import { formatError } from "../utils/formatError";
import { MediaAudio, openMediaAudio } from "../utils/mediaAudio";

/**
 * native: the video element plays picture and sound.
 * decoded: the video element plays the picture, the app decodes the sound.
 * audio: the picture is unsupported, only the decoded sound plays.
 */
export type PlaybackMode = "native" | "decoded" | "audio";

const MAX_DEBUG_LOG_LINES = 500;
const AUDIO_CLOCK_TICK_MS = 100;

/** Owns the video element, the decoded-audio player and the playback/seek state. */
export function useMediaPlayback() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<DecodedAudioPlayer | null>(null);
  const loadIdRef = useRef(0);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>("native");
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [audio, setAudio] = useState<MediaAudio | null>(null);
  const [mediaReady, setMediaReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [videoError, setVideoError] = useState("");
  const [debugLog, setDebugLog] = useState<string[]>([]);

  const addDebugLog = (message: string) => {
    const time = new Date().toLocaleTimeString();
    setDebugLog((lines) => [...lines, `[${time}] ${message}`].slice(-MAX_DEBUG_LOG_LINES));
  };

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  useEffect(() => {
    if (!audio) return;
    if (audio.track) {
      playerRef.current = new DecodedAudioPlayer(audio.track, (error) => {
        const message = formatError(error, "unknown error");
        addDebugLog(`audio playback failed: ${message}`);
        setVideoError(`The audio track could not be decoded: ${message}`);
      });
    }
    return () => {
      playerRef.current?.dispose();
      playerRef.current = null;
      audio.input.dispose();
    };
  }, [audio]);

  useEffect(() => {
    if (playbackMode !== "audio" || !isPlaying) return;
    const timer = setInterval(() => {
      const ms = Math.round((playerRef.current?.currentTime ?? 0) * 1000);
      if (durationMs > 0 && ms >= durationMs) {
        playerRef.current?.stop();
        setIsPlaying(false);
      }
      setCurrentMs(durationMs > 0 ? Math.min(ms, durationMs) : ms);
    }, AUDIO_CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [playbackMode, isPlaying, durationMs]);

  const resetMedia = () => {
    loadIdRef.current += 1;
    playerRef.current?.stop();
    setVideoUrl(null);
    setPlaybackMode("native");
    setSourceFile(null);
    setAudio(null);
    setMediaReady(false);
    setIsPlaying(false);
    setCurrentMs(0);
    setDurationMs(0);
    setVideoError("");
  };

  const loadVideoFile = async (file: File) => {
    resetMedia();
    const loadId = loadIdRef.current;
    setSourceFile(file);
    setDebugLog([]);
    addDebugLog(`selected: ${file.name} (${Math.round(file.size / 1024 / 1024)} MB)`);

    let opened: MediaAudio | null = null;
    try {
      opened = await openMediaAudio(file);
    } catch (error) {
      // the video element may still play containers the demuxer does not know
      addDebugLog(`could not read tracks: ${formatError(error, "unknown error")}`);
    }
    if (loadId !== loadIdRef.current) {
      opened?.input.dispose();
      return;
    }

    if (opened) addDebugLog(opened.description);
    const mode = opened && !opened.native ? "decoded" : "native";
    addDebugLog(`playback mode: ${mode}`);
    if (opened && !opened.native && !opened.track) {
      setVideoError(`This file's sound cannot be played in the browser (${opened.description}).`);
    }
    setAudio(opened);
    setPlaybackMode(mode);
    setVideoUrl(URL.createObjectURL(file));
  };

  const fallbackToAudio = async (reason: string) => {
    addDebugLog(`picture unavailable: ${reason}`);
    const track = audio?.track;
    if (!track) {
      setVideoError("This browser could not play the selected video file.");
      return;
    }
    const loadId = loadIdRef.current;
    const seconds = await track.computeDuration();
    if (loadId !== loadIdRef.current) return;
    setVideoUrl(null);
    setPlaybackMode("audio");
    setDurationMs(Math.round(seconds * 1000));
    setMediaReady(true);
    setVideoError("This browser cannot show the picture of this video, so only the sound is available.");
  };

  const syncCurrentTime = () => {
    const video = videoRef.current;
    if (!video) return;
    setCurrentMs(Math.round(video.currentTime * 1000));
  };

  const startFollowingVideo = () => {
    const video = videoRef.current;
    if (playbackMode !== "decoded" || !video || video.paused || video.seeking) return;
    playerRef.current?.start(video.currentTime, () => video.currentTime);
  };

  const stopDecodedAudio = () => {
    if (playbackMode === "decoded") playerRef.current?.stop();
  };

  const videoHandlers = {
    onTimeUpdate: syncCurrentTime,
    onLoadedMetadata: () => {
      const video = videoRef.current;
      if (!video) return;
      if (video.videoWidth === 0) {
        void fallbackToAudio("unsupported video codec");
        return;
      }
      setDurationMs(Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0);
      setMediaReady(true);
      syncCurrentTime();
    },
    onPlay: () => setIsPlaying(true),
    onPlaying: startFollowingVideo,
    onWaiting: stopDecodedAudio,
    onSeeking: stopDecodedAudio,
    onSeeked: () => {
      syncCurrentTime();
      startFollowingVideo();
    },
    onPause: () => {
      setIsPlaying(false);
      stopDecodedAudio();
    },
    onEnded: () => {
      setIsPlaying(false);
      stopDecodedAudio();
    },
    onError: () => {
      if (videoRef.current?.error) void fallbackToAudio(videoRef.current.error.message || "playback error");
    },
  };

  const getCurrentSeconds = (): number => {
    if (playbackMode !== "audio") return videoRef.current?.currentTime ?? currentMs / 1000;
    return isPlaying ? playerRef.current?.currentTime ?? currentMs / 1000 : currentMs / 1000;
  };

  const seekToMs = (ms: number) => {
    const target = Math.max(0, Math.min(durationMs > 0 ? durationMs : Infinity, Math.round(ms)));
    setCurrentMs(target);
    if (playbackMode === "audio") {
      if (isPlaying) playerRef.current?.start(target / 1000);
    } else if (videoRef.current) {
      videoRef.current.currentTime = target / 1000;
    }
  };

  const seekBy = (deltaMs: number) => seekToMs(getCurrentSeconds() * 1000 + deltaMs);

  const togglePlayback = () => {
    if (playbackMode === "audio") {
      const player = playerRef.current;
      if (!player) return;
      if (isPlaying) {
        setCurrentMs(Math.round(player.currentTime * 1000));
        player.stop();
      } else {
        const atEnd = durationMs > 0 && currentMs >= durationMs;
        player.start(atEnd ? 0 : currentMs / 1000);
      }
      setIsPlaying(!isPlaying);
      return;
    }

    const video = videoRef.current;
    if (!video) return;
    if (!video.paused) {
      video.pause();
      return;
    }
    video.play().catch((error) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setVideoError("This browser could not start playback for the selected video.");
    });
  };

  return {
    videoRef,
    videoUrl,
    videoHandlers,
    playbackMode,
    sourceFile,
    audio,
    mediaReady,
    isPlaying,
    currentMs,
    durationMs,
    videoError,
    debugLog,
    loadVideoFile,
    clearVideo: resetMedia,
    togglePlayback,
    seekBy,
    seekToMs,
    getCurrentSeconds,
  };
}
