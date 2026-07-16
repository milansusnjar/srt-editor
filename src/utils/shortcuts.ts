export interface ShortcutBinding {
  id: string;
  /** Lowercase KeyboardEvent.key value, e.g. "k", " ", "arrowleft". */
  key: string;
  primary?: boolean;
  shift?: boolean;
  alt?: boolean;
}

const KEY_LABELS: Record<string, string> = {
  " ": "Space",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
};

export function isMacPlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
}

export function formatShortcut(binding: ShortcutBinding): string {
  const primary = binding.primary ? (isMacPlatform() ? "⌘" : "Ctrl") : "";
  return [
    primary,
    binding.shift ? (isMacPlatform() ? "⇧" : "Shift") : "",
    binding.alt ? (isMacPlatform() ? "⌥" : "Alt") : "",
    KEY_LABELS[binding.key] ?? binding.key.toUpperCase(),
  ].filter(Boolean).join(isMacPlatform() ? "" : "+");
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement;
}

/** Targets that handle plain keys themselves (Space activates buttons, etc.). */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (isEditableTarget(target)) return true;
  if (!(target instanceof HTMLElement)) return false;
  return target instanceof HTMLButtonElement ||
    target instanceof HTMLAnchorElement ||
    target.tagName === "SUMMARY" ||
    target.tagName === "VIDEO" ||
    target.tagName === "AUDIO";
}

export function matchesShortcut(event: KeyboardEvent, binding: ShortcutBinding): boolean {
  const primaryPressed = isMacPlatform() ? event.metaKey : event.ctrlKey;
  const primaryMatches = binding.primary ? primaryPressed : !primaryPressed;
  return primaryMatches &&
    event.key.toLowerCase() === binding.key &&
    event.shiftKey === Boolean(binding.shift) &&
    event.altKey === Boolean(binding.alt);
}
