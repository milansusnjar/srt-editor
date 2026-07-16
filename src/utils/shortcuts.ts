export type ShortcutKey = "k" | "e";

export interface ShortcutBinding {
  id: string;
  key: ShortcutKey;
  primary?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export function isMacPlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
}

export function formatShortcut(binding: ShortcutBinding): string {
  const primary = binding.primary ? (isMacPlatform() ? "⌘" : "Ctrl") : "";
  return [
    primary,
    binding.shift ? (isMacPlatform() ? "⇧" : "Shift") : "",
    binding.alt ? (isMacPlatform() ? "⌥" : "Alt") : "",
    binding.key.toUpperCase(),
  ].filter(Boolean).join(isMacPlatform() ? "" : "+");
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement;
}

export function matchesShortcut(event: KeyboardEvent, binding: ShortcutBinding): boolean {
  const primaryPressed = isMacPlatform() ? event.metaKey : event.ctrlKey;
  const primaryMatches = binding.primary ? primaryPressed : !primaryPressed;
  return primaryMatches &&
    event.key.toLowerCase() === binding.key &&
    event.shiftKey === Boolean(binding.shift) &&
    event.altKey === Boolean(binding.alt);
}
