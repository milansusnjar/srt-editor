import { render, ComponentType } from "preact";
import { useState, useEffect, useCallback } from "preact/hooks";
import { SrtFile, Subtitle, FileProcessingLog } from "./types";
import { allPlugins } from "./plugins";
import { ENCODING_MAP } from "./plugins/encoding";
import { usePluginState, PluginStateEntry } from "./hooks/usePluginState";
import { usePresets } from "./hooks/usePresets";
import { fileChanged, downloadFile, getDownloadName } from "./utils/files";
import { loadSrtFiles } from "./utils/loadFiles";
import { createSampleFile } from "./sample";
import { DropZone } from "./components/DropZone";
import { ActionButtons } from "./components/ActionButtons";
import { PresetBar } from "./components/PresetBar";
import { PluginList } from "./components/PluginList";
import { Modal } from "./components/Modal";
import { DiffView } from "./components/DiffView";
import { LogView } from "./components/LogView";
import { InfoView } from "./components/InfoView";
import posthog from "posthog-js";

posthog.init(import.meta.env.VITE_PUBLIC_POSTHOG_KEY, {
  api_host: import.meta.env.VITE_PUBLIC_POSTHOG_HOST,
  defaults: "2026-05-30",
});

const VERSION = "1.16";
// index.html has the same text for crawlers and the first paint
const TAGLINE =
  "Fix .srt subtitles in your browser: timing, reading speed, long lines, dialog dashes, ads and encoding. Free, and your files never leave your device.";

type AppMode = "fix" | "sync";

function modeFromPath(pathname: string): AppMode {
  return pathname === "/sync" ? "sync" : "fix";
}

function pathForMode(mode: AppMode): string {
  return mode === "sync" ? "/sync" : "/";
}

type ModalState =
  | { type: "diff"; file: SrtFile }
  | { type: "info"; file: SrtFile }
  | { type: "log" }
  | null;

