# SRT Editor — Development Guide

## Project Overview

Browser-based .srt subtitle file processor with two pages: **Fix Subtitles** (`/`) — drop .srt files, configure plugins, run them, download results — and **Sync Timing** (`/sync`) — sync subtitles against a video/audio file with a waveform view and audio-based auto-sync. Built with Preact + TypeScript + Vite.

## Architecture

```
src/
├── main.tsx                  — App component + render entry point + page routing (/ vs /sync)
├── types.ts                  — Shared interfaces (Subtitle, SrtFile, PluginConfig, PluginParam, FileProcessingLog)
├── srt.ts                    — SRT parser (parseSrt) and serializer (serializeSrt)
├── constants.ts              — Global constants (e.g. MIN_SUBTITLE_BUFFER_MS)
├── encoding.ts               — Encoding detection & codec (UTF-8, Windows-1250, Windows-1251, UTF-16 LE/BE)
├── components/
│   ├── DropZone.tsx          — File drop/upload area with file list
│   ├── FileItem.tsx          — Single file row (encoding tag, diff/download buttons)
│   ├── ActionButtons.tsx     — Run, Show Log, Download All
│   ├── PresetBar.tsx         — Preset selector (apply / save / delete)
│   ├── PluginList.tsx        — Plugin grid container
│   ├── PluginCard.tsx        — Plugin toggle + params
│   ├── Modal.tsx             — Generic modal (backdrop, header, close, body)
│   ├── DiffView.tsx          — Side-by-side diff content
│   ├── LogView.tsx           — Processing log content
│   ├── InfoView.tsx          — Subtitle stats modal (before/after)
│   ├── VideoSync.tsx         — Sync Timing page container (state + composition)
│   └── sync/
│       ├── MediaStage.tsx    — Video drop zone, video/audio elements, prep overlays
│       ├── Waveform.tsx      — Canvas waveform with subtitle cue overlay, zoom, click-to-seek
│       ├── Transport.tsx     — Play/pause, scrub bar, ±100ms/±1s buttons
│       ├── SubtitleGrid.tsx  — Editable subtitle table + selected-row editor
│       ├── AutoSyncPanel.tsx — Auto-sync button, progress, result + confidence
│       ├── SyncPointsPanel.tsx — Offset / two-point sync controls
│       ├── FpsPanel.tsx      — FPS presets (FPS_OPTIONS, FPS_23976)
│       └── InfoPanel.tsx     — Subtitle stats + CPS/duration threshold navigation
├── hooks/
│   ├── usePluginState.ts     — Plugin state + localStorage persistence (+ setAllStates for presets)
│   ├── usePresets.ts         — Presets (built-ins + user) CRUD + localStorage persistence
│   ├── useMediaPlayback.ts   — Media elements, playback/seek state, video/audio prep flow
│   └── useAudioAnalysis.ts   — Runs PCM extraction + analysis when playback prep is done
├── utils/
│   ├── icons.tsx             — SVG icon components (DownloadIcon, DiffIcon, InfoIcon, LogIcon)
│   ├── files.ts              — fileChanged(), getDownloadName(), downloadFile(), encodingLabel/Class
│   ├── diff.ts               — computeDiff() pure function
│   ├── subInfo.ts            — computeSubInfo() subtitle statistics
│   ├── subtitleText.ts       — stripSubtitleTags(), visibleCharCount() (single source of truth)
│   ├── subtitleEdit.ts       — Pure subtitle editing helpers (merge/split/balance/reindex)
│   ├── timing.ts             — TimingTransform (offset + scale), two-point solve
│   ├── shortcuts.ts          — Keyboard shortcut matching/formatting helpers
│   ├── videoProbe.ts         — Container + unsupported-audio detection from file bytes
│   ├── videoPrep.ts          — ffmpeg.wasm playback prep + extractPcmForAnalysis()
│   ├── videoPrepCache.ts     — IndexedDB cache for prepared playback blobs (LRU-capped)
│   ├── videoPrepTypes.ts     — Prep/playback shared types
│   ├── audioAnalysis.ts      — computeAudioAnalysis(): 10ms peaks + energy from PCM
│   ├── audioAnalysisCache.ts — IndexedDB cache for analysis results
│   ├── autoSync.ts           — Auto-sync: energy VAD + FFT cross-correlation over scale candidates
│   ├── fft.ts                — Radix-2 FFT
│   └── formatError.ts        — formatError() helper
└── plugins/
    ├── index.ts              — Plugin registry, controls execution order
    ├── dialogDash.ts         — Dialog Dash plugin (remove first dash)
    ├── cps.ts                — CPS plugin (characters per second)
    ├── minDuration.ts        — Min Duration plugin (minimum subtitle duration)
    ├── gap.ts                — Gap plugin (minimum gap between subtitles)
    └── extension.ts          — Extension plugin (custom filename extension)
```

