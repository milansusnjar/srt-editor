import { useState } from "preact/hooks";
import { RefObject } from "preact";
import { Subtitle } from "../../types";
import type { AudioPrepStage, PlaybackMode } from "../../utils/videoPrepTypes";

interface MediaStageProps {
  videoRef: RefObject<HTMLVideoElement>;
  audioRef: RefObject<HTMLAudioElement>;
  videoInputRef: RefObject<HTMLInputElement>;
  videoUrl: string | null;
  audioUrl: string | null;
  playbackMode: PlaybackMode;
  videoName: string;
  videoPrepared: boolean;
  audioPrepStage: AudioPrepStage;
  fullAudioBusy: boolean;
  videoBusy: boolean;
  mediaReady: boolean;
  hasVisibleVideo: boolean;
  videoPrepProgress: number;
  videoPrepMessage: string;
  activeSubtitle: Subtitle | null;
  enlarged: boolean;
  onToggleEnlarged: () => void;
  onLoadVideoFile: (file: File) => void;
  onTimeUpdate: () => void;
  onLoadedMetadata: () => void;
  onPlayingChange: (playing: boolean) => void;
  onVideoElementError: () => void;
  onAudioElementError: () => void;
}

export function MediaStage({
  videoRef,
  audioRef,
  videoInputRef,
  videoUrl,
  audioUrl,
  playbackMode,
  videoName,
  videoPrepared,
  audioPrepStage,
  fullAudioBusy,
  videoBusy,
  mediaReady,
  hasVisibleVideo,
  videoPrepProgress,
  videoPrepMessage,
  activeSubtitle,
  enlarged,
  onToggleEnlarged,
  onLoadVideoFile,
  onTimeUpdate,
  onLoadedMetadata,
  onPlayingChange,
  onVideoElementError,
  onAudioElementError,
}: MediaStageProps) {
  const [videoDragover, setVideoDragover] = useState(false);
  const isEmpty = !videoUrl && !audioUrl && !videoBusy;

  return (
    <>
    {enlarged && <div class="sync-video-backdrop" onClick={onToggleEnlarged} />}
    <div
      class={`sync-video-stage${mediaReady || hasVisibleVideo ? " has-video" : ""}${playbackMode === "audio" ? " audio-only" : ""}${videoBusy ? " is-preparing" : ""}${videoDragover ? " dragover" : ""}${enlarged ? " is-enlarged" : ""}`}
      role={isEmpty ? "button" : undefined}
      tabIndex={isEmpty ? 0 : undefined}
      onClick={() => {
        if (isEmpty) videoInputRef.current?.click();
      }}
      onKeyDown={(e) => {
        if (isEmpty && (e.key === "Enter" || e.key === " ")) {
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
        if (file) onLoadVideoFile(file);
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
                onTimeUpdate={onTimeUpdate}
                onSeeked={onTimeUpdate}
                onLoadedMetadata={onLoadedMetadata}
                onPlay={() => onPlayingChange(true)}
                onPause={() => onPlayingChange(false)}
                onEnded={() => onPlayingChange(false)}
                onError={onAudioElementError}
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
                onTimeUpdate={onTimeUpdate}
                onSeeked={onTimeUpdate}
                onLoadedMetadata={onLoadedMetadata}
                onPlay={() => onPlayingChange(true)}
                onPause={() => onPlayingChange(false)}
                onEnded={() => onPlayingChange(false)}
                onError={onVideoElementError}
              />
              {playbackMode === "dual" && (
                <audio
                  ref={audioRef}
                  src={audioUrl ?? undefined}
                  preload="metadata"
                  class="sync-hidden-audio"
                  onTimeUpdate={onTimeUpdate}
                  onSeeked={onTimeUpdate}
                  onLoadedMetadata={onLoadedMetadata}
                  onError={onAudioElementError}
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
          {hasVisibleVideo && (
            <button
              class="sync-replace-video sync-enlarge-video"
              type="button"
              title={enlarged ? "Back to the small player (Esc)" : "Enlarge the player"}
              onClick={(e) => {
                e.stopPropagation();
                onToggleEnlarged();
              }}
            >
              {enlarged ? "Shrink" : "Enlarge"}
            </button>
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
          if (file) onLoadVideoFile(file);
          if (videoInputRef.current) videoInputRef.current.value = "";
        }}
      />
    </div>
    </>
  );
}