function App() {
  const [mode, setMode] = useState<AppMode>(() => modeFromPath(window.location.pathname));
  const [VideoSync, setVideoSync] = useState<ComponentType | null>(null);
  const [files, setFiles] = useState<SrtFile[]>([]);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  // settings used for the last run; the result is valid only while they are unchanged
  const [runStates, setRunStates] = useState<Map<string, PluginStateEntry> | null>(null);
  const [processingLogs, setProcessingLogs] = useState<FileProcessingLog[]>([]);
  const [modal, setModal] = useState<ModalState>(null);
  const { pluginStates, togglePlugin, setParam, setTextParam, setAllStates } = usePluginState();
  const hasRun = files.length > 0 && runStates === pluginStates;
  const hasActivePlugin = [...pluginStates.values()].some((state) => state.enabled);
  const { presets, activePresetId, setActivePresetId, findPreset, savePreset, deletePreset } = usePresets();

  // Applying a preset replaces all plugin state and marks it active.
  const applyPreset = useCallback((id: string) => {
    const preset = findPreset(id);
    if (!preset) return;
    posthog.capture("preset_applied", { preset_id: id, preset_name: preset.name, builtin: preset.builtin });
    setAllStates(preset.states);
    setActivePresetId(id);
  }, [findPreset, setAllStates, setActivePresetId]);

  // Capture the current plugin config as a named user preset.
  const handleSavePreset = useCallback(() => {
    const name = window.prompt("Preset name:");
    if (!name || !name.trim()) return;
    const states: Record<string, PluginStateEntry> = {};
    for (const [pid, state] of pluginStates) {
      states[pid] = {
        enabled: state.enabled,
        params: { ...state.params },
        textParams: { ...state.textParams },
      };
    }
    const id = savePreset(name, states);
    posthog.capture("preset_saved", { preset_id: id, preset_name: name.trim() });
    setActivePresetId(id);
  }, [pluginStates, savePreset, setActivePresetId]);

  // Manually editing a plugin means the config no longer matches a preset.
  const handleToggle = useCallback((id: string) => {
    setActivePresetId(null);
    const currentState = pluginStates.get(id);
    posthog.capture("plugin_toggled", { plugin_id: id, enabled: !currentState?.enabled });
    togglePlugin(id);
  }, [togglePlugin, setActivePresetId, pluginStates]);

  const handleParamChange = useCallback((pid: string, key: string, value: number) => {
    setActivePresetId(null);
    setParam(pid, key, value);
  }, [setParam, setActivePresetId]);

  const handleTextParamChange = useCallback((pid: string, key: string, value: string) => {
    setActivePresetId(null);
    setTextParam(pid, key, value);
  }, [setTextParam, setActivePresetId]);

  const handleFiles = useCallback(async (list: File[]) => {
    const { files: loaded, errors } = await loadSrtFiles(list);
    setLoadErrors(errors);
    if (loaded.length === 0) return;
    posthog.capture("files_loaded", { file_count: loaded.length });
    setRunStates(null);
    setProcessingLogs([]);
    setFiles(loaded);
  }, []);

  const loadSample = useCallback(() => {
    posthog.capture("sample_loaded");
    void handleFiles([createSampleFile()]);
  }, [handleFiles]);

  const runPlugins = useCallback(() => {
    if (files.length === 0) return;

    const activePlugins = new Set<string>();
    const allConfigs = new Map<string, Record<string, number>>();

    for (const plugin of allPlugins) {
      const state = pluginStates.get(plugin.id)!;
      if (state.enabled) activePlugins.add(plugin.id);
      allConfigs.set(plugin.id, { ...state.params });
    }

    if (activePlugins.size === 0) return;

    const logs: FileProcessingLog[] = [];
    const updatedFiles = files.map((file) => {
      let subtitles: Subtitle[] = file.originalSubtitles.map((s, source) => ({
        ...s,
        source,
        lines: [...s.lines],
      }));
      let encoding = file.originalEncoding;

      const pluginSummaries: string[] = [];

      for (const plugin of allPlugins) {
        if (!activePlugins.has(plugin.id)) continue;
        const params = allConfigs.get(plugin.id)!;
        const before = subtitles.map((s) => ({
          startMs: s.startMs,
          endMs: s.endMs,
          lines: [...s.lines],
        }));
        subtitles = plugin.run(subtitles, params, activePlugins, allConfigs);

        let changes = 0;
        const len = Math.min(subtitles.length, before.length);
        for (let i = 0; i < len; i++) {
          const timingChanged =
            subtitles[i].startMs !== before[i].startMs ||
            subtitles[i].endMs !== before[i].endMs;
          const textChanged =
            subtitles[i].lines.join("\n") !== before[i].lines.join("\n");
          if (timingChanged || textChanged) changes++;
        }

        const removed = before.length - subtitles.length;

        if (removed > 0 && plugin.id === "removeAds") {
          pluginSummaries.push(`Removed ${removed} ad subtitle${removed > 1 ? "s" : ""}`);
        } else if (removed > 0 && plugin.id === "mergeContinuations") {
          pluginSummaries.push(`Merged ${removed} subtitle continuation${removed > 1 ? "s" : ""}`);
        } else if (changes > 0) {
          if (plugin.id === "cyrillization") {
            pluginSummaries.push("Transliterated to Cyrillic");
          } else {
            pluginSummaries.push(
              `${plugin.name} applied in ${changes} subtitle lines`
            );
          }
        }
      }

      const notes: string[] = [];
      if (activePlugins.has("encoding")) {
        const targetValue = allConfigs.get("encoding")!.targetEncoding;
        const targetEncoding = ENCODING_MAP[targetValue];
        if (targetEncoding && targetEncoding !== encoding) {
          const prev = encoding;
          encoding = targetEncoding;
          notes.push(`Encoding changed: ${prev} \u2192 ${encoding}`);
        }
      }
      if (activePlugins.has("cyrillization") && encoding === "windows-1250") {
        encoding = "windows-1251";
        notes.push("Encoding override: Windows-1250 \u2192 Windows-1251 (Cyrillic required)");
      }

      const outputName = getDownloadName(file, pluginStates);
      if (outputName !== file.name) notes.push(`File name changed: ${file.name} \u2192 ${outputName}`);

      logs.push({ fileName: file.name, summaries: pluginSummaries, notes });

      return { ...file, subtitles, encoding, outputName };
    });

    setFiles(updatedFiles);
    setProcessingLogs(logs);
    setRunStates(pluginStates);
    posthog.capture("plugins_run", {
      file_count: files.length,
      active_plugin_count: activePlugins.size,
      active_plugins: [...activePlugins],
    });
  }, [files, pluginStates]);

  const downloadAll = useCallback(() => {
    const changed = files.filter((f) => fileChanged(f));
    if (changed.length === 0) return;
    posthog.capture("files_downloaded_all", { file_count: changed.length });
    for (const file of changed) downloadFile(file);
  }, [files]);

  const hasChanges = hasRun && files.some((f) => fileChanged(f));
  const closeModal = useCallback(() => setModal(null), []);
  const selectMode = useCallback((nextMode: AppMode) => {
    setMode(nextMode);
    const nextPath = pathForMode(nextMode);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, "", nextPath);
    }
  }, []);

  // loaded on demand so the main page does not download the media code
  useEffect(() => {
    if (mode !== "sync") return;
    void import("./components/VideoSync").then((module) => setVideoSync(() => module.VideoSync));
  }, [mode]);

  useEffect(() => {
    document.body.classList.toggle("sync-page", mode === "sync");
    return () => document.body.classList.remove("sync-page");
  }, [mode]);

  useEffect(() => {
    const handlePopState = () => {
      setMode(modeFromPath(window.location.pathname));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  return (
    <>
      {mode === "fix" ? (
        <>
          <h1 title={`Version ${VERSION}`}>SRT Editor</h1>
          <p class="tagline">{TAGLINE}</p>
          <DropZone
            files={files}
            hasRun={hasRun}
            onFiles={handleFiles}
            onLoadSample={loadSample}
            onShowDiff={(file) => setModal({ type: "diff", file })}
            onShowInfo={(file) => setModal({ type: "info", file })}
            onRemoveFile={(file) => setFiles((prev) => prev.filter((f) => f !== file))}
          />
          {loadErrors.length > 0 && (
            <ul class="load-errors" role="alert">
              {loadErrors.map((error) => <li key={error}>{error}</li>)}
            </ul>
          )}
          <ActionButtons
            canRun={files.length > 0 && hasActivePlugin}
            hasRun={hasRun}
            hasChanges={hasChanges}
            onRun={runPlugins}
            onShowLog={() => setModal({ type: "log" })}
            onDownloadAll={downloadAll}
          />
          {files.length > 0 && !hasActivePlugin ? (
            <p class="run-hint" role="status">Turn on at least one plugin to run.</p>
          ) : files.length > 0 && runStates && !hasRun ? (
            <p class="run-hint" role="status">Settings changed. Press Run to update the result.</p>
          ) : null}
          <PresetBar
            presets={presets}
            activePresetId={activePresetId}
            onApply={applyPreset}
            onClear={() => setActivePresetId(null)}
            onSave={handleSavePreset}
            onDelete={deletePreset}
          />
          <PluginList
            pluginStates={pluginStates}
            onToggle={handleToggle}
            onParamChange={handleParamChange}
            onTextParamChange={handleTextParamChange}
          />
          <footer>
            Made by <a href="https://milanrs.dev">Milan Šušnjar</a>
          </footer>
        </>
      ) : (
        <>
          <header class="app-header">
            <div class="mode-tabs" role="tablist" aria-label="Editor mode">
              <button
                type="button"
                aria-selected={false}
                onClick={() => selectMode("fix")}
              >
                Fix Subtitles
              </button>
              <button
                type="button"
                class="active"
                aria-selected={true}
                onClick={() => selectMode("sync")}
              >
                Sync Timing
              </button>
            </div>
            <h1 title={`Version ${VERSION}`}>SRT Editor</h1>
          </header>
          {VideoSync && <VideoSync />}
        </>
      )}
      {modal?.type === "diff" && (
        <Modal title={`Diff \u2014 ${modal.file.name}`} onClose={closeModal}>
          <DiffView file={modal.file} />
        </Modal>
      )}
      {modal?.type === "info" && (
        <Modal title={`Info — ${modal.file.name}`} onClose={closeModal}>
          <InfoView file={modal.file} hasRun={hasRun} />
        </Modal>
      )}
      {modal?.type === "log" && (
        <Modal title="Processing Log" onClose={closeModal}>
          <LogView logs={processingLogs} />
        </Modal>
      )}
    </>
  );
}

render(<App />, document.getElementById("app")!);
