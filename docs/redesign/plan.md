# ProperNotes redesign: implementation backlog

> **Note:** this redesign was written when the app was called Quill. Its layout, wording and interaction
> changes still apply, but its look (ultramarine ink, the pen-nib icon) was replaced by the ProperNotes brand:
> warm paper, a deep-teal accent, a navy-leather sidebar and the notebook mark. The brand tokens are in
> [apps/site/tokens.css](../../apps/site/tokens.css).

The visual proposal, with mock-ups, is [index.html](index.html) (also published at
https://claude.ai/artifact/EUwubX2CuNLEFjpsPR9bZE). This file is the short version for building it.

**Goal:** stop looking like Apple Notes without moving any panes. Keep the three panes, folders, "first line
is the title", offline sync and flags. Remove the yellow, round checkboxes, the centred date, Apple's labels
and the notepad icon.

## Tokens (replace the `:root` blocks at the top of `apps/web/src/styles.css`)

| Token | Paper (light) | Midnight (dark) | Use |
|---|---|---|---|
| paper | `#ffffff` | `#161a27` | editor, selected note row, sheets |
| desk | `#f4f3ef` | `#10131f` | note list |
| cover | `#18214d` | `#0a0d1a` | sidebar / iPhone folders screen (dark in both modes) |
| ink | `#171b2c` | `#eceae3` | text |
| muted | `#6a6e7c` | `#8d92a5` | secondary text |
| line | `#e5e4de` | `#252b3d` | hairlines |
| accent (ultramarine) | `#2d47d6` | `#8c9eff` | actions, caret, checks |
| wash | `#e9ecfb` | `rgba(140,158,255,.15)` | selected/pressed backgrounds |
| flag red (vermilion) | `#e0442f` | `#ff6b57` | |
| flag yellow (saffron) | `#b97c06` | `#f4b740` | |
| flag green (jade) | `#23935f` | `#4cc98a` | also "ok" |

Text on the cover: `#e8ebf7`, muted `#98a1c6`, selected row `rgba(255,255,255,.11)`.
Folder inks (light / dark): ultramarine `#2d47d6/#8c9eff`, oxblood `#9b2c3a/#f07a88`, teal `#0c717a/#4fc3cc`,
plum `#7a3f98/#c795e6`, moss `#4d7a2e/#92c76b`, sepia `#8a5a2b/#dda56e`, slate `#4a5568/#a7b0c2`,
rose `#b4235a/#f27aa6`. All pass 4.5:1 on paper and desk; today's `#c99400` accent is 2.6:1.

Titles: Fraunces 600 (OFL), self-hosted woff2 under `apps/web/public/fonts/` (workbox already caches woff2).
UI stays on the system font.

Also update `theme-color` in `apps/web/index.html`, the manifest colours in `apps/web/vite.config.ts`, and
`ios.backgroundColor` in `apps/web/capacitor.config.ts`.

## Phase 1: Reskin (about a day, no data changes)

- **Ink palette + Midnight**: tokens above.
- **Deep-ink cover**: `.sidebar` uses the cover colours. Folder rows show an ink dot, not `FolderIcon`.
  `SyncPill` dot becomes a drop (full = synced, half = syncing, hollow vermilion = offline).
- **Fraunces titles**: `.note-title`, `.tiptap h1–h3`, `.brand`, `.list-title h1`, `.sheet-header h2`.
- **Lifted selection**: `.note-item.selected` is paper-coloured, extends over the list's right border
  (negative right margin) and joins the editor; no fill colour. Drop the row separators.
- **Ink checklists**: rounded-square boxes (6px radius); the check is an SVG stroke drawn with
  `stroke-dashoffset`; checked text gets an accent line animated with `background-size` instead of
  `line-through`. Flags become a 5×15px tab in the left margin (`li[data-priority]::before`) instead of a
  coloured ring; drop the bold. Respect `prefers-reduced-motion`.
- **ProperNotes' own words** (`App.tsx`, `Editor.tsx`): All Notes → Everything, Notes → Unfiled,
  Recently Deleted → Trash, Previous 7 Days → This week, Previous 30 Days → Earlier this month,
  "Select a note" → "Pick a note, or press ⌘N", "No additional text" → "Just a title, so far".
  Update the README screenshots.

## Phase 2: Feel (two to three days, no data changes)

- **Own menus, dialogs and Undo**: replace the 9 `prompt()`/`confirm()` calls and the 2 native selects
  (`FolderMenu`, the editor's folder select). Inline folder naming in the sidebar, a "Move to" menu with
  ink dots, an Undo toast for trash/move/folder delete. Keep an in-app confirm for the irreversible ones
  (delete forever, empty trash, delete account, replace or turn off the connector link).
- **Floating capsule + footer**: the format bar becomes a floating pill that fades while typing; on phones
  it floats above the keyboard instead of a full-width bottom bar. Move the date to a footer:
  "Edited 10:42 AM · 34 words · Synced".
- **Find or start from one field**: the search field creates a note on Return when no title matches
  (in the current folder), ⌘Return creates without opening, `[ ]` prefix makes a checklist. On phones the
  field sits at the bottom of the list.
- **Nib icon**: `public/icon.svg`, `icon-512.png`, iOS `AppIcon.appiconset` and `Splash.imageset`.

## Phase 3: Power (about a week, no schema changes)

- **Rows show contents**: checklist progress ring ("3 of 7"), flag tabs, folder ink dot, assistant badge.
  Pinned notes become a shelf of cards. Add a `noteStats(html)` helper in `packages/shared`.
- **Flagged view**: new scope listing every flagged item across notes, grouped red/yellow/green; tick
  items in place (edit the note body, then `saveNoteBody`), tap to open the note at that item.
- **Command bar (⌘K)**: notes, folders, and actions (new note in…, pin, move, Work Offline).
- **Folder inks, derived**: pick an ink from the folder id; set `--accent`/`--wash` on `.app` for the
  current folder or the open note's folder. Everything and smart views stay ultramarine.

## Phase 4: Data

- **Assistant activity**: add `editedBy` (e.g. `"claude" | "chatgpt" | null`) to `Note` in
  `packages/shared`, set it in the MCP write tools in `apps/server/src/mcp.ts` (from the MCP client info),
  clear it on device edits, add a server migration and sync support. UI: badge on rows, a
  "From assistants" view with unread dots, "Claude changed this note 3 min ago" in the footer.
- **Folder ink picker**: add `color` to `Folder`, with a migration and sync; fall back to the derived ink.
