export type PlaybackMode = "video" | "audio" | "dual";

export type AudioPrepStage = "none" | "preview" | "full-preparing" | "full";

export interface PreparedPlayback {
  blob: Blob;
  mode: PlaybackMode;
}

export type PrepPhase = "loading-tools" | "preparing" | "preview-ready" | "done";

export interface PrepProgress {
  phase: PrepPhase;
  progress: number;
  message: string;
}

export type PrepDebugEvent =
  | { type: "state"; message: string }
  | { type: "ffmpeg"; message: string };

export type VideoLoadPhase =
  | "idle"
  | "checking"
  | "loading-tools"
  | "preparing"
  | "ready"
  | "error";
