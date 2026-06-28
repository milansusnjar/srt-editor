export function formatError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) {
    return error.trim().replace(/^Error:\s*/i, "");
  }
  return fallback;
}
