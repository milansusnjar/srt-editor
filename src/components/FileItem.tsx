import { useRef } from "preact/hooks";
import { SrtFile } from "../types";
import { encodingLabel, encodingClass, fileChanged, downloadFile } from "../utils/files";
import { CloseIcon, DownloadIcon, DiffIcon, InfoIcon } from "../utils/icons";
import posthog from "posthog-js";

interface FileItemProps {
  file: SrtFile;
  hasRun: boolean;
  onShowDiff: (file: SrtFile) => void;
  onShowInfo: (file: SrtFile) => void;
  onRemove: (file: SrtFile) => void;
}

export function FileItem({ file, hasRun, onShowDiff, onShowInfo, onRemove }: FileItemProps) {
  const changed = hasRun && fileChanged(file);
  const unchanged = hasRun && !changed;
  const displayName = (hasRun && file.outputName) || file.name;
  const enc = hasRun ? file.encoding : file.originalEncoding;
  const rowRef = useRef<HTMLDivElement>(null);

  const handleRemove = (e: MouseEvent) => {
    e.stopPropagation();
    posthog.capture("file_removed");
    const el = rowRef.current;
    if (!el) return onRemove(file);
    el.style.pointerEvents = "none";
    const { height } = el.getBoundingClientRect();
    el.animate(
      [
        { opacity: 1, height: `${height}px`, minHeight: 0 },
        { opacity: 0, height: `${height}px`, minHeight: 0, transform: "translateX(-30px)", offset: 0.5 },
        { opacity: 0, height: 0, minHeight: 0, padding: 0, margin: 0, transform: "translateX(-30px)" },
      ],
      { duration: 300, fill: "forwards" },
    ).onfinish = () => onRemove(file);
  };

  return (
    <div ref={rowRef} class={`file-item${unchanged ? " unchanged" : ""}`}>
      <button
        class="file-action-btn"
        title="Remove file"
        onClick={handleRemove}
      >
        <CloseIcon />
      </button>
      <span class="file-name" title={displayName}>{displayName}</span>
      {unchanged ? (
        <span class="not-changed-label">Not changed</span>
      ) : (
        <span class={`encoding-tag ${encodingClass(enc)}`}>{encodingLabel(enc)}</span>
      )}
      <button
        class="file-action-btn"
        title="File info"
        onClick={(e) => { e.stopPropagation(); onShowInfo(file); }}
      >
        <InfoIcon />
      </button>
      {changed && (
        <>
          <button
            class="file-action-btn"
            title="Show diff"
            onClick={(e) => { e.stopPropagation(); posthog.capture("diff_viewed"); onShowDiff(file); }}
          >
            <DiffIcon />
          </button>
          <button
            class="file-action-btn"
            title="Download"
            onClick={(e) => { e.stopPropagation(); posthog.capture("file_downloaded"); downloadFile(file); }}
          >
            <DownloadIcon />
          </button>
        </>
      )}
    </div>
  );
}
