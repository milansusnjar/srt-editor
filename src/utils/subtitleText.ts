/**
 * Strip formatting tags for counting/analysis only — tags must be preserved
 * in subtitle output.
 * Handles HTML tags (<b>, <i>, <u>, <font color="...">) and SRT curly-brace
 * tags ({b}, {/i}, ...).
 */
export function stripSubtitleTags(text: string): string {
  return text
    .replace(/<\/?(?:b|i|u|font)(?: [^>]*)?\s*>/gi, "")
    .replace(/\{\/?\s*[biu]\s*}/gi, "");
}

export function visibleCharCount(lines: string[]): number {
  return lines.map(stripSubtitleTags).join("").length;
}
