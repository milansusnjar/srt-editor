import { useState } from "preact/hooks";
import { SrtFile } from "../types";
import { computeDiff, alignSubtitles, DiffSegment, AlignedRow } from "../utils/diff";

interface DiffViewProps {
  file: SrtFile;
}

function InlineDiffLine({ segments }: { segments: DiffSegment[] }) {
  return (
    <>
      {segments.map((seg, i) =>
        seg.changed ? <span key={i} class="diff-char">{seg.text}</span> : seg.text
      )}
    </>
  );
}

function DiffRow({ row }: { row: AlignedRow }) {
  if (row.type === "equal") {
    return (
      <>
        <div class="diff-line">{row.left}</div>
        <div class="diff-line diff-line-same">{row.right}</div>
      </>
    );
  }

  if (row.type === "modified") {
    const { left, right } = computeDiff(row.left!, row.right!);
    return (
      <>
        <div class="diff-line diff-line-old">
          <InlineDiffLine segments={left} />
        </div>
        <div class="diff-line diff-line-new">
          <InlineDiffLine segments={right} />
        </div>
      </>
    );
  }

  if (row.type === "removed") {
    return (
      <>
        <div class="diff-line diff-line-old">{row.left}</div>
        <div class="diff-line diff-line-empty" />
      </>
    );
  }

  // added
  return (
    <>
      <div class="diff-line diff-line-empty" />
      <div class="diff-line diff-line-new">{row.right}</div>
    </>
  );
}

const SEPARATOR: AlignedRow = { left: "", right: "", type: "equal" };

export function DiffView({ file }: DiffViewProps) {
  const [changesOnly, setChangesOnly] = useState(true);
  const blocks = alignSubtitles(file.originalSubtitles, file.subtitles).filter(
    (block) => !changesOnly || block.changed,
  );
  const displayRows = blocks.flatMap((block, i) => (i > 0 ? [SEPARATOR, ...block.rows] : block.rows));

  return (
    <div>
      <div class="diff-header-row">
        <span>Original</span>
        <label class="diff-toggle">
          <input
            type="checkbox"
            checked={changesOnly}
            onChange={(e) => setChangesOnly((e.target as HTMLInputElement).checked)}
          />
          Changes only
        </label>
        <span>Processed</span>
      </div>
      {displayRows.length === 0 && (
        <p class="diff-none">No subtitles changed, only the file name or encoding.</p>
      )}
      <div class="diff-grid">
        {displayRows.map((row, i) => (
          <DiffRow key={i} row={row} />
        ))}
      </div>
    </div>
  );
}
