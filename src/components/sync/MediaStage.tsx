import { useState } from "preact/hooks";
import { ComponentProps, JSX, RefObject } from "preact";
import { Subtitle } from "../../types";
import type { PlaybackMode } from "../../hooks/useMediaPlayback";

type FormatTag = "b" | "i" | "u";

interface FormatFrame {
  tag: FormatTag | null;
  children: (string | JSX.Element)[];
}

const FORMAT_TAG_RE = /<\/?(b|i|u|font)(?:\s[^>]*)?\s*>|\{(\/)?\s*(b|i|u)\s*\}/gi;

function wrapFormatFrame(frame: FormatFrame, key: string): JSX.Element {
  if (frame.tag === "b") return <strong key={key}>{frame.children}</strong>;
  if (frame.tag === "u") return <u key={key}>{frame.children}</u>;
  return <em key={key}>{frame.children}</em>;
}

/**
 * Renders <b>/<i>/<u> and {b}/{i}/{u} as real formatting; <font> tags are
 * dropped (no color for now). A tag left unclosed on one line of a cue keeps
 * applying to the following lines, matching how real subtitle renderers treat
 * a multi-line cue as one formatting scope.
 */
function renderSubtitleCue(lines: string[], keyPrefix: string): (string | JSX.Element)[][] {
  let carry: FormatTag[] = [];
  let frameKey = 0;

  return lines.map((text) => {
    const root: FormatFrame = { tag: null, children: [] };
    const stack: FormatFrame[] = [root, ...carry.map((tag) => ({ tag, children: [] as (string | JSX.Element)[] }))];
    let lastIndex = 0;

    FORMAT_TAG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FORMAT_TAG_RE.exec(text))) {
      const before = text.slice(lastIndex, match.index);
      if (before) stack[stack.length - 1].children.push(before);
      lastIndex = FORMAT_TAG_RE.lastIndex;

      const tagName = (match[1] || match[3] || "").toLowerCase();
      if (tagName === "font") continue;

      const isClose = match[0].startsWith("</") || Boolean(match[2]);
      if (isClose) {
        const openIndex = stack.map((f) => f.tag).lastIndexOf(tagName as FormatTag);
        if (openIndex > 0) {
          while (stack.length > openIndex) {
            const frame = stack.pop()!;
            stack[stack.length - 1].children.push(wrapFormatFrame(frame, `${keyPrefix}-${frameKey++}`));
          }
        }
      } else {
        stack.push({ tag: tagName as FormatTag, children: [] });
      }
    }

    const rest = text.slice(lastIndex);
    if (rest) stack[stack.length - 1].children.push(rest);

    carry = stack.slice(1).map((f) => f.tag as FormatTag);
    while (stack.length > 1) {
      const frame = stack.pop()!;
      stack[stack.length - 1].children.push(wrapFormatFrame(frame, `${keyPrefix}-${frameKey++}`));
    }
    return root.children;
  });
}

interface MediaStageProps {
  videoRef: RefObject<HTMLVideoElement>;
  videoInputRef: RefObject<HTMLInputElement>;
  videoUrl: string | null;
  videoHandlers: ComponentProps<"video">;
  playbackMode: PlaybackMode;
  activeSubtitle: Subtitle | null;
  enlarged: boolean;
  onToggleEnlarged: () => void;
  onLoadVideoFile: (file: File) => void;
}

export function MediaStage({
  videoRef,
  videoInputRef,
  videoUrl,
  videoHandlers,
  playbackMode,
  activeSubtitle,
  enlarged,
  onToggleEnlarged,
  onLoadVideoFile,
}: MediaStageProps) {
  const [videoDragover, setVideoDragover] = useState(false);
  const isEmpty = !videoUrl && playbackMode !== "audio";

  return (
    <>
    {enlarged && <div class="sync-video-backdrop" onClick={onToggleEnlarged} />}
    <div
      class={`sync-video-stage${isEmpty ? "" : " has-video"}${videoDragover ? " dragover" : ""}${enlarged ? " is-enlarged" : ""}`}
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
      {isEmpty ? (
        <div class="sync-empty-stage">
          <p>Drop video file here</p>
          <p class="hint">or choose a source</p>
        </div>
      ) : (
        <>
          {videoUrl ? (
            <video
              ref={videoRef}
              src={videoUrl}
              muted={playbackMode === "decoded"}
              controls={playbackMode === "native"}
              preload="metadata"
              {...videoHandlers}
            />
          ) : (
            <div class="sync-audio-stage">
              <p class="sync-audio-label">Audio only</p>
              <p class="sync-audio-hint">Sync by listening and reading the subtitles below.</p>
            </div>
          )}
          {activeSubtitle && (
            <div class="sync-video-subtitle">
              {renderSubtitleCue(activeSubtitle.lines, `${activeSubtitle.index}`).map((children, index) => (
                <span key={index}>{children}</span>
              ))}
            </div>
          )}
          {videoUrl && (
            <button
              class="sync-video-btn"
              type="button"
              title={enlarged ? "Back to the small player (Esc)" : "Enlarge the player"}
              onClick={(e) => {
                e.stopPropagation();
                onToggleEnlarged();
              }}
            >
              {enlarged ? "⤡ Shrink · Esc" : "⤢ Enlarge"}
            </button>
          )}
        </>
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