## Key Rules

### Plugins
- **Always update `PLUGINS.md`** when adding, modifying, or removing a plugin. That file is the user-facing documentation for all plugins.
- Plugin-specific constants (defaults, thresholds) must be defined in the plugin's own file, not in `constants.ts`.
- Global constants shared across plugins or the app go in `src/constants.ts`.
- Plugins are registered in `src/plugins/index.ts` — order matters (they run top to bottom).
- Each plugin receives `activePlugins` set and `allConfigs` map so it can be aware of other plugins' state and parameters.

### Presets
- A **preset** is a named snapshot of the full plugin config (each plugin's `enabled` + `params` + `textParams`). See `src/hooks/usePresets.ts`.
- **Built-in presets** are defined in code (`BUILTIN_PRESETS`) and are read-only (cannot be deleted/overwritten). User presets are persisted in localStorage (`srt-editor:presets`); the last selection is stored in `srt-editor:activePresetId`.
- Applying a preset calls `setAllStates` (in `usePluginState`), which merges the preset over `buildDefaults()` so any plugin missing from a preset falls back to its default — old presets keep working when new plugins are added.
- Manually toggling a plugin or editing a param clears the active preset to "Custom".

### SRT Parsing
- Subtitles can have multi-line text (1, 2, or more lines).
- Timestamps are in `HH:MM:SS,mmm` format, internally stored as milliseconds.
- Tags (`<b>`, `{i}`, `<font color="...">`, etc.) must be preserved in output — only stripped for counting/analysis purposes.

### Encoding
- Files are read as `ArrayBuffer`, not text, to preserve encoding.
- Encoding is auto-detected and stored per file. Supported encodings:
  - **UTF-8** — detected via BOM or valid byte sequences
  - **UTF-16 LE / UTF-16 BE** — detected via BOM (`FF FE` / `FE FF`)
  - **Windows-1250** — Central/Eastern European (fallback when not UTF-8 and low high-byte ratio)
  - **Windows-1251** — Cyrillic (fallback when not UTF-8 and high-byte ratio >20%)
- Downloads are re-encoded to the original encoding.

### UI
- UI uses Preact components with JSX. App component in `main.tsx` manages top-level state.
- State: `files`, `hasRun`, `processingLogs`, `modal` via `useState`; plugin state via `usePluginState` hook with localStorage sync.
- Styles are in `index.html` `<style>` block — CSS class names and IDs are preserved for compatibility.
- Modal system uses conditional rendering + `useEffect` for body scroll lock and Escape key.

### Sync Timing page
- Playback strategy for MKV/unsupported audio: Chrome plays the raw MKV video track natively (silent); audio is transcoded to AAC with ffmpeg.wasm and played through a hidden `<audio>` element, drift-corrected against `video.currentTime` ("dual" mode). Files >150 MB get a 5-minute preview first, then full audio in the background.
- There is a **single shared ffmpeg.wasm worker** — never run two prep jobs concurrently. `useAudioAnalysis` waits for playback prep to finish before extracting PCM.
- Waveform + auto-sync work on `AudioAnalysis` (10 ms peak + RMS energy frames from 8 kHz mono PCM), cached in IndexedDB alongside the prepared-playback cache.
- Auto-sync (`utils/autoSync.ts`) is ffsubsync-style: binary speech signal (energy quantile threshold) cross-correlated via FFT with the subtitle on/off signal, over a fixed set of framerate-ratio scale candidates; the result feeds `TimingTransform` (offsetMs + scale) and reports a confidence score.
- All timing edits are non-destructive: raw subtitle times stay untouched; `TimingTransform` is applied on preview/download.

## Commands

- `npm run dev` — Start Vite dev server
- `npm run build` — TypeScript check + Vite production build
