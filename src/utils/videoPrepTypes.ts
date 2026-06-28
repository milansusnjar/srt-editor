export type PlaybackMode = "video" | "audio";

export interface PreparedPlayback {
  blob: Blob;
  mode: PlaybackMode;
}

export type PrepPhase = "loading-tools" | "preparing" | "done";

export interface PrepProgress {
  phase: PrepPhase;
  progress: number;
  message: string;
}

export type VideoLoadPhase =
  | "idle"
  | "checking"
  | "loading-tools"
  | "preparing"
  | "ready"
  | "error";
