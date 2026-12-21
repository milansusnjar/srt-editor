# SRT Editor — Development Guide

## Project Overview

Browser-based .srt subtitle file processor with two pages: **Fix Subtitles** (`/`) — drop .srt files, configure plugins, run them, download results — and **Sync Timing** (`/sync`) — sync subtitles against a video/audio file with a waveform view and audio-based auto-sync. Built with Preact + TypeScript + Vite.

## Architecture

```
src/
├── main.tsx                  — App component + render entry point + page routing (/ vs /sync)
├── types.ts                  — Shared interfaces (Subtitle, SrtFile, PluginConfig, PluginParam, FileProcessingLog)
├── srt.ts                    — SRT parser (parseSrt) and serializer (serializeSrt)
├── sample.ts                 — Sample file for the "Try a sample file" button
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
│       ├── MediaStage.tsx    — Video drop zone, video element, subtitle overlay
│       ├── Waveform.tsx      — Canvas waveform with subtitle cue overlay, zoom, click-to-seek
│       ├── Transport.tsx     — Play/pause, scrub bar, ±100ms/±1s buttons
│       ├── SubtitleGrid.tsx  — Editable subtitle table + stats/threshold chips + selected-row editor
│       ├── AutoSyncPanel.tsx — Auto-sync button with inline result + confidence
│       ├── SyncPointsPanel.tsx — Offset / two-point sync controls
│       └── FpsPanel.tsx      — FPS presets (FPS_OPTIONS, FPS_23976)
├── hooks/
│   ├── usePluginState.ts     — Plugin state + localStorage persistence (+ setAllStates for presets)
│   ├── usePresets.ts         — Presets (built-ins + user) CRUD + localStorage persistence
│   ├── useMediaPlayback.ts   — Video element, decoded audio, playback/seek state
│   └── useAudioAnalysis.ts   — Decodes the audio track in the background into an AudioAnalysis
├── utils/
│   ├── icons.tsx             — SVG icon components (DownloadIcon, DiffIcon, InfoIcon, LogIcon)
│   ├── files.ts              — fileChanged(), getDownloadName(), downloadFile(), encodingLabel/Class
│   ├── loadFiles.ts          — loadSrtFiles(): reads and parses files, collects a reason per rejected file
│   ├── diff.ts               — computeDiff(), alignLines(), alignSubtitles() (pairs by Subtitle.source)
│   ├── subInfo.ts            — computeSubInfo() subtitle statistics
│   ├── subtitleText.ts       — stripSubtitleTags(), visibleCharCount() (single source of truth)
│   ├── subtitleEdit.ts       — Pure subtitle editing helpers (merge/split/balance/reindex)
│   ├── timing.ts             — TimingTransform (offset + scale), two-point solve
│   ├── shortcuts.ts          — Keyboard shortcut matching/formatting helpers
│   ├── mediaAudio.ts         — openMediaAudio(): reads tracks with Mediabunny, picks native or decoded sound
│   ├── decodedAudioPlayer.ts — Web Audio playback that follows the video clock
│   ├── joinBuffers.ts        — Joins tiny decoded buffers before scheduling
│   ├── audioAnalysis.ts      — AudioAnalyzer: 10 ms peaks + energy from decoded chunks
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
- The page is not linked from `/` and its code is a separate chunk; the main page must stay unaffected by it.
- Chrome plays the MKV picture natively, but not AC-3, E-AC-3, DTS or TrueHD sound. For those the video element is muted and `DecodedAudioPlayer` decodes the audio on demand with Mediabunny ("decoded" mode). If the picture is unsupported, only the sound plays ("audio" mode).
- The file is never loaded or converted as a whole; keep it that way, since that is what made the earlier ffmpeg.wasm version run out of memory.
- Waveform + auto-sync work on `AudioAnalysis` (10 ms peak + RMS energy frames of a mono mix), cached in IndexedDB. The waveform fills in while the analysis runs; auto-sync waits for it to finish.
- Auto-sync (`utils/autoSync.ts`) is ffsubsync-style: binary speech signal (energy quantile threshold) cross-correlated via FFT with the subtitle on/off signal, over a fixed set of framerate-ratio scale candidates; the result feeds `TimingTransform` (offsetMs + scale) and reports a confidence score.
- All timing edits are non-destructive: raw subtitle times stay untouched; `TimingTransform` is applied on preview/download.

## Commands

- `npm run dev` — Start Vite dev server
- `npm run build` — TypeScript check + Vite production build
