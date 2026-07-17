# Sync Timing page — UI redesign task

## Problems today

Observed with a real movie loaded (1080p wide video, 1283-line subtitle file):

1. **The video dominates the page.** A wide movie makes the video stage ~600px
   tall, pushing the waveform, transport, and especially the subtitle grid
   below the fold. The grid — the main working surface — is effectively
   invisible without scrolling.
2. **The page scrolls as a document.** An editor should be a fixed-viewport
   app: one screen, internal scrolling only where content is long (the grid,
   the log). Today you scroll the whole page to reach tools.
3. **The right column is a stack of competing boxes.** Auto Sync (with
   explainer paragraph), Offset/Two-point, FPS, Info, Debug Log — all expanded
   by default. Users must collapse some to see others. The debug log is a
   large, dark, attention-grabbing block that ordinary users never need.
4. **Redundancy.** The scrub slider duplicates what the waveform does better
   (click/drag to seek, "All" zoom = full-file scrubber). The Info panel's
   main purpose is navigating grid rows, yet it lives far from the grid.

## Goals

- Everything important visible on one 1440×900 screen with no page scroll:
  video (small), waveform, transport, sync controls, and **at least ~15 grid
  rows**.
- The subtitle grid is the primary pane and absorbs all spare vertical space.
- Rarely-used tools are reachable but not permanently occupying space.

## Proposed layout

Fixed-viewport app frame (`100vh`, CSS grid, no body scroll):

```
┌──────────────────────────────────────────────────────────────────────┐
│ [Fix Subtitles | Sync Timing]   movie.mkv ▾  subs.srt ▾   [Download] │  header, one slim row
├───────────────────────────────┬──────────────────────────────────────┤
│                               │  AUTO SYNC  [Auto-sync from audio]   │
│   video (small, ~300px tall,  │  result: offset +0.100s · medium ⓘ  │
│   click to enlarge/overlay)   │  ──────────────────────────────────  │
│                               │  OFFSET/TWO-POINT (compact rows)     │
│                               │  FPS (collapsed by default)          │
├───────────────────────────────┴──────────────────────────────────────┤
│  waveform (full width, ~120px, doubles as seek bar)                  │
│  [Play] 00:00:00,000   -100ms +100ms -1s +1s   zoom: 10s 30s 2m All  │
├───────────────────────────────────────────────────────────────────────┤
│  SUBTITLE GRID  (flex: 1 — takes all remaining height)               │
│  header: 1283 lines · >25 CPS 14 · >30 CPS 3 · <1500ms 7 · max CPS…  │  ← Info panel becomes chips here
│  ┌──────────────────────────────────────────────────────────┐        │
│  │ rows … (internal scroll)                                 │        │
│  └──────────────────────────────────────────────────────────┘        │
│  selected-row editor (Show/Dur/Hide/CPS + text) docked at bottom     │
└───────────────────────────────────────────────────────────────────────┘
```

### Decisions per element

- **Video**: fixed small stage (~300px tall, letterboxed) in the top-left.
  It's a reference monitor, not the workspace. Add a size toggle
  (small ↔ large overlay) for when the user needs to read something on
  screen. Subtitle overlay text stays.
- **Header row**: mode tabs + loaded file chips (video, srt, encoding tag,
  remove buttons) + Download button. Kills the current tall drop zones once
  files are loaded — replacing a file goes through the chip menu; the big
  drop zones only show in the empty state.
- **Auto Sync**: one button + one result line. Move the explainer paragraph
  into a tooltip/`title`. Low-confidence warning stays inline (it matters).
- **Offset / Two-point**: keep in the right rail under Auto Sync, but
  compact: the subtitle selects are the widest element — give each point one
  row (select + times + Seek/Use).
- **FPS**: collapsed by default. Auto-sync sets these values itself now, so
  manual FPS is an escape hatch.
- **Info panel**: dissolve it. The threshold buttons (>N CPS, <N ms) become
  chips in the grid header — they already navigate grid rows, so they belong
  on the grid. Max/min stats go into a tooltip or small popover from a stats
  chip.
- **Scrub slider**: remove. The waveform in "All" zoom is the scrubber;
  keep the ±100ms/±1s nudge buttons and the timestamp readout.
- **Debug log**: remove from the layout. Reachable via a small "bug" icon
  button in the header (opens the existing Modal component with the log,
  monospace, scrollable, full history — also fixes the "can't see the start
  of the log" issue by raising/removing the line cap when shown in a modal).
- **Selected-row editor**: stays docked under the grid (current behavior is
  good) — it's the detail view for the selected row.

## Implementation notes

- Components are already split (`components/sync/*`), so this is mostly
  layout work in `VideoSync.tsx` + CSS in `index.html`:
  - App frame: `body.sync-page` gets `height: 100vh; overflow: hidden`;
    `.sync-workspace` becomes `display: grid; grid-template-rows: auto auto
    auto 1fr; grid-template-columns: minmax(480px, 55%) 1fr` (top zone), with
    waveform/transport/grid spanning both columns.
  - Grid scroll: `.sync-grid-table-wrap { flex: 1; overflow-y: auto }` inside
    a flex column section (mostly exists already — it just never gets height).
- New small components: `HeaderBar` (tabs + file chips + download), `LogModal`
  (reuse `Modal`); `InfoPanel` content merges into `SubtitleGrid` header.
- Keep all existing CSS class names where possible (project convention).
- Min supported width ~1100px; below that fall back to stacking (current
  behavior) — mobile is out of scope.
- The debug log line cap (`MAX_DEBUG_LOG_LINES` in `useMediaPlayback.ts`):
  raise to a few thousand when the modal is the only consumer, or keep
  head + tail.

## Phasing

1. **Phase 1 (core)** — ✅ done: fixed-viewport frame, small video stage
   (260px) beside a scrollable rail, waveform/transport/grid full-width with
   the grid taking remaining height (~9 rows at 1440×900), zoom buttons
   overlaid on the waveform, debug log → modal (full history, 4000-line cap),
   scrub slider removed.
2. **Phase 2** — ✅ done: file bar with the .srt chip (encoding tag, remove)
   + Download + Debug Log replaces the rail drop zone; .srt/video files can
   be dropped anywhere on the workspace; Info panel dissolved into grid-header
   chips; FPS collapsed by default; Auto Sync compacted to one row with the
   result inline; video stage down to 220px.
3. **Phase 3 (polish)** — ✅ done: Enlarge/Shrink toggle on the video stage
   (fixed overlay with backdrop, same element so playback never interrupts,
   Esc closes); waveform back to 96px with drag-to-scrub (window frozen
   during the drag so the view doesn't slide under the cursor); keyboard
   cheat-sheet modal behind a Shortcuts button and the `?` key.
