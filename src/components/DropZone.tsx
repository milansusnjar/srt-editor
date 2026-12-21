import { useRef, useState } from "preact/hooks";
import { SrtFile } from "../types";
import { FileItem } from "./FileItem";

interface DropZoneProps {
  files: SrtFile[];
  hasRun: boolean;
  onFiles: (files: File[]) => void;
  onLoadSample: () => void;
  onShowDiff: (file: SrtFile) => void;
  onShowInfo: (file: SrtFile) => void;
  onRemoveFile: (file: SrtFile) => void;
}

export function DropZone({ files, hasRun, onFiles, onLoadSample, onShowDiff, onShowInfo, onRemoveFile }: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragover, setDragover] = useState(false);
  const hasFiles = files.length > 0;

  const zoneClasses = [
    "drop-zone",
    hasFiles ? "has-files" : "",
    dragover ? "dragover" : "",
  ].filter(Boolean).join(" ");

  const handleClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest(".file-item, button")) return;
    inputRef.current?.click();
  };

  const handleChange = () => {
    const input = inputRef.current;
    if (input?.files && input.files.length > 0) {
      onFiles(Array.from(input.files));
      input.value = "";
    }
  };

  return (
    <>
      <div
        id="drop-zone"
        class={zoneClasses}
        onClick={handleClick}
        onDragOver={(e) => { e.preventDefault(); setDragover(true); }}
        onDragLeave={() => setDragover(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragover(false);
          if (e.dataTransfer?.files.length) onFiles(Array.from(e.dataTransfer.files));
        }}
      >
        {!hasFiles && (
          <div id="drop-prompt">
            <p>Drop .srt file(s) here</p>
            <p class="hint">or click to select</p>
            <button type="button" id="sample-btn" onClick={onLoadSample}>Try a sample file</button>
          </div>
        )}
        {hasFiles && (
          <div id="file-items">
            {files.map((f) => (
              <FileItem
                key={f.name}
                file={f}
                hasRun={hasRun}
                onShowDiff={onShowDiff}
                onShowInfo={onShowInfo}
                onRemove={onRemoveFile}
              />
            ))}
          </div>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".srt"
        multiple
        style={{ display: "none" }}
        onChange={handleChange}
      />
    </>
  );
}
