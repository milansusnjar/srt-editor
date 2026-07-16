import { Subtitle } from "../types";
import { stripSubtitleTags, visibleCharCount } from "./subtitleText";

export function cloneSubtitles(subtitles: Subtitle[]): Subtitle[] {
  return subtitles.map((sub) => ({ ...sub, lines: [...sub.lines] }));
}

export function subtitlesEqual(a: Subtitle[], b: Subtitle[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((sub, i) => {
    const other = b[i];
    return sub.startMs === other.startMs &&
      sub.endMs === other.endMs &&
      sub.lines.join("\n") === other.lines.join("\n");
  });
}

export function reindexSubtitles(subtitles: Subtitle[]): Subtitle[] {
  return subtitles.map((sub, i) => ({ ...sub, index: i + 1 }));
}

export function subtitleChars(subtitle: Subtitle): number {
  return visibleCharCount([subtitle.lines.join("")]);
}

export function subtitleCps(subtitle: Subtitle): number {
  const duration = Math.max(0, subtitle.endMs - subtitle.startMs) / 1000;
  return duration > 0 ? subtitleChars(subtitle) / duration : 0;
}

/** Split text into two lines with the most balanced visible-character counts. */
export function splitIntoBalancedLines(text: string): string[] {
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

export function groupLinesForSplit(lines: string[]): string[][] {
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

export function splitSubtitleByLineGroups(subtitle: Subtitle, groups: string[][], gapMs = 125): Subtitle[] {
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
