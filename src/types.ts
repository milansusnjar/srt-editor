export interface Subtitle {
  index: number;
  startMs: number;
  endMs: number;
  lines: string[];
  /** Position in originalSubtitles, set when plugins run */
  source?: number;
}

export interface SrtFile {
  name: string;
  encoding: string;
  originalEncoding: string;
  subtitles: Subtitle[];
  originalSubtitles: Subtitle[];
  /** Download name, fixed when plugins run */
  outputName?: string;
}

export interface PluginConfig {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  params: PluginParam[];
  run: (subtitles: Subtitle[], params: Record<string, number>, activePlugins: Set<string>, allConfigs: Map<string, Record<string, number>>) => Subtitle[];
}

export interface PluginParam {
  key: string;
  label: string;
  type?: "number" | "text";
  defaultValue: number;
  defaultText?: string;
  min?: number;
  step?: number;
  options?: { value: number; label: string }[];
}

export interface PresetPluginState {
  enabled: boolean;
  params: Record<string, number>;
  textParams: Record<string, string>;
}

export interface Preset {
  id: string;
  name: string;
  builtin?: boolean;
  states: Record<string, PresetPluginState>;
}

export interface FileProcessingLog {
  fileName: string;
  summaries: string[];
  notes: string[];
}
