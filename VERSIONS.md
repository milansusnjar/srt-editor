# SRT Editor — Version Log

## 1.16 — Clearer main page
- Short description, "Try a sample file" button, page description and preview image for shared links
- Rejected files are listed with the reason and no longer block the others; `.SRT` and `00:00:01.000` timestamps are accepted
- Changing settings after Run clears the old result, so a file can't be downloaded with outdated content
- Extension works on its own
- Diff pairs subtitles instead of lines, shows only changes by default, and marks old and new lines
- Fixed removed files staying in the list

## 1.15 — Sync Timing page
- New page at `/sync` for syncing subtitles against a video or audio file; not linked from the main page
- MKV files play right away, including AC-3, E-AC-3, DTS and TrueHD sound, decoded on the fly with Mediabunny
- Waveform with subtitle cues, automatic sync from speech, one- and two-point sync, FPS conversion
- Subtitle grid with timing and text editing, merge, split and line balancing

## 1.14 — Presets
- Save the current plugin configuration (enabled plugins + params) as a named preset
- Presets and the last selection persist in localStorage; selecting one applies it
- Built-in presets: Cyrillize (Cyrillization + Extension `cyr.sr` + Encoding UTF-8), Clean Ads, Fix Timing, Full Polish
- Manually editing any plugin clears the active preset to "Custom"

## 1.13 — Dialog Dash Plugin
- Removes dialog dashes: first speaker loses dash entirely, others keep dash but lose the space
- Handles single-line and multi-line dialog, including two speakers in one line
- Preserves regular dashes (e.g. `me - just thinking`)

## 1.12 — Extension Plugin
- Adds a custom string before .srt in download filenames (e.g. 'sr' → Movie.sr.srt)
- Automatically enabled with 'cyr.sr' when Cyrillization is toggled on
- Supports text parameters in the plugin system

## 1.11 — Min Duration Plugin
- Extends short subtitles to a configurable minimum duration (default: 2000ms)
- Respects Gap plugin constraints and next-subtitle boundaries
- Runs after CPS, before Gap in the plugin pipeline

## 1.10 — Extended Subtitle Info
- CPS distribution (count of subtitles exceeding each threshold: >15, >16, ..., >30)
- Short duration buckets (count of subtitles < 1000ms, < 1500ms, < 2000ms)
- Total subtitle count and total duration
- Inspired by SubReport Pascal script for Subtitle Workshop

## 1.9 — Subtitle Info
- Per-file info button showing subtitle statistics (max CPS, line length, duration, >2 lines)
- Before/after comparison after processing

## 1.8 — Content-aware Diff
- Improved diff alignment using diff library for content-aware matching

## 1.7 — Remove Ads Plugin
- Removes known ad subtitles (titlovi.com) from beginning/end of files

## 1.6 — Encoding Plugin
- Output encoding selection (UTF-8, Windows-1250, Windows-1251, keep original)

## 1.5 — Preact Rewrite
- Converted UI from vanilla DOM manipulation to Preact components

## 1.4 — UI Redesign
- Single drop zone with file list, modal diff/log, new visual theme

## 1.3 — Diff View
- Side-by-side diff for comparing original vs processed subtitles

## 1.2 — Cyrillization Improvements
- Foreign word blocklist and Roman numeral detection
- Digraph split exceptions for morpheme boundaries
- Fixed re-run counting bug, added .cyr.sr filename suffix

## 1.1 — Test Suite
- Added vitest test suite

## 1.0 — Initial Release
- SRT parser/serializer with encoding detection
- CPS, Gap, Long Lines, Cyrillization plugins
- Drag-and-drop file processing
