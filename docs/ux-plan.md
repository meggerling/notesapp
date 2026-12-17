# ProperNotes — UX, Design System & Interaction Plan

_December 2026. Scope: the web app (`apps/web`), which is also the iPhone app (Capacitor) and the Mac app (Electron)._

## Summary

ProperNotes' foundations (offline-first sync, three-pane structure, list flags with auto-sort) are strong, and the
redesign has given it its own look, its own dialogs and menus, Undo toasts and a ⌘K command bar. What still holds
it back is interaction: **almost no app-level keyboard shortcuts**, several shortcuts that collide or steal standard
text keys, no keyboard or touch power in the note list, list management that stops at check/flag/drag, and checked
items that still "teleport" when the list re-sorts.

The plan, in one paragraph: build a small design system (**"ProperNotes UI"**) on **Base UI** primitives,
**Motion** for animation and the redesign's **CSS design tokens**, drive everything from **one command
registry** so every action has a button, a shortcut, a menu entry and a command-palette entry, adopt **Apple
Notes' keyboard map** as the baseline (with browser-safe variants on the web), make **lists the fastest thing in
the app** (check all, delete checked, collapse completed, progress counts, swipe-to-indent, animated sorting),
and give iPhone real native behaviors (toolbar above the keyboard, swipe back, swipe actions, long-press menus,
haptics).

Delivery is seven phases (0–6, about 12 weeks of focused work) plus a backlog, starting with a few days of quick wins that
fix the worst problems immediately. See [§8](#8-roadmap).

### How this fits with the other plans in `docs/`

| Plan | Covers | Relationship to this one |
|---|---|---|
| [roadmap.md](roadmap.md) | Product scope: data safety, CRDT note bodies, capture, AI, import, sharing | This plan details its "feels native", "writing feels great" and keyboard items. Its CRDT decision constrains list sorting (see §12). |
| [redesign/plan.md](redesign/plan.md) | Visual identity: ink palette, Paper/Midnight themes, Fraunces titles, ProperNotes' own wording, new checkbox and flag styling | **Complementary.** That plan decides how ProperNotes *looks*; this one decides how it *behaves* and how components are built. Its tokens slot into the token roles in §4.3. Its "Feel" phase (own menus and dialogs, Undo toast, format bar above the keyboard) and "⌘K command bar" are the same work as this plan's Phases 0–2: build them once, on the components and command registry described here. |

Where the plans differ, this one defers to the redesign on **visual values and wording** (palette, fonts,
labels like "Everything" and "Trash", flag tabs instead of dots) and to the roadmap on **data and sync**.

### Decisions (Dec 15, 2026)

1. **Visual direction: the redesign** (Paper/Midnight, ultramarine, deep-ink cover, Fraunces titles). Since
   the ProperNotes rebrand on main (merged Dec 16, 2026), the same tokens carry its colours instead: warm paper,
   a deep-teal accent and a navy-leather cover (`apps/web/src/ui/tokens.css`).
2. **Component library: Base UI.**
3. **Flags stay on ⌥⌘1/2/3/0**; text styles move to Apple's ⇧⌘T/H/J/B.
4. **Single-key shortcuts on by default** (list or sidebar focused only, with an off switch in Settings).

### Status: what the redesign already shipped (commit `91b28e4`)

The audit in §1 was written before the redesign merged. It has since closed several gaps:

| Audit gap | Status |
|---|---|
| 4. Browser `prompt()`/`confirm()` and native selects | **Done.** `ui.tsx` has ProperNotes' own `confirmDialog()`, `Menu` and inline folder naming. |
| 5. No undo for delete | **Done** for trash, move and folder delete (`toast(message, undo)`). |
| 8. Format bar behind the iPhone keyboard | **Done in CSS** (`useKeyboardInset` + `--kb`); confirm on a device. Handle size/edge and haptics remain. |
| 9. Contrast | **Done.** The redesign palette passes 4.5:1. |
| 7. Motion | **Partly.** Some transitions and a `prefers-reduced-motion` block; no list re-sort or pane animation yet. |
| 1. App-level shortcuts | **Partly.** ⌘K command bar and ⌥⌘N new note only. |
| 3. Shortcuts in tooltips | **Partly.** Bold and Italic show them. |
| 13. List progress | **Partly.** Rows show checklist progress and flags; there's a Flagged view. Check all / delete checked etc. remain. |
| 2, 6, 10–12, 14, 15 | Still open. |

So the work ahead is less "replace popups" and more **keyboard, lists, editor and iPhone feel**, plus moving the
hand-built `ui.tsx` and `CommandBar.tsx` onto Base UI and one command registry without changing their call sites.

---

## 1. Where ProperNotes is today

### Keep (already good)

- Offline-first behavior and the honest sync pill (`App.tsx` `SyncPill`).
- Apple Notes structure: folders → list → editor; date groups; pinned section; Recently Deleted with 30-day purge.
- List flags with auto-sort, "move checked to bottom", drag handle, item menu (`listTools.ts`). This is already
  beyond what Apple Notes offers.
- Dark mode, safe-area handling, system font.

### Gaps found in the audit

| # | Area | What happens today | Where |
|---|---|---|---|
| 1 | Keyboard | **No app-level shortcuts at all.** You can't create a note, search, switch notes, move between panes, pin or delete from the keyboard. Only TipTap's built-in keys and the list tools' keys work. | `App.tsx` (no key handling) |
| 2 | Keyboard | **Same keys, two meanings.** ⌥⌘1/2/3/0 flag a list item red/yellow/green/clear *inside a list*, but set Heading 1/2/3/body *outside a list* (TipTap defaults). ⇧⌘↑/↓ move list items, which **steals the standard "select to start/end of document"** text shortcut. ⌘↵ inserts a line break instead of ticking a checkbox. | `listTools.ts:245–255`, TipTap Heading/Paragraph/HardBreak |
| 3 | Discoverability | Toolbar tooltips show the name only, never the shortcut. Tab/⇧Tab indent works but nothing says so, and an iPhone has no Tab key. | `Editor.tsx:183` |
| 4 | Dialogs | Core flows use the browser's `prompt()`/`confirm()`: new folder, rename, delete folder, empty trash, delete forever, sign out. They block the app, ignore the theme and look foreign on iPhone and Mac. Folder actions are a native `<select>` styled as "•••". | `App.tsx:144,229,255–276`, `Editor.tsx:104` |
| 5 | Safety | Deleting a note has no undo. It disappears; getting it back means finding Recently Deleted. | `Editor.tsx:141` |
| 6 | Note list | No arrow-key navigation, multi-select, right-click/long-press menu, swipe actions or drag-into-folder. Folders can't be reordered, nested, colored or renamed inline. | `App.tsx` `NoteList`, `Sidebar` |
| 7 | Motion | Effectively none (4 transitions in 1,088 lines of CSS). On iPhone, panes swap instantly via `display:none`. Menus and sheets pop in. When you check or flag an item the list re-sorts and **the item teleports**; pinning teleports a note between sections. | `styles.css:116–131` |
| 8 | iPhone | The format bar is `position: fixed; bottom: 0` and the app uses neither `@capacitor/keyboard` nor `visualViewport`, so it is very likely **hidden behind the keyboard while typing** (verify on device). The list drag handle is 18×24 px and sits ~4 px from the screen edge, inside iOS's back-swipe zone and under the 44 pt minimum touch target. Checkboxes are 20 px. No haptics. | `styles.css:136`, `listTools.ts:417` |
| 9 | Contrast | Light mode fails WCAG AA: accent text `#c99400` is **2.6:1** (needs 4.5:1), muted text `#86868b` is **3.2–3.5:1** and only **2.5:1** on a selected note, the yellow flag ring is **1.7:1** (needs 3:1). Dark mode passes. | `styles.css:2–16, 921–924` |
| 10 | Note list | Snippets show raw flag emoji ("🔴 Water plants 🟡 Bread…") because previews are built from the Markdown-style plain text. | `shared/src/index.ts` `noteSnippet` |
| 11 | Search | Substring match that re-converts every note's HTML on every keystroke; no highlighted matches, no jump-to-match, no operators, no recent searches. | `App.tsx:61–72` |
| 12 | Editor | No numbered-list, indent/outdent, undo/redo, link, highlight, quote, divider or collapsible-section controls. No slash menu, no selection toolbar. | `Editor.tsx` `FormatBar` |
| 13 | Lists | No check all / uncheck all / delete checked, no "3 of 7 done", no collapsing of completed items, no bulk "turn into". | `listTools.ts` |
| 14 | Hygiene | Empty "New Note"s pile up if the app closes before you switch away (discarding only happens on switching notes). | `actions.ts:47`, `App.tsx:85` |
| 15 | Accessibility | Note list and folders are plain buttons (not a listbox/tree); no `aria-selected`/`aria-current`; no live region for sync status. | `App.tsx` |

---

## 2. What the best apps do

Four research passes covered Apple Notes (macOS/iOS 27), Bear 2, Craft, Evernote 11, Notion, Obsidian,
Google Keep, Todoist, OneNote, UpNote, Linear, Things 3, Superhuman, Raycast, Apple's Human Interface Guidelines
and current animation practice. Sources are listed in [§13](#13-sources).

### 2.1 What ProperNotes borrows from each

| App | Known for | What ProperNotes takes |
|---|---|---|
| **Apple Notes** | The baseline ProperNotes imitates | Its **Mac keymap** (⇧⌘L checklist, ⇧⌘U check item, ⌃⌘↑/↓ move item, ⇧⌘T/H/J/B styles). Checklist menu: **Check All, Uncheck All, Delete Checked, sort checked**. **⌘-click a checkbox to toggle all.** iPhone: **swipe an item right/left to indent/outdent**, swipe a note right to pin and left to delete, long-press menus, a scrollable format strip above the keyboard. Collapsible sections under headings, highlight colors, `>>` note links, tags + Smart Folders, list sort options (edited/created/title, group by date). |
| **Bear 2** | Typography and calm, fast UI | Live Markdown shortcuts; **a "Todo" view and per-note todo progress** in the note list; ←/→ to move between panes; ⇧⌘P pin, ⌘⌫ delete; nested `#tags`; table of contents from headings. |
| **Craft** | Blocks, slash menu, polish | A slash menu that **converts** the current block as well as inserting new ones; **Move to top/bottom**; iPhone **swipe while editing to indent/outdent**; floating selection toolbar; `[]` / `[x]` typed to-dos. |
| **Notion** | Blocks and slash commands | **⌘↵ toggles a to-do**; the ⋮⋮ handle menu (Turn into, Duplicate, Move, Delete); slash menu with **recently used first**; typed shortcuts (`[]`, `1.`, `>`, `---`). |
| **Obsidian** | Power-user navigation | Quick switcher that **shows recent notes when empty and creates a note when nothing matches**; command palette with recent and pinned commands; **searchable, rebindable hotkeys**. A cautionary tale: a 2026 update changed how "move line" treats nested list items and users revolted. Decide the behavior up front. |
| **Evernote** | Search and tasks | **Search operators** like `todo:false` (notes with open to-dos) and saved searches. Avoid what reviewers punish: paywalled basics, AI pushed everywhere, slow loads. |
| **Google Keep** | Simple lists | "Uncheck all", "Delete checked items", "Move checked to bottom"; drag an item right to indent. |
| **Todoist** | Quick capture | **Natural-language dates** ("tom morning") shown as a highlighted token you can click to undo; **keyboard pick-up-and-move** (⇧Space, arrows, Space). |
| **Linear** | Keyboard-first, fast | **One command system** behind shortcuts, ⌘K and right-click menus; ⌘K is contextual and shows each command's shortcut; **⌘K with text selected makes a link**; `?` shortcut sheet; single-key shortcuts when a list has focus; X to select, ⇧-click range; **undo instead of confirm**; optimistic UI. |
| **Things 3** | Delight and motion | "Just start typing" to jump (type travel); Quick Entry from anywhere; calm, purposeful motion. |
| **Superhuman / Raycast** | Teaching shortcuts | Shortcuts **shown in tooltips and palette rows**, plus gentle "next time, press E" hints. Superhuman found onboarding tours "yielded zero impact". Raycast's action panel: Enter = primary action, ⌘↵ = secondary. |

### 2.2 Conventions users expect without reading docs

- ⌘B/I/U, ⌘K link, ⌘N new note, ⌘F find, ⌘Z/⇧⌘Z undo/redo, Tab/⇧Tab indent.
- Typing `- `, `* `, `1. `, `[] ` at the start of a line makes a list; `---` makes a divider.
- Move an item with ⌘ + modifier + ↑/↓ (Apple uses ⌃⌘, Bear and Craft use ⌥⌘). Supporting both is cheap.
- A fuzzy quick-open (⌘K/⌘P) and a `/` menu.
- On iPhone: drag to reorder, swipe right/left on a list item to indent/outdent, swipe actions on note rows,
  long-press for a menu, swipe from the left edge to go back.
- Delete is undoable.

### 2.3 What to avoid

- Animating keyboard-driven or very frequent actions (switching notes, j/k). It makes the app feel slow.
- Single-key shortcuts that fire while typing or that can't be turned off (WCAG 2.1.4).
- Repurposing standard text shortcuts (ProperNotes' current ⇧⌘↑/↓ does this).
- Commands that exist only in the palette; everything needs a visible path too.
- Database-style pages, per-block colors everywhere, dashboard widgets, big template galleries, AI sprinkled
  through the UI (ProperNotes' MCP connector already covers AI well).

---

## 3. Design principles for ProperNotes

1. **Every action has a click, a shortcut and a palette entry.** One registry of commands feeds all three, plus
   right-click menus, the Mac menu bar and the shortcut sheet. Nothing is keyboard-only or mouse-only; nothing is
   defined twice.
2. **Undo, don't ask.** Do the thing and offer Undo (toast + ⌘Z). Confirm only what can't be undone
   (empty Recently Deleted, delete forever, delete account).
3. **Motion explains, never decorates.** Animate to show where something went: a checked item sliding to the
   bottom, a pinned note rising into Pinned, a pane pushing in. Keep it short (≤ 250 ms on desktop),
   interruptible, and skip it for keyboard actions and under Reduce Motion.
4. **Native on each platform.** Mac conventions in the Mac app (menu bar, ⌘N), iOS conventions on iPhone
   (swipe back, swipe actions, long-press, toolbar above the keyboard, haptics), browser-safe keys on the web.
5. **Lists are first-class.** Building, ordering, checking and cleaning up lists is the fastest thing in the app,
   by keyboard and by touch.
6. **Quiet by default, powerful on demand.** The UI stays as calm as Apple Notes; power appears on hover,
   selection, `/`, ⌘K and right-click.

---

## 4. Design system: "ProperNotes UI"

### 4.1 Approach

A "tried and true design system" here means three proven layers, each doing one job:

| Layer | Choice | Job |
|---|---|---|
| **Conventions** | Apple Human Interface Guidelines | Layout, wording, menus, shortcuts, touch targets, motion feel. ProperNotes is an Apple Notes–style app; HIG is the right rulebook. |
| **Behavior** | **Base UI** primitives | Accessible, keyboard-complete, touch-aware components (menus, context menus, dialogs, popovers, tooltips, toasts, sheets). Unstyled, so they take ProperNotes' look. |
| **Look** | ProperNotes' own **CSS tokens** | Colors, type, spacing, radii, elevation and motion as CSS custom properties, light and dark. |
| **Movement** | **Motion** | Layout (FLIP) animations for lists, enter/exit, springs for gestures, reduced-motion handling. |

**Not adopting shadcn/ui or Tailwind.** shadcn requires Tailwind and the app is ~1,100 lines of clean plain CSS;
converting would cost weeks for no user benefit. shadcn's Base UI component source is still a useful reference
for structure and accessibility details.

### 4.2 Stack (versions checked on npm, Dec 15 2026)

| Need | Pick | Size (gzip) | Why | Rejected |
|---|---|---|---|---|
| Primitives | `@base-ui/react` 1.9 (MIT) | tree-shaken per component | Has every component ProperNotes needs, including **ContextMenu with touch long-press**, **Drawer** (iOS-style sheet with snap points and keyboard handling), **Toast with an action slot** (Undo), Toolbar, Autocomplete. Stable since 1.0 (Dec 2025), monthly releases. Styled by data-attributes, so plain CSS works. | Radix (no Drawer/Combobox; shadcn moved its default to Base UI), React Aria (excellent but no ContextMenu component, Toast unstable, heavier to restyle), Ark UI (6.0 churn) |
| Animation | `motion` 15 (MIT), via `LazyMotion` + `m` | ~5 KB + 24 KB on first animation | Layout animations for re-sorting lists, AnimatePresence for enter/exit, springs, `MotionConfig reducedMotion="user"`. | — |
| Desktop pane transitions | React 19.3 `<ViewTransition>` | 0 | Native, cheap, good for discrete swaps on Mac/web. **Not** for iOS push/pop (can't follow a swipe-back finger). | — |
| Command palette | Base UI `Dialog` + `Autocomplete`, ProperNotes' own ranking | 0 extra | ProperNotes owns the registry already; avoids a dormant dependency. | `cmdk` (no release since Mar 2025, pulls in Radix), `kbar` (own registry duplicates ours) |
| Toasts | Base UI `Toast` | 0 extra | Undo action; can be fired from outside React (after Dexie writes). | Sonner (fine, but a second styling system) |
| Sheets | Base UI `Drawer` | 0 extra | Snap points, swipe to dismiss. | Vaul (marked unmaintained) |
| Drag & drop (note list, folders) | `@dnd-kit/react` 0.5 (MIT) | ~34 KB | Pointer-event based, the same code on web/iOS/Mac; tunable touch activation; drop-into-folder targets. **0.x: pin the version.** | Pragmatic DnD (iOS behavior controlled by the system), Motion Reorder (single list only) |
| Drag in the editor | Keep ProperNotes' own list handle; add `@tiptap/extension-drag-handle-react` 3.35 (MIT) for other blocks | small | The custom list handle already respects flag groups. | — |
| Shortcuts | `tinykeys` 4 (MIT) + ProperNotes registry | ~1 KB | `$mod` (⌘/Ctrl), sequences ("g a"), scoped to elements. | react-hotkeys-hook (fine), TanStack Hotkeys (beta) |
| Editor additions | TipTap 3.35 (all MIT): `@tiptap/suggestion` (slash menu, note links), `@tiptap/extension-details` (collapsible sections), `-highlight`, `-typography`, BubbleMenu from `@tiptap/react/menus`; later `-table`, `-image`, `-file-handler` | per extension | All free; the only paid TipTap pieces (AI, comments, their slash-menu UI kit) aren't needed. | — |
| Long lists | `content-visibility: auto` first; `@tanstack/react-virtual` 3 if profiling demands | 0 / 12 KB | Most people have hundreds of notes, not tens of thousands. | — |
| iOS native | `@capacitor/keyboard@8`, `@capacitor/haptics@8`, `@capacitor/status-bar@8` | — | Toolbar above the keyboard, haptics, status bar style. **Install with `@8`: npm's `latest` is now Capacitor 9.** | — |
| Icons | `lucide-react` (ISC), tree-shaken | ~1 KB per icon | Same 24-px, round-stroke style as today's hand-drawn icons, with the ~40 more the plan needs. | — |

Budget: the additions above come to roughly **60–80 KB gzipped**, loaded lazily where possible (palette, drag
and drop and Motion's layout features load on first use).

### 4.3 Tokens

**Decided: the redesign's palette.** Its color tokens already exist at the top of `styles.css` (`--paper`,
`--desk`, `--cover`, `--surface`, `--text`, `--muted`, `--line`, `--accent`, `--on-accent`, `--wash`, flag and
folder inks, toast colors) in Paper and Midnight variants, and they pass contrast. **Keep those names**; they're
ProperNotes' vocabulary now. Phase 1 moves the token blocks into `src/ui/tokens.css` and adds what's missing:

| Add | Why |
|---|---|
| `--focus-ring` (a distinct, ≥ 3:1 color, e.g. the accent at full strength with a 2 px offset) | Keyboard focus must be visible everywhere once the app is keyboard-driven. |
| `--selection-text-muted` | Secondary text on a selected row stays ≥ 4.5:1. |
| Typography, spacing, radius, elevation, layer, motion tokens (below) | Today these are hard-coded per rule. |

A small test (`tokens.test.ts`) parses the token blocks and asserts every text/surface pair ≥ 4.5:1 and every
UI/surface pair ≥ 3:1 in Paper and Midnight, so contrast can't regress.

**Typography** (system font for UI, Fraunces for titles as the redesign set; sizes in px, matching Apple's text styles):

| Token | Size / line height / weight | Use |
|---|---|---|
| `--type-title` | 28 / 1.2 / 700, −0.02em | Note title (H1) |
| `--type-heading` | 21 / 1.3 / 650 | Heading (H2) |
| `--type-subheading` | 17 / 1.35 / 650 | Subheading (H3) |
| `--type-body` | 16 / 1.55 / 400 | Note body (user-adjustable: 14–20) |
| `--type-list-title` | 15 / 1.3 / 650 | Note row title |
| `--type-callout` | 14 / 1.4 / 400 | Menus, settings rows |
| `--type-footnote` | 13 / 1.35 / 400 | Snippets, dates, section headers |
| `--type-caption` | 12 / 1.3 / 500 | Counts, badges, shortcut hints (tabular numbers) |

**Spacing:** 4-pt scale `--space-1…8` = 2, 4, 8, 12, 16, 20, 24, 32 px.
**Radius:** `--radius-sm` 6 (chips, kbd), `--radius-md` 8 (buttons), `--radius-lg` 10 (rows, inputs),
`--radius-xl` 14 (menus, popovers), `--radius-2xl` 20 (sheets, dialogs), `--radius-full`.
**Elevation:** `--shadow-1` (hairline + 1 px, rows on drag), `--shadow-2` (menus, popovers),
`--shadow-3` (sheets, dialogs, palette).
**Layers:** `--z-sticky 10`, `--z-sheet 40`, `--z-dropdown 50`, `--z-dialog 70`, `--z-toast 80`, `--z-tooltip 90`.
Sheets sit below dropdowns (changed in Phase 1) so a menu opened inside a sheet shows above it.
**Touch targets:** `@media (pointer: coarse)` raises every interactive element to ≥ 44 × 44 px (hit area can
extend past the visual).

### 4.4 Motion spec

Tokens: `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-in-out: cubic-bezier(0.65, 0, 0.35, 1)`,
`--ease-ios: cubic-bezier(0.32, 0.72, 0, 1)`, `--dur-fast: 120ms`, `--dur-base: 180ms`, `--dur-slow: 250ms`,
`--dur-sheet: 450ms`. Motion springs: `spring.layout = { type: "spring", duration: 0.35, bounce: 0 }`,
`spring.gesture = { type: "spring", duration: 0.5, bounce: 0.15 }`.

| Interaction | Duration | Easing | Notes |
|---|---|---|---|
| Anything triggered by the keyboard (switch note, j/k, palette open, keyboard reorder) | **0** | — | Move instantly; a keyboard reorder briefly tints the moved row instead. |
| Hover states | 0–120 ms | ease | Only on `(hover: hover)` devices. |
| Button press | 120 ms | `--ease-out` | `scale(0.97)` on `:active`; never scale from 0. |
| Tooltip | 150 ms after a 500 ms delay | `--ease-out` | Once one is open, neighbors open instantly (no delay, no animation). |
| Menu, context menu, popover | 180 ms in / 140 ms out | `--ease-out` | From `scale(0.96)` + fade, `transform-origin` at the trigger. |
| Dialog, command palette | 200 ms (palette: 0 when opened by keyboard) | `--ease-out` | From `scale(0.96)`. |
| iPhone sheet (Drawer) | 450 ms | `--ease-ios` | Follows the finger; flick to dismiss. |
| iPhone push / pop (list ↔ note) | 450–500 ms | `--ease-ios` / gesture spring | New page from the right, old page shifts −30%; must track an edge swipe and be interruptible. |
| Desktop pane / sidebar collapse | 250 ms | `--ease-in-out` | Animate `transform`, not `width`. |
| List re-sort (check sinks, flag rises, pin moves) | 250–350 ms | `spring.layout` | FLIP (transform only). |
| Checkbox tick | 150 ms | `--ease-out` | Tick draws in; then a **settle delay of ~700 ms** before the item slides, and checks in quick succession reset the timer so items move together. |
| New/removed row in the note list | 200 ms | `--ease-out` | Fade + slide 8 px; removal collapses its height via FLIP on the rows below. |
| Drag lift / drop | follows pointer, then `spring.gesture` | — | Lift: `scale(1.02)` + `--shadow-2` + haptic. |
| Toast | 300 ms in / 200 ms out | `--ease-out` | Slide 100% from the bottom. |

Rules: animate only `transform` and `opacity` (layout properties jank in WKWebView); every animation is
interruptible; `prefers-reduced-motion` replaces movement with fades (opacity and color stay); a hidden
setting slows all motion ×5 for review.

### 4.5 Component inventory

Built once in `src/ui/`, styled with tokens, used everywhere:

| Component | Built on | Replaces / used for |
|---|---|---|
| `Button`, `IconButton`, `ToggleButton` | native + tokens | All buttons; `IconButton` takes a command id and renders its tooltip with the shortcut. |
| `Tooltip` | Base UI Tooltip | "Bold ⌘B" hints. |
| `Menu`, `MenuItem`, `MenuCheckboxItem`, `MenuSub`, `Kbd` | Base UI Menu | "•••" note menu, folder menu (replaces the `<select>`), checklist menu, sort/view menu. |
| `ContextMenu` | Base UI ContextMenu (500 ms long-press on touch) | Right-click / long-press on notes, folders, list items. Native menus in the Mac app (see §9.2). |
| `Popover` | Base UI Popover | Aa format panel (desktop), flag picker, sync details. |
| `Dialog`, `AlertDialog` | Base UI | New/rename folder (desktop fallback), confirmations that can't be undone. |
| `Sheet` | Base UI Drawer | iPhone: Move to folder, Aa format panel, Settings, note actions. |
| `Toast` + `useUndoToast()` | Base UI Toast | Undo after delete/move/bulk ops; sync errors. |
| `CommandPalette` | Base UI Dialog + Autocomplete | ⌘K / ⌘P. |
| `InlineRename` | native input | Folder names in the sidebar. |
| `SegmentedControl`, `Switch` | Base UI ToggleGroup / Switch | Settings, view options. |
| `Toolbar` | Base UI Toolbar | Format bar and iPhone keyboard strip (arrow-key navigation between buttons). |
| `SwipeRow` | Motion drag | iPhone note rows (swipe actions) and checklist items (swipe to indent). |
| `EmptyState` | tokens | "No notes in Recipes · New Note ⌘N". |

---

## 5. Interaction architecture

### 5.1 One command registry

Today commands are scattered across `onClick`s, TipTap `addKeyboardShortcuts` and menus. Introduce
`apps/web/src/commands/`:

```ts
// commands/registry.ts
export interface Command {
  id: string;                     // "note.new", "list.checkAll", "format.title"
  title: string;                  // "New Note"
  group: "Note" | "Edit" | "Format" | "List" | "Go" | "View" | "Folder" | "App";
  keys?: string[];                // ["$mod+n"]; see §7.1 for platform variants
  keysWeb?: string[];             // browser-safe override, e.g. ["$mod+Alt+n"]
  listKey?: string;               // single key when the note list or sidebar has focus, e.g. "n"
  icon?: IconName;
  when?: (ctx: CommandContext) => boolean;     // enabled/visible
  checked?: (ctx: CommandContext) => boolean;  // toggles (Bold, Pinned)
  run: (ctx: CommandContext, arg?: unknown) => void | Promise<void>;
}
export interface CommandContext {
  pane: "sidebar" | "list" | "editor";
  editor?: TiptapEditor;          // when a note is open
  note?: LocalNote;               // the open note
  selection: string[];            // selected note ids (multi-select)
  scope: Scope;                   // current folder / All / Trash
  platform: "web" | "pwa" | "mac" | "ios";
}
```

Everything reads the same registry:

| Consumer | How it uses commands |
|---|---|
| Keyboard | One `tinykeys` listener resolves keys → command. Editor commands are also registered as a TipTap extension so ProseMirror sees them first and they respect the cursor position. |
| Command palette | Lists commands whose `when` is true, grouped, each row showing its shortcut; also notes and folders. |
| Toolbars | `<CommandButton id="format.bold" />` renders icon, `aria-pressed` from `checked`, tooltip "Bold ⌘B". |
| Menus | Built from id arrays: `noteMenu = ["note.pin", "note.moveTo", "note.duplicate", "note.copyLink", "-", "note.trash"]`. |
| Mac menu bar | Renderer sends the menu model (ids, titles, accelerators, enabled/checked) to Electron over IPC; clicks send the id back. |
| Help sheet | `?` / ⌘/ renders the registry as a searchable shortcut reference. |
| Settings (later) | Rebind shortcuts (Obsidian-style searchable list), stored per device. |

### 5.2 Focus model (panes)

- Three focus regions: **Sidebar**, **Note list**, **Editor**. The active region shows a subtle indicator.
- When not editing text: ←/→ move between regions (Bear), Tab cycles them (Apple). **Esc** in the editor returns
  focus to the note list with the note still selected. **Return** in the list puts the cursor in the note.
- Within the list and sidebar: ↑/↓ (and j/k) move; Home/End; typing letters jumps to a matching title (type travel).
- Roles: sidebar = `tree` (folders can nest later), note list = `listbox` with `aria-multiselectable`, roving
  `tabindex` so Tab moves between regions instead of through every row.

### 5.3 Selection model (note list)

- Click = select and open. ⌘-click = add/remove. ⇧-click and ⇧↑/↓ = range. ⌘A (list focused) = all. Esc = clear.
- With 2+ selected, the editor pane shows a **selection summary** ("3 notes selected") with Move to…, Pin and
  Delete. The same actions are in the right-click menu and the palette, and they act on the whole selection.

### 5.4 Undo model

- **Editor:** ProseMirror history (already there). Add visible Undo/Redo buttons to the iPhone toolbar.
- **App actions** (trash, move, pin, delete folder, bulk ops, Delete Checked): each returns its inverse, pushed on
  an app-level undo stack, with a toast "Note deleted · Undo". ⌘Z outside the editor undoes the last app action.
  Undo toasts stay 6 s, pause on hover/focus/hidden tab, and are announced politely to screen readers. Undo never
  lives only in the toast.
- Confirmation dialogs remain only for Empty Recently Deleted, Delete Forever, Delete Account and Sign Out with
  unsynced changes, as styled `AlertDialog`s.

---

## 6. Features by area

Priority: **P1** = needed for the redesign to feel right, **P2** = strong improvement, **P3** = later.

### 6.1 Command palette and quick switcher — P1

- **⌘K** opens the palette. Empty: recent notes, then suggested commands for the context (e.g. list commands
  when the cursor is in a checklist). Typing: fuzzy-matched notes, folders and commands in one ranked list.
  `>` restricts to commands. Each command row shows its shortcut on the right. Recently used commands rank first.
- **⌘P** opens it in "Go to note" mode (notes only). Enter opens; **⌘↵ creates a new note with the typed title**
  when nothing matches (Obsidian). ↓ then Enter flips to the previous note.
- With text selected in the editor, ⌘K is **Add Link** instead (Apple Notes, Linear).
- Clicking the palette button (toolbar) opens it anchored as a dropdown; via keyboard it appears centered and
  instantly.

### 6.2 Menus — P1

- **Note "•••" menu** in the editor toolbar: Pin, Move to…, Duplicate, Copy Link, Copy as Markdown, Export…,
  Note Info (dates, word count), Delete. The same list appears on right-click/long-press of a note row.
- **Folder menu** (header "•••" and right-click on a folder): New Note, Rename, Color & Icon (P2), New Subfolder (P3),
  Delete Folder (undoable).
- **Checklist menu** (right-click inside a list, item handle menu, palette): Check All, Uncheck All,
  Delete Checked Items, Sort Now (flags first, checked last), Collapse Completed, Turn Into ▸.
- **View menu** (list header): Sort by Date Edited / Date Created / Title; Group by Date; Show Folder; Density.

### 6.3 Lists — the centerpiece

**Building (P1)**
- Typed shortcuts at line start: `- ` / `* ` bullets, `1. ` numbers, `[] ` or `[ ] ` checklist, `[x] ` checked
  item, and the existing `!!! ` / `!! ` / `! ` flags.
- **Paste lines → items:** pasting multi-line text into a list creates one item per line, recognizing `- [ ]`,
  `- [x]`, `•`, `1.` and flag emoji. Pasting Markdown outside a list converts it to rich text (Apple Notes iOS 27).
- Return on an empty item leaves the list; Backspace at the start of an item outdents, then turns it into a paragraph.
- **Turn into** for the whole list or the selected items: bullets ↔ numbers ↔ checklist ↔ plain text (slash menu,
  Aa panel, handle menu, palette).

**Managing (P1)**
- Check with a click, **⇧⌘U** or **⌘↵**. **⌘-click a checkbox** toggles every item in that list (Apple).
- **Check All / Uncheck All / Delete Checked Items** (undoable) in the checklist menu and palette.
- **Commands act on every item the selection touches:** select five items and flag, check, move or delete them at once.
- **Animated sorting:** when an item is checked or flagged, it stays put with its new state for ~700 ms, then
  slides to its new place (FLIP). Checking several in a row moves them together. Keyboard moves are instant.
- **Collapse completed (P2):** in a checklist with checked items at the bottom, those items fold into a row
  "✓ 7 completed" that expands on click (per list, per device). Pairs with "Move checked items to bottom".
- **Progress (P2):** note rows show a small "3/7" with a ring for notes with checklists (Bear's progress bar);
  the note header shows "3 of 7 done" while the cursor is in a checklist.
- **Reordering:** drag handle (bigger on touch, haptic tick per slot); ⌃⌘↑/↓ and ⌥⌘↑/↓ move one place;
  ⌥⇧⌘↑/↓ move to top/bottom; item menu "Move to Top/Bottom". Moving an item always carries its nested items
  (it's one node); indent/outdent changes structure. Decide and document this now (Obsidian's lesson).
- **Keyboard pick-up (P2, accessibility):** the drag handle becomes keyboard-focusable; Space on it picks the
  item up, ↑/↓ moves it with a live drop line, Space or Return drops, Esc cancels (Todoist, dnd-kit). Not ⌥Space:
  Raycast and Alfred use it system-wide.
- **Flags:** keep red/yellow/green and ⌥⌘1/2/3/0. Render them as colored dots, not emoji, in snippets. Add
  `flag:red` search (P2) and a "Flagged" smart view (P3).

**On iPhone (P1–P2)**
- **Swipe an item right to indent, left to outdent** (Apple Notes, Craft), with a haptic tick.
- Long-press the checkbox circle or handle to drag (Apple); the handle moves ≥ 16 px from the screen edge.
- The keyboard toolbar has indent, outdent, move up/down and flag buttons.

**Later (P3)**
- **Dates on items:** type "tomorrow", "fri 5pm" or "in 3 days" and it becomes a date chip you can click to turn back
  into text (Todoist). Overdue items get a red date. Stored as `data-due`; Markdown `📅 2026-12-20`. Reminders
  (notifications) come after that.

### 6.4 Editor — P1/P2

- **Aa format panel (P1):** a popover (desktop) or sheet (iPhone) with Title / Heading / Subheading / Body /
  Monostyled, B I U S + highlight, list types, indent/outdent: everything in one place, like Apple Notes. The
  toolbar keeps the most-used buttons (Aa, checklist, bullets, flag) plus overflow.
- **Slash menu (P1):** `/` at the start of a block or after a space. Filters as you type, accepts aliases
  (`/todo`, `/task`, `/check`), shows recently used first, ↑↓ + Return, Esc to close, **works inside lists**
  (Evernote's doesn't). It both **inserts** and **converts the current block** (Craft). Groups: Text styles, Lists,
  Insert (divider, date, link to note), Actions (Duplicate, Move to…, Delete).
- **Selection toolbar (P2):** on desktop, selecting text shows B I U S, highlight, link and Turn into.
- **Block handle for every block (P2):** extend the list handle idea to paragraphs and headings: drag to move,
  click for Turn into / Duplicate / Move up/down / Delete (Notion's ⋮⋮).
- **New content types (P1–P2):** numbered lists, block quote, divider, code block, highlight, underline, links
  (paste a URL over a selection to link it), smart punctuation. All must round-trip through Markdown (§10).
- **Collapsible sections (P2):** a chevron beside every Title/Heading/Subheading folds the content beneath (Apple
  iOS 18). Collapse state is per device.
- **Find in note (P2):** ⌘F / ⌘G with highlighted matches; Replace is a toggle in the find bar (⌥⌘F stays
  "Search all notes", as in Apple Notes).
- **Copy as Markdown / paste Markdown (P2).**
- **Note links (P3):** `[[` or `>>` autocompletes note titles; linked notes show "Linked from" at the bottom.

### 6.5 Note list — P1/P2

- **Rows:** title; time + snippet (flags as colored dots); checklist progress; folder chip in All Notes; unsynced dot.
  Density setting: compact / comfortable (two-line snippet).
- **Keyboard navigation and multi-select** (§5.2, §5.3). **Context menu** = the note "•••" menu.
- **Sort and group** per folder: Date Edited (default), Date Created, Title; Group by Date on/off (Apple).
  Pinned section stays on top and can collapse.
- **Drag notes onto a sidebar folder** to move them (desktop, iPad); iPhone uses the Move sheet.
- **Motion:** a new note slides in at the top; a deleted note's row collapses; pinning animates the row up into
  Pinned; selection changes instantly.
- **Empty states with an action:** "No notes in Recipes" + New Note button showing its shortcut.
- **Hygiene:** discard empty notes on launch and when the app goes to the background, not just when switching notes.
- **Gallery view (P3):** cards with the first lines and checklist progress, like Apple Notes.

### 6.6 Sidebar and organization — P1/P2/P3

- **P1:** inline folder creation and rename (no popups): New Folder adds an editable row; Return or double-click
  renames; Esc cancels. Folder delete is undoable (notes return to the folder on undo).
- **P2:** reorder folders by drag; folder color and icon; collapse the sidebar (⌃⌘S); resizable panes on desktop
  (drag the divider, double-click to reset).
- **P2 smart views:** "Open To-dos" (notes with unchecked items, Bear's Todo / Evernote's `todo:false`) and "Today".
- **P3:** nested folders; `#tags` with a Tags section (Apple Notes and Bear style); Smart Folders from saved
  searches (tags, dates, checklists, flags).

### 6.7 Search — P1/P2

- **P1:** cache a lowercased plain-text copy of each note in Dexie when it's saved, so search stops re-converting
  HTML per keystroke. Highlight matches in titles and snippets. Opening a result scrolls to and highlights the first
  match in the note; ⌘G goes to the next.
- **P2:** operators with suggestions and token highlighting as you type: `in:Recipes`, `is:pinned`,
  `has:checklist`, `todo:open`, `flag:red`, `#tag`; recent searches; "This folder / All notes" scope toggle.
- **P3:** save a search as a Smart Folder.

### 6.8 Feedback and states — P1

- **Toasts:** bottom-center on desktop, above the toolbar on iPhone; at most 3 stacked; undo toasts 6 s.
- **Sync pill:** keep it; clicking opens a popover with the details and **Sync Now** (instead of syncing blindly).
- **Haptics (iPhone):** light impact on drag lift, selection tick per reorder slot and per swipe threshold, success
  on check, warning on delete.

### 6.9 Settings — P1/P2

- **Appearance:** Light / Dark / System; text size; reduce motion (follows the system by default).
- **Lists:** Move checked items to bottom (exists); Collapse completed items; Paste lines as items.
- **Keyboard:** Single-key shortcuts on/off (WCAG 2.1.4); View all shortcuts; later, rebinding.
- **Note list:** Sort, Group by date, Density, Show folder.

---

## 7. Keyboard map

### 7.1 Platform rules

- `$mod` = ⌘ on Apple platforms, Ctrl on Windows/Linux. ⌥ combinations are matched by `event.code`
  (⌥+letter types special characters on a Mac).
- **Mac app and iPhone/iPad with a hardware keyboard:** Mac conventions. In Electron the **menu bar owns the
  accelerators**; the renderer doesn't also bind them, so nothing fires twice.
- **Web browser tab:** browsers keep ⌘N, ⇧⌘N, ⌘T, ⇧⌘T, ⌘W, ⇧⌘W, ⌘Q and the tab-switching keys (Chrome lists
  these as reserved; `preventDefault` does nothing). **Rule: on the web, a reserved shortcut gets ⌥ added**
  (⌘N → ⌥⌘N). Also avoid ⌘L, ⌘R, ⌘D, ⌘1–9 outside the editor. An **installed PWA window** reserves none, so it
  uses the Mac keys.
- **Single-key shortcuts** work only when the sidebar or note list has focus, never in the editor or a text field,
  never during IME composition, and can be switched off in Settings. The second key of a `g` sequence never
  reuses a single-key shortcut; the registry checks for ambiguous or duplicate bindings at startup (and in a unit test).
- **TipTap defaults that change:** Heading `Mod-Alt-1…6` and Paragraph `Mod-Alt-0` are removed (those keys are
  flags), Blockquote moves from ⇧⌘B to ⌘', list toggles move to Apple's ⇧⌘7/⇧⌘9/⇧⌘L, and ⌘↵ toggles a checkbox
  (hard break stays on ⇧↵).
- **Restored standard keys:** ⇧⌘↑/↓ go back to "select to start/end"; item moves use ⌃⌘↑/↓ and ⌥⌘↑/↓.

### 7.2 App and navigation

| Action | Mac app / iPad | Web (if different) | List or sidebar focused | Convention |
|---|---|---|---|---|
| New note | ⌘N | ⌥⌘N | N | Apple / Linear |
| New folder | ⇧⌘N | ⌥⇧⌘N | — | Apple |
| Command palette | ⌘K | | | Linear |
| Go to note | ⌘P (⌘O also in the Mac app) | ⌘P | | Notion, Obsidian, Bear |
| Search all notes | ⌥⌘F (⇧⌘F also works) | | / | Apple / Bear, roadmap |
| Shortcut help | ⌘/ | | ? | Evernote / Linear |
| Show or hide sidebar | ⌃⌘S | | | Apple |
| Move between panes (not while editing; in the editor Tab indents) | Tab / ⇧Tab | | ← / → | Apple / Bear |
| Leave the editor (focus the list) | Esc | | | |
| Start editing the selected note | Return | | Return | Apple |
| Back / forward (notes visited) | ⌥⌘[ / ⌥⌘] | | | Apple linked-note nav |
| Go to Everything / Flagged / Trash | | | g e / g f / g t | Linear sequences |
| Undo / redo last app action | ⌘Z / ⇧⌘Z | | | |
| Settings | ⌘, | palette | | macOS |

### 7.3 Note list

| Action | Keys (list focused) | Convention |
|---|---|---|
| Move highlight | ↑ / ↓, or j / k | |
| Extend selection | ⇧↑ / ⇧↓, ⇧-click | Finder |
| Add to / remove from selection | ⌘-click, or X | Linear |
| Select all | ⌘A | |
| Open | Return | |
| Pin / unpin | ⇧⌘P (web: P) | Bear |
| Move to folder… | M | |
| Duplicate | ⌘D (Mac app; elsewhere via menu) | Apple |
| Delete | ⌘⌫ or Delete | Bear / Linear |
| Rename folder (sidebar) | Return | Finder |
| Jump by title | just type | Things type travel |

### 7.4 Editor: text and styles

| Action | Mac app / iPad | Web (if different) | Convention |
|---|---|---|---|
| Bold / Italic / Underline | ⌘B / ⌘I / ⌘U | | universal |
| Strikethrough | ⇧⌘S | | TipTap default (kept) |
| Highlight | ⇧⌘E | | new |
| Inline code | ⌘E | | TipTap / Notion |
| Add link (with text selected) | ⌘K | | Apple / Linear |
| Title / Heading / Subheading / Body | ⇧⌘T / ⇧⌘H / ⇧⌘J / ⇧⌘B | Title: ⌥⇧⌘T | Apple |
| Monostyled (code block) | ⇧⌘M | | Apple |
| Block quote | ⌘' | | Apple |
| Divider | ⌘L | type `---` | Apple |
| Collapse / expand section | ⌥⌘← / ⌥⌘→ (unverified against Apple) | chevron or palette | Apple |
| Find in note / next | ⌘F / ⌘G | | |
| Slash menu | `/` | | Notion / Craft |
| Soft line break | ⇧Return | | Apple |
| Undo / redo | ⌘Z / ⇧⌘Z | | |

### 7.5 Lists

| Action | Keys | Convention |
|---|---|---|
| Bulleted / numbered list | ⇧⌘7 / ⇧⌘9 | Apple |
| Checklist | ⇧⌘L | Apple |
| Check / uncheck item | ⇧⌘U or ⌘Return | Apple / Notion |
| Check / uncheck all in a list | ⌘-click any checkbox | Apple |
| Indent / outdent | Tab / ⇧Tab, or ⌘] / ⌘[ | universal / Apple |
| Move item up / down | ⌃⌘↑ / ⌃⌘↓, or ⌥⌘↑ / ⌥⌘↓ | Apple / Bear, Craft |
| Move item to top / bottom | ⌥⇧⌘↑ / ⌥⇧⌘↓ | Craft (current) |
| Flag red / yellow / green / clear | ⌥⌘1 / ⌥⌘2 / ⌥⌘3 / ⌥⌘0 | current (kept) |
| Delete item | ⇧⌘K | VS Code / Obsidian |
| Pick up and move item | focus the handle, Space, then ↑/↓, Space to drop | Todoist / dnd-kit |
| Typed | `- ` `* ` `1. ` `[] ` `[x] ` `!!! ` `!! ` `! ` `---` | Notion / Craft / current |

---

## 8. Roadmap

Each phase ends in a shippable state. Estimates assume one focused developer (with Claude); they're for
ordering, not commitments.

### Phase 0 — Quick wins (≈ 2–3 days) — done Dec 15, 2026

Small, visible fixes that don't need the new architecture. (Contrast, own dialogs and the format capsule above the
keyboard already shipped with the redesign.) The editor keys first lived in `apps/web/src/editorKeys.ts`; Phase 1
moved them into the command registry (`apps/web/src/commands/editor.ts`). Checked in the iOS Simulator (Safari and the Capacitor app): the capsule sits above the keyboard
without `@capacitor/keyboard`, so step 5 needed no plugin. Still worth a look on a physical iPhone.

1. Fix the keyboard conflicts: remove TipTap's ⌥⌘0–3 heading/body keys (flags keep ⌥⌘1/2/3/0), move item moves to
   ⌃⌘↑/↓ + ⌥⌘↑/↓ (restoring ⇧⌘↑/↓ text selection), make ⌘↵ toggle a checkbox, add ⇧⌘L / ⇧⌘U / ⇧⌘T/H/J/B /
   ⇧⌘7 / ⇧⌘9, and move blockquote to ⌘'.
2. Format capsule: add numbered list, indent, outdent, undo and redo (indent/outdent matter most on iPhone, which has
   no Tab key); every button's tooltip shows its shortcut.
3. Bigger touch targets on coarse pointers; move the list handle away from the screen edge (≥ 16 px).
4. Discard empty notes on launch and on `visibilitychange`, not only when switching notes.
5. Check the capsule on a physical iPhone with the keyboard open; if `visualViewport` isn't enough inside the
   app, add `@capacitor/keyboard@8` and drive `--kb` from `keyboardWillShow`.

### Phase 1 — Foundations (≈ 1.5 weeks) — done Dec 15, 2026

What shipped, and where it differs from the list below:

- `src/ui/tokens.css` holds every token; `npm test` runs `src/ui/tokens.test.ts`, which checks text pairs at
  4.5:1 and UI pairs at 3:1 in Paper, Midnight, the sidebar cover and the iPhone's light folders screen. It caught
  one failure: `--ok-text` on `--desk` (4.2:1), now `#1c7a4e` (4.8:1). One `--focus-ring` replaces the per-element
  accent rings (accents vary by folder ink; the ring doesn't).
- `src/ui/` is Base UI underneath with the same API: `toast()` (Toast; Undo also goes on the app undo stack),
  `confirmDialog()` (AlertDialog; focus starts on Cancel for destructive actions), `Menu` (Menu, with `MenuItem`,
  `MenuGroup`, `MenuRadioGroup` for folder inks, `MenuSeparator`) and a new `Tip` tooltip that shows a command's
  shortcut. Popups scale and fade from their anchor; reduced motion keeps only the fade.
- `src/commands/`: one registry (43 commands) that the keys, ⌘K bar, format bar (`CommandButton`), toolbar and
  menus read. Editor commands are bound in the editor's keymap ahead of TipTap's; app commands through tinykeys.
  ⌘K now also lists editing commands once you type, and New Folder is a command.
- `src/undo.ts`: ⌘Z outside the editor undoes the last move, trash, folder delete or pin, after its toast has
  gone. An undo whose note was since deleted says so instead of claiming success.
- **Deferred to the phase that first uses them:** Motion (Phase 5), lucide-react (as icons are needed),
  `ContextMenu` (Phase 2, note list), `Popover` and `Sheet` (Phase 4/5).
- **Kept custom:** the list item menu. Base UI menus take focus, which would close the iPhone keyboard while
  you're editing a list.
- **Checked in the iPhone app (simulator), with three touch fixes Base UI needed:** a tap outside a menu now
  closes it (iOS only sends the `mousedown` Base UI waits for to elements that look clickable, so its backdrop,
  `[data-base-ui-inert]`, gets `cursor: pointer` on touch screens; recheck when upgrading Base UI); the toast's
  Undo works on the first tap (the hover a tap fakes no longer expands the toasts, which made iOS drop the
  click); tooltips are left out on touch screens. Button hover colours no longer stick after a tap.

The original list:

- Move the redesign's token blocks into `src/ui/tokens.css`; add focus, typography, spacing, radius, elevation,
  layer and motion tokens (§4.3–4.4) and the contrast test.
- Install Base UI, Motion (LazyMotion), tinykeys, lucide-react.
- **Rebuild `ui.tsx` on Base UI without changing its API**: `toast()` on Base UI Toast, `confirmDialog()` on
  AlertDialog, `Menu` on Base UI Menu (adds submenus, checkbox items, typeahead, correct focus return). Call sites
  stay as they are. Add `ContextMenu`, `Popover`, `Tooltip`, `Sheet` (Drawer) (§4.5).
- Command registry (`src/commands/`): move the `commands` list and the ad-hoc `keydown` handler out of `App.tsx`;
  `CommandBar.tsx` reads the registry; `CommandButton` for toolbars.
- App undo stack: ⌘Z (outside the editor) undoes the last app action, so Undo isn't only in the toast; add pin to
  the undoable actions.
- **Done when:** every existing action is a registry command; menus, dialogs and toasts are Base UI underneath;
  all tokens pass the contrast test in Paper and Midnight.

### Phase 2 — Keyboard and navigation (≈ 1.5 weeks) — done Dec 16, 2026

What shipped, and where it differs from the list below:

- **Keys:** 55 commands. In a browser tab, keys the browser keeps (⌘N, ⇧⌘N, ⌘D, ⌘, and others) aren't bound
  and the next binding shows instead (⌥⌘N for New Note). Single keys (N, P, M, ⌫, /, ?, G then E/F/T) are on by
  default with a Settings switch (Settings ▸ Keyboard). P, M and ⌫ act only in the note list, so ⌫ in the
  sidebar can't trash a note. With single keys off, typing in the list jumps to a title instead.
- **Panes:** the sidebar is a tree and the list a listbox, each with one tab stop. ↑↓ (and J/K) move and open,
  ← → move between panes, Return goes into the note and Escape comes back. ⌃⌘S hides the sidebar on wide
  screens. ⌥⌘[ and ⌥⌘] go back and forward through the notes opened.
- **Multi-select** (wide screens): ⇧-arrows, ⇧-click, ⌘-click, X, ⌘A. The editor pane becomes a summary with
  Move to, Pin, Copy as Markdown and Move to Trash (Recover and Delete in the Trash). Each action has one Undo.
  Escape deselects and leaves open the note the keyboard is on.
- **Menus:** right-click (long-press on touch) on notes and folders; a ••• menu on the note and on the list
  (folder actions, Sort by Date Edited / Date Created / Title, Group by Date, saved per folder). New note commands:
  Duplicate, Copy Link (signed in), Copy as Markdown (`htmlToMarkdown` in `packages/shared`).
- **⌘K:** recent commands first, then "This list" commands and recent notes; `>` for commands only. ⌘P (or ⌘O)
  is Go to Note: recent notes first, and a name that matches nothing makes a note (⌘↵ always does). M and
  "Sort by…" open the bar on that command's choices.
- **Shortcut sheet** (? or ⌘/), generated from the registry, with a filter.
- **Mac app:** the web app sends its menus (`src/desktopMenu.ts`) to the shell over IPC (`apps/desktop/
  preload.cjs`); File, Edit, Format, Note, View, Go and Help hold the registry's commands with their shortcuts,
  enabled and ticked to match the window. Edit ▸ Undo also undoes app actions (Move to Trash), not only typing.
  New Window lost ⇧⌘N to New Folder.
- **Tests:** `npm run e2e` (in `apps/web`; uses the installed Chrome) opens the app on a desktop and a phone,
  goes through its screens and menus, and checks every command has a shortcut or ⌘K entry and a control that
  runs it. A command without a control is listed in the test with the reason (e.g. Back and Forward: the Mac Go
  menu). A second test walks the note list by keyboard. It found that ? needed Shift to be optional.
- **Checked in the Mac app** (Electron, driven by Playwright): menus build, update and run commands; Edit ▸ Undo.
  **Not checked:** whether a real key press can reach both the page and the menu. Chromium on the Mac gives the
  page the key first, so a shortcut should run once; in case not, a menu shortcut for a command the page ran in
  the last 300 ms is ignored. Try ⌘B in a note and ⌘N in the list once in the built app.
- **Deferred:** Add Link (⌘K in the editor; links come in Phase 4), a way to pick Subheading, Body and Quote
  with the mouse (the Aa panel, Phase 4; until then they're in ⌘K, the Mac Format menu and the keys),
  multi-select on phones (needs a Select mode; not in a phase yet), ⇧⌘Z for app actions, and Export… and Note
  Info in the note's ••• menu (§6.2; not in a phase yet).
- **Pulled in from Phase 6:** sort and group per folder, and ⌃⌘S for the sidebar.

The original list:

- Full keymap (§7) with web/PWA/Mac profiles; single-key shortcuts with the Settings toggle.
- Pane focus model, note list keyboard navigation, multi-select with bulk actions and selection summary.
- Extend the existing ⌘K command bar: contextual commands, shortcuts shown on every row, recent commands first,
  `>` for commands only; ⌘P "Go to note" mode with create-on-no-match; shortcut help sheet (? and ⌘/).
- Context menus on notes and folders; note "•••", folder, view menus.
- Mac app: menu bar generated from the registry over IPC.
- **Done when:** every action in the app can be done by mouse, keyboard and palette (a Playwright test walks
  the registry and checks each command has a visible path).

### Phase 3 — Lists (≈ 2 weeks) — done Dec 16, 2026

What shipped, and where it differs from the list below:

- **Typing:** `- `, `* `, `1. `, `[ ] `, `[x] ` and `!!! ` / `!! ` / `! `. In a list's only item, another list's
  marker turns the list into that kind (`[ ] ` in a lone bullet makes a checklist). Return on an empty item
  leaves the list and Backspace at an item's start outdents, then makes a paragraph: TipTap already did both;
  they're now tested.
- **Paste:** lines pasted into a list become items of that list, whatever they started with (`- [ ]`, `[x]`,
  ☐ ☑ ✅, `•`, `-`, `1.`, `1)`, 🔴 🟡 🟢). Markdown pasted outside a list becomes rich text. Copying within
  ProperNotes and rich HTML (lists, tables, headings) paste as before.
- **Turn Into:** ⌘K "Turn List Into…", the Mac Format menu, and four buttons in the item menu. It turns the
  whole list, or with several items selected only those (the list splits; numbering carries on). Flags stay;
  checks stay only from checklist to checklist. A list button on its own kind still turns the items back into
  paragraphs.
- **Checking:** click, ⇧⌘U or ⌘↵, on every item the selection touches. ⌘-click a checkbox (Ctrl-click off the
  Mac) checks or unchecks the whole list. Check All, Uncheck All and Delete Checked Items are in the item menu,
  ⌘K and Format ▸ Checklist on the Mac, each one undo step. Delete Checked keeps an item that has an unchecked
  sub-item, and moves the cursor to the line above when its item goes.
- **Selection-wide:** flag, check, move (⌥⌘↑/↓ moves the selected run together, within its flag group) and
  delete.
- **Animated sorting:** the note sorts at once, in the same undo step as the check or flag; only the screen
  waits. Items hold for 700 ms, then slide for 320 ms (Web Animations; inline styles would be read back by
  ProseMirror as edits). A check during the hold restarts it, so items checked in a row move together.
  Keyboard and drag moves are instant. With Reduce Motion they wait, then jump.
- **`reorderList`** keeps the longest run of items already in order and moves only the others. Sorting now
  runs after every local change, not only when the number of flagged or checked items changes, so an indent,
  outdent or paste can't leave a flagged item below unflagged ones (where it also couldn't be dragged). It
  skips remote changes (sync sets a `quill:remote` flag on the transaction) and doesn't animate undo.
- **Collapse completed:** a "✓ N completed" row under a checklist's checked items folds them away, per list
  and per device. Hide/Show Completed is also in the item menu, ⌘K and the Mac menu. It shows only when
  "Move checked items to bottom" is on. An item checked in a folded list slides down first, then folds; the
  cursor never stays in a hidden item.
- **Progress:** "3 of 7 done" with a ring in the note header while the cursor is in a checklist ("3/7" on
  phones, where the header is full).
- **Keyboard pick-up:** "Move Item with Arrow Keys" (⌘K, the item menu, the Mac List Item menu) focuses the
  item's grip. Space picks up and drops, ↑/↓ move the drop line, Return drops, Escape puts it back; a screen
  reader hears each step. It's a command, not a Tab stop, because Tab indents inside lists.
- **iPhone:** swipe an item right to indent and left to outdent, with a haptic tick as the swipe passes the
  point where it acts. At the top level a left swipe springs back instead of turning the item into a
  paragraph. Long-press a checkbox (450 ms) to drag; the grip sits over the bullet, at least 16 px from the
  screen edge. The keyboard toolbar gains Move Up and Move Down. Haptics (`@capacitor/haptics` 8): lift, a tick
  per slot, success on a check, warning on a delete.
- **Fixed on the way:** a new note opened on a phone threw "Applying a mismatched transaction" and its cursor
  didn't go to the end (TipTap's autofocus focuses the page part-way through its own transaction).
- **Tests:** `npm run e2e` grows from 2 tests to 7. New: the 20-item shopping list by keyboard (paste, flag,
  move, check, Delete Checked with Undo, Check All, Turn Into); typing and pasting; a checked item's hold and
  slide; pick-up, fold, ⌘-click and partial Turn Into; and on a phone, swipes and a long-press drag (real touch
  events through Chrome's DevTools protocol). They found the long-press drag dropping nothing and folded items
  still showing.
- **Checked on the iPhone simulator** (iOS 27.2): typing `[ ] `, swipes both ways, long-press drag, checking
  (hold, slide, fold row), the "1/4" chip, and a new note opening with the cursor in it. One swipe of four,
  the first after opening a note, did nothing; not reproduced since. **Not checked:** haptics (the simulator
  has none) and a real device.
- **Deferred:** Turn Into from the slash menu and the Aa panel (both Phase 4).

The original list:

- Everything in §6.3 P1: typed shortcuts, paste-lines-as-items, Turn into, check/uncheck all, ⌘-click toggle all,
  Delete Checked, selection-wide commands, animated sorting with settle delay.
- P2: collapse completed, progress counts in rows and header, keyboard pick-up-and-move.
- iPhone: swipe item right/left to indent/outdent, long-press-to-drag with haptics.
- Rewrite `reorderList` so a move or sort changes only the items that move (not the whole list), and make the
  sorting `appendTransaction` skip remote changes. Needed for the roadmap's Yjs plan, harmless without it.
- **Done when:** a 20-item shopping list can be pasted, flagged, reordered, checked off and cleaned up entirely by
  keyboard on Mac and entirely by touch on iPhone, with no item ever teleporting.

### Phase 4 — Editor (≈ 2 weeks) — done Dec 16, 2026

What shipped, and where it differs from the list below:

- **Aa panel:** the Aa button at the start of the format bar opens Title, Heading, Subheading, Body and
  Monostyled; B I U S, highlight and inline code; bullets, numbers, checklist, quote, outdent and indent. A
  popover over the bar on a Mac, a sheet above it on a phone (the styles scroll sideways). It stays open while
  you use it; Escape or a click elsewhere closes it without leaving the note.
- **Slash menu:** `/` at the start of a line or after a space, not in code. Text Styles, Lists, Insert (divider,
  today's date, link, link to note) and Actions (duplicate, move up/down, move note to…, delete), with Recent
  first. Filters by name and alias (`/todo`, `/task`, `/hr`, `/h2`…), ↑↓ Tab Return, Escape. In a list it offers
  the other list kinds and the actions, not paragraph styles.
- **Selection toolbar** (Macs and PCs only; phones have the Aa panel): B I U S, highlight, code, link and a Turn
  Into list. It hides under a grip menu and while a link is being edited.
- **Grip for every block:** paragraphs, headings, quotes, code blocks and dividers get the list grip with a mouse.
  Drag to move; click for Turn Into, Duplicate, Move Up/Down, Move with Arrow Keys, Collapse/Expand Section (on
  a heading) and Delete. ⌥⌘↑/↓, ⇧⌘K and the arrow-key pick-up work on blocks as well as items.
- **New formats:** numbered lists (keep their start number), quote, divider, code block (keeps its language),
  underline, highlight, inline code, links. Keys: ⌘U, ⇧⌘E highlight, ⌘E code, ⇧⌘M Monostyled, ⌘L divider
  (typing `---` works everywhere), ⇧⌘K delete a block.
- **Links:** ⌘K adds or edits a link when text inside one paragraph is selected or the cursor is in a link;
  otherwise ⌘K is still the command bar (a selection across blocks, like two list items, opens the bar). Pasting
  a URL over a selection links it; typed URLs link themselves. With the cursor in a link a small card shows its
  address with Open, Edit and Remove. ⌘-click opens a link; in a read-only note (the Trash) a plain click does.
  Only http(s), mailto and tel are kept.
- **Link to Note** (slash menu, ⌘K, Format menu) inserts the other note's title linked to its address
  (`…/#/note/<id>`), which opens in ProperNotes. This is a first part of §6.4's note links: there's no `[[`
  autocomplete or "Linked from" yet, and links are stored as ordinary links, not `data-note-id` (§10).
- **Smart punctuation:** curly quotes and apostrophes, `--` → —, `...` → …, `->` → →. ©, ™, fractions and the
  like stay off.
- **Collapsible sections:** a chevron beside every Title, Heading and Subheading with something under it. Also
  ⌥⌘← / ⌥⌘→ (in the Mac app; Chrome keeps those keys for its tabs), the heading's grip menu, Collapse/Expand All
  Sections in the note's ••• menu, and Format ▸ Sections on the Mac. Per note and per device, kept across sync
  updates by matching headings by their text. Moving the cursor into a folded section opens it.
- **Find in note:** ⌘F (selected text is what it looks for), ⌘G / ⇧⌘G or Return / ⇧Return, all matches
  highlighted with the current one stronger, "2 of 9". Replace and Replace All in a second row. Escape closes it
  and leaves the match selected. Matches don't span paragraphs. Also in the note's ••• menu and Edit ▸ Find on
  the Mac.
- **Markdown, one converter for everything** (`packages/shared/src/markdown.ts`), used by the MCP tools, Copy
  as Markdown and paste:
  - `get_note` now returns Markdown, not plain text, so an assistant can edit and send it back with `replace`
    without losing formatting. `update_note` returns Markdown too; `append` joins new list items onto a list of
    the same kind at the end of the note. `create_note` with a `# Title` line doesn't add the title twice.
  - Output escapes only what would read back wrong: `snake_case` and `5 * 3` stay as they are; `1\. not a
    list`, `\[ ] not a box` and a flag emoji that isn't a flag are escaped.
  - Copying more than one block puts Markdown on the clipboard as its plain text (rich apps still get HTML);
    copying within one paragraph gives plain text. Paste recognises Markdown headings, quotes, fences, rules,
    `**bold**`, `` `code` ``, links, `==highlight==` and `~~strike~~`.
- **Tests:** a round trip of every format in `apps/server/test/shared.test.ts` (and that the Markdown doesn't
  change on a second trip), plus the same in the real editor in `npm run e2e` (now 8 tests). The command tour
  visits the Aa panel, slash menu, find bar, link card, selection toolbar, block and heading menus and the
  chevrons; Subheading, Body and Quote now have mouse paths, so their exceptions are gone.
- **Checked in the browser:** each feature above by hand, the phone layout of the Aa sheet, no console errors.
  **Not checked:** the iPhone simulator or a device (Aa sheet above the keyboard, slash menu and link card on
  touch), and the Mac app's new Find and Sections menus.

The original list:

- Aa format panel, slash menu, selection toolbar, block handle for all blocks.
- Numbered lists, quote, divider, code block, highlight, links, smart punctuation; collapsible sections; find in
  note; Markdown paste/copy.
- Extend `markdownToHtml`/`htmlToText` in `packages/shared` and their tests for every new node and mark (§10).
- **Done when:** every new format survives a round trip through the MCP tools (Claude edits a note and nothing is lost).

### Phase 5 — iPhone feel and motion pass (≈ 2 weeks) — done Dec 16, 2026 (simulator; not yet on a device)

What shipped, and where it differs from the list below:

- **Screens slide like a navigation stack** (`stack.ts`): opening a folder or a note slides the new screen in
  from the right over 450 ms on iOS's curve, the one under it moving back 30% under a light shade; going back
  reverses it. Back (the button, a swipe, a note that was moved or deleted) slides first and changes screens
  when the slide ends, so the note stays drawn while it leaves.
- **Swipe back from the left edge** (20 px, as in UIKit) on every screen, following the finger. Let go past a
  third of the way, or flick, and it goes back; otherwise it springs back. The iOS web view's own back swipe is
  off, so it doesn't fight with this. A swipe from anywhere else (a list item's indent swipe, a row's swipe
  actions) is left alone.
- **Large titles:** on a phone the folder's name is a 32 pt title at the top of the list that scrolls away with
  it; a small one fades into the bar once it's gone, over a hairline. Renaming a folder still happens in the bar.
- **Bottom bar:** search and a round compose button sit at the bottom of the list, in reach of a thumb; the
  folders screen has a compose button beside Settings too (the note goes in the folder highlighted there). The compose button at
  the top is for wide screens only now. The note count stays under the large title rather than in the bottom
  bar, where Apple Notes puts it: the bar already holds search.
- **Swipe actions on note rows** (`rowSwipe.tsx`): right shows Pin (Unpin), left shows Move and Delete. Let go
  past half the buttons and they stay open; swipe most of the way across (55%) to pin or delete at once, with a
  haptic tick where that starts (Delete then takes the whole row). A tap elsewhere or scrolling closes an open
  row, and that tap doesn't open a note. Touch only, and not in the Trash. Pinned notes on the shelf have no
  swipe actions; their long-press menu has Unpin.
- **Long-press menus no longer open the note on a phone:** the row lifts while its menu is open, and the menu
  acts on that note. (The menu used to be told about every touch, which also opened notes on a long press;
  `ContextMenu` now asks what's under the finger without side effects and reports when it really opens.)
- **Pull to sync** (`pullToSync.ts`, when signed in): the sync icon turns as you pull, ticks at 64 px, and
  spins while it syncs (at least 0.7 s, so you can see it ran). On iOS the list's own bounce does the stretching.
- **Sheets** (`ui/sheet.tsx`, Base UI Drawer): **Move to Folder** (new: from a row's swipe, the long-press
  menu, the note's folder pill and the M key, on a phone or by touch; with a mouse or keyboard M still lists the
  folders in the ⌘K bar) and **Settings**. On a phone they rise from the bottom with a grabber, follow the finger
  and flick away; on wide screens they're a panel in the middle. The **Aa panel stays its own non-modal panel**:
  a modal sheet would take focus from the note and close the keyboard.
- **Haptics (§6.8):** lift when a long-press menu opens, a tick at the swipe and pull thresholds, warning when
  notes go to the Trash or are deleted for good (and on Empty Trash). The list grip's lift and ticks, success
  and the editor's warnings were already in.
- **Status bar follows the screen** (`@capacitor/status-bar`): light text over the dark folders screen and in
  dark mode, dark text over paper. The light-mode workaround that kept the folders screen pale on iPhone is gone;
  it now has the same dark cover as everywhere else, running up under the status bar.
- **Motion (§4.4)** in `motion.ts`:
  - Note list rows slide to their new places when the order changes (pin, sort, a note edited to the top) and
    new rows fade in (`rowMotion.ts`, FLIP over 340 ms); only rows on or near the screen move.
  - Hiding or showing the sidebar on a Mac or PC slides it, and the panes move with it (a View Transition).
  - Buttons give a little when pressed (scale 0.97, 120 ms).
  - Changes the keyboard makes (j/k, a key that pins) happen at once.
  - Menus, dialogs, toasts and tooltips were already animated in Phase 1.
- **Reduce Motion:** screens fade instead of sliding, sheets fade, rows and the sidebar change at once, presses
  don't scale; list re-sorts in a note pause and then swap without sliding (as before).
- **Slow motion for review:** `localStorage["quill.slowMotion"] = "5"` plays every animation five times slower,
  CSS transitions and View Transitions included. Hidden on purpose.
- **Not done:** the Capacitor Keyboard plugin (it would change how the editor follows the keyboard; the sheets
  use Base UI's keyboard inset instead). View Transitions only for the sidebar; other desktop pane changes are
  instant, which suits keyboard use.
- **Tests:** `npm run e2e` is now 11 tests. New phone tests: a note slides in over the list and the edge swipe
  goes back (and a short or off-edge swipe doesn't); swipe to pin, to Move (the sheet) and all the way to delete;
  a tap closes an open row; long-press opens the menu without opening the note and Move to… acts on that note;
  pull to sync against a stand-in server. The command tour waits for the Settings sheet and collects the phone's
  compose button. A contrast test covers the swipe colours.
- **Fixes found in the simulator:** row hover styles now apply only where there's a pointer (iOS kept the last
  tapped row grey), and iOS 26's soft edge under the status bar is off (`MainViewController.swift`): it took its
  tint from the web view's light background and showed as a grey band in dark mode.
- **Checked in the browser** (desktop and 375 × 812, with slow motion): the push and pop mid-flight, large and
  small titles, a swiped row, both sheets, the sidebar slide, no console errors. **In the iOS simulator**
  (iPhone 17, iOS 27.2, light and dark): opening a note, the edge swipe back, a row's swipe actions, the Move
  sheet and flicking it away, and the status bar's text over the folders screen, the list and dark mode.
  **Not checked:** a physical iPhone, so the "done when" below (keyboard open and closed, one-handed use, swipe
  back mid-animation, 60 fps in Safari's timeline during re-sorts) is still to do; pull to sync against the real
  server; haptics (the simulator has none).

The original list:

- Push/pop transitions with interactive swipe back; large titles that collapse on scroll; bottom toolbar with
  note count and compose button (one-handed reach), as in Apple Notes.
- Swipe actions on note rows (right: Pin; left: Move, Delete), long-press menus, pull to sync.
- Sheets (Drawer) for Move to folder, Aa panel, Settings; haptics map (§6.8); status bar follows theme.
- Motion everywhere per §4.4 (menus, dialogs, toasts, list rows, pin, sidebar collapse; View Transitions for desktop
  pane swaps); Reduce Motion fallbacks.
- **Done when:** checked on a physical iPhone (keyboard open/closed, one-handed, swipe back mid-animation),
  with 60 fps in Safari's timeline during list re-sorts.

### Phase 6 — Organization and search (≈ 2 weeks) — done Dec 16, 2026 (Mac app parts not yet run)

What shipped:

- **Folder order and icons** (server migration): folders get `sort_order` and `icon` columns. Colour was
  already the ink from Phase 1, so there's no `color` column.
  - Folders nobody has moved sort by name, as before.
  - The first move numbers every folder. After that only the moved folder changes: it takes the midpoint
    between its neighbours, and the list is renumbered when a gap gets too small.
  - A device from before this keeps both values when it saves a folder. An unknown icon is dropped.
  - The MCP `list_folders` tool returns folders in the order the apps show them.
  - Twelve icons (Book, Fork and Knife, Plane, …), or the ink dot as before, chosen in the folder's menu.
    The icon takes the folder's ink.
- **Dragging** (mouse or trackpad):
  - Drag notes onto a folder, Unfiled or the Trash. If the note you drag is one of several selected, they
    all go.
  - Drag a folder above or below another to put it there. A line shows where it will land.
  - Without dragging: ⌥⌘↑ / ⌥⌘↓ while in the sidebar, or Move Folder Up/Down in the folder's menu. In a
    note, the same keys still move list items.
  - Touch drag (iPad) is left for later; on iPhone, Move to… and the swipe actions cover it.
- **Smart views**, with g d / g o:
  - **Today:** notes edited since midnight, or with a reminder today.
  - **Open To-dos:** notes with unchecked items.
- **The note list:**
  - **Compact Rows** (View options): one line per note, title and time, kept per view and per device. The
    plan's two-line middle setting was dropped: the normal row already is that.
  - **Pinned:** the Pinned heading folds the pinned notes away and shows their count; in compact rows,
    pinned notes are rows rather than cards.
- **Resizable panes:**
  - Drag the edge of the sidebar or the note list. Arrow keys move it 16 px (48 px with Shift), Home and End
    go to the limits, and double-click resets it.
  - Kept per device. The note always keeps at least 380 px.
- **Search** (§6.7):
  - Each note's text is cached until its body changes, so typing doesn't re-parse every note.
  - Matches are highlighted in titles and previews, and the preview starts just before the first match.
  - **Operators:** `in:Folder` (quotes around names with spaces, `in:unfiled`), `is:pinned`,
    `has:checklist|link|reminder`, `todo:open|done`, `flag:red|yellow|green|any`.
    - Operators show as tokens in the field. An unknown one (a folder that doesn't exist) is underlined
      once you've typed past it, and filters nothing.
    - Suggestions complete the operator you're typing: ↓/↑ choose, Return or Tab puts one in. On a phone
      the list opens above the field.
    - With operators, Return opens the first result instead of starting a note.
  - **Opening a result** opens the note's find bar on the first word, with every match marked and ⌘G to
    step through them. The focus stays in the list. Clearing the search closes the bar unless you've used it.
  - **Recent searches:** the last six searches that led to a note, shown when the field is empty and
    focused, with Clear Recent Searches.
  - **Scope:** searching in a folder or a smart view shows a "this view / All Notes" toggle.
  - The parser is in `search.ts`, with unit tests.
- **Mac app** (decision 5, native):
  - **Right-click menus:** notes and folders get real macOS context menus, built from the same commands
    as the HTML menus. Ink and Icon are submenus, and shortcuts are left out, as Apple's guidelines say.
    The page runs what you choose while the right-clicked note is still the target.
  - **No title bar:** `hiddenInset`, with the traffic lights over the sidebar. The sidebar's cover is 84%
    opaque over the window's `sidebar` vibrancy; the list and the note stay opaque. Header rows move the
    window, and their buttons and fields don't. When the sidebar is hidden, or the window is narrow, the
    header under the lights moves over to make room.
- **Fixes found on the way:**
  - The pane resizer's class name picked up the `.sidebar` styles and covered the phone's folders screen.
    The phone e2e test caught it.
  - Accepting a suggestion placed the caret a frame late, so quick typing landed before it.
  - The find bar opened on an open note that didn't match the search.
  - Escape on an empty search field brought up the recent searches instead of going back to the list.
- **Tests:** `npm run e2e` is now 14 tests.
  - New: folders (drag a note in, drag-reorder, ⌥⌘↓, an icon, Today, Open To-dos, compact rows, folding
    pinned notes, widening the sidebar, all kept after a reload).
  - New: search (a suggestion by Tab, the token, a word narrowing it with its highlight, an unknown folder,
    opening a result with the find bar showing "1 of 1" and the focus kept, clearing it, recent searches,
    widening to All Notes).
  - The command tour covers the new commands, and ⌥⌘↑/↓ don't conflict with list moves.
  - Unit tests: `search.test.ts`, `sortFolders`, and a server test for order and icons, an old client's
    saves, and MCP.
- **Checked in the browser** at 1280 × 800 and 375 × 812: icons, the smart views, an operator token with its
  suggestion, highlights, a result's find bar, the scope toggle, recent searches, compact rows, the phone's
  suggestions above the field. No console errors other than the dev proxy's (no server running).
- **Not checked:**
  - The Mac app running: the native menus, the title bar, the vibrancy and the drag areas. Its scripts parse,
    and the page side of the bridge type-checks.
  - The iOS simulator for this phase.

The original list:

- Drag notes into folders; reorder folders; folder colors/icons (**server migration**: `sortOrder`, `color`, `icon`).
- Note list density per folder (sort and group shipped in Phase 2); pinned section collapse; resizable panes.
- Search: cached text, highlights, jump to match, operators with suggestions, recent searches, scope toggle.
- Smart views: Open To-dos, Today.
- Mac app: native context menus, `hiddenInset` title bar with sidebar vibrancy.

### Phase 7 — Later (P3 backlog, pick by appetite)

Nested folders; tags and Smart Folders; note links with "Linked from"; dates on checklist items with
natural-language entry, then reminders; gallery view; images and attachments; tables; templates; quick capture
(Electron global hotkey window, iOS share extension and widget); version history; rebindable shortcuts;
virtualized note list if profiling asks for it.

**Picked Dec 16, 2026, in this order:** (a) links and dates, (b) tags and Smart Folders, (c) templates, tables and
gallery view, (d) quick capture. Images, attachments and version history wait for the sharing plan's Yjs decision
(docs/sharing-plan.md); nested folders stay deferred.

#### 7a — Links and dates — done Dec 16, 2026

What shipped:

- **Note links as you type.** `[[` or `>>` opens a list of notes by title (starts-with first, then word starts,
  then anywhere; most recently edited first), with each note's folder beside it. ↑↓ and Return or Tab pick one;
  its title goes in as a link and a space after it. The last row, **New Note “…”**, makes a note with that title
  in the same folder and links to it, without leaving the note being written. Typing a whole `[[Exact title]]`
  links it as soon as the `]]` is typed. Not in code, and not inside a link. Links are still the ordinary
  `<a href="…/#/note/<id>">` from Phase 4 (§10), now drawn as a tinted, underline-on-hover chip
  (`apps/web/src/noteLinks.ts`, the list in `EditorPopovers.tsx`).
- **Linked from.** Under a note, a row of the notes that link to it, most recently edited first; each opens that
  note.
- **Due dates on checklist items.** ⇧⌘D, **Due Date…** in the item's menu, `/due`, or a click on the chip opens a
  picker: type the day in words and Return, or choose Today, Tomorrow, This Weekend or Next Week; Remove Due Date
  takes it away. With several items selected, they all get it. The picker previews the full date as you type
  ("Friday, December 18") or says it isn't a date. The date shows as a chip after the item's text: Today,
  Tomorrow, a weekday within the week, or "Dec 20"; in the accent colour on the day, red once it's passed, struck
  through once the item is checked. It rewords itself at midnight. A new item made with Return doesn't inherit
  it (`apps/web/src/dueDates.ts`).
- **Words it reads** (`packages/shared/src/dates.ts` `parseDue`): today, tomorrow, the day after tomorrow,
  yesterday; "in 3 days", "2 weeks", "+3d", "in a month"; weekdays ("fri" is the coming Friday, today if it's
  Friday; "next fri" is next week's); next week (Monday), this weekend, next weekend, end of week, next month,
  end of month, next year; "dec 20", "20 dec", "December 20th 2027", "the 20th"; "12/20" (or "20/12" where the
  day comes first, and whenever the first number is over 12); ISO dates. A day that has passed this year means
  next year's.
- **Where dated items show up.** Today lists notes with unchecked items due today or before, as well as notes
  edited or reminded today. Note rows show the next due date (accent today, red overdue). Search has
  `due:today` (includes overdue), `due:overdue`, `due:week` (the next 7 days) and `due:any`, with suggestions.
- **Assistants.** Due dates are `📅 2026-12-20` at the end of a checklist item's line, as Obsidian's Tasks plugin
  writes them, both ways. `create_note` and `update_note` turn `[[Note title]]` into a link to the note with that
  title (case-insensitive; left as typed when there isn't one). The tool descriptions say both.
- **Tests.** Shared: the date words, labels, the 📅 round trip, `noteStats().due`, `[[…]]` resolution. Server: an
  assistant links notes and dates items over MCP. Web: `due:` search. End-to-end: note links (both triggers, a new
  note, the typed-out form, Linked from) and due dates (typing, the chip, presets, Return not copying the date,
  search, Today, removing).

Not done: reminders on dated items (a notification on the day) — they need the reminder scheduling to work per
item rather than per note; later, if wanted.

#### 7b — Tags and Smart Folders — done Dec 16, 2026

What shipped:

- **Tags are words in the note.** `#word` anywhere in a note's text tags it (a letter first, then letters,
  digits, `_ - /`; any case; `#work/clients` is under `#work`). Not in code or links, and not `C#` or a URL's
  `#anchor` (it must follow a space or punctuation). Nothing new is stored or synced: the tag is text, so it
  reaches every device and every assistant as it is (`packages/shared/src/tags.ts`).
- **In the editor.** Tags are drawn in the accent colour; ⌘-click (Ctrl-click) one shows its notes. Typing `#`
  and a letter offers the tags already in use (most used first; ↑↓, Tab or Return); it doesn't open when the
  cursor is merely put in a tag, and `# ` at the start of a line is still a heading (`apps/web/src/tagMarks.ts`).
- **In the sidebar.** A **Tags** section under the folders, which folds away: every tag with its note count,
  nested tags indented under their parents (a parent shows even when only its children are used). Selecting one
  lists its notes and its children's. A new note there (⌘N, or Return in the search field) starts tagged.
  Dropping notes on a tag tags them. Right-click (or the list's ••• menu): **Rename Tag** (in place, in every
  note, children too: `#work/clients` becomes `#job/clients`; `#workshop` is left alone) and **Delete Tag** (out
  of the notes' text; the notes stay). Both say how many notes changed and can be undone (`apps/web/src/tags.ts`,
  `tagEdits.ts`).
- **On notes.** **Tag** ▸ in a note's ••• and right-click menus (and the Mac app's Note menu) lists the tags in
  use, ticked where the note has it; ⌘K has **Tag Note #…** for each. The tag goes on a last line of tags, or a
  new line.
- **Search.** `#work` and `tag:work` find the tag and the tags under it, with suggestions and the usual
  underline for one that isn't in use. Go to… in ⌘K lists the tags.
- **Smart Folders.** While there's a search, a button at the end of the field saves it as a Smart Folder (⌘K:
  **Save Search as Smart Folder**), named in place. Searching inside a folder, Unfiled, a tag, Open To-dos or
  Flagged saves that too (`in:Recipes flour`). It sits with the folders, with its own symbol and a count; its
  search shows under the field with **Edit**, which puts it back in the field (Return or Save keeps the change,
  Cancel or Escape doesn't). Notes aren't put in it: it isn't in Move to or the Move sheet, notes can't be
  dropped on it, and deleting it moves nothing. A new note in one goes to the folder its search names, tagged
  with the tags it names. It's a folder record with a `query` (§10), so it syncs and is renamed, coloured,
  ordered and deleted like a folder.
- **While you work in one.** In a tag or a Smart Folder, the open note stays in the list until you leave the
  view, even if an edit makes it stop matching (a tag being retyped).
- **Assistants.** `list_tags` lists the tags with how many notes have each. `search_notes` reads `#tag` as a tag
  (children included; not `#workshop` or code), as the app does. `list_folders` and `create_note` leave Smart
  Folders out (one named as the folder is refused, saying it's a saved search); `create_folder` makes a real
  folder even when a Smart Folder has the name.
- **Two fixes found on the way.** The open note no longer puts back its old text when you leave it after its
  text changed from outside (sync, an assistant, Flagged, now a tag rename): its last save was still holding the
  earlier version. And anything that edits notes' text from outside saves what was just typed in the open note
  first, so the last few keystrokes aren't lost or undone. A new note now starts with the cursor in its title
  (the editor's trailing empty line had been taking it).
- **Tests.** Shared: where tags start and end (formatting, code, links, punctuation), renaming and removing whole
  tags. Server: Smart Folders sync (and an older app's save keeps the search), aren't places for notes over MCP;
  `list_tags`; `#tag` search. Web: `#`/`tag:` search and suggestions; the tag list (counts, nesting, the Trash).
  End-to-end: typing and completing a tag, the sidebar, ⌘-click, search, a drop, rename and delete with Undo
  (and that leaving the note keeps the rename); saving, renaming and editing a Smart Folder, Move to without it,
  a new note in it, deleting it. The every-command tour covers the new commands.

Not done: a tag colour or icon, and pinning tags; a Smart Folder's search can't yet say "edited this week" (no
`edited:` operator) — later, if wanted.

#### 7c — Templates, tables and gallery view — done Dec 16, 2026

What shipped:

- **Tables.** ⌥⌘T, `/table`, or the format bar's table button puts a 3×3 table with a header row where the
  cursor is (not in a list item or code). Tab moves to the next cell and adds a row in the last one; Shift-Tab
  goes back (Tab no longer nests list items while in a table). In a table, the format bar's button turns into
  **Table Options**; it and the table's grip open its menu: Add Row Above/Below, Add Column Left/Right, Header
  Row and Header Column (ticked when on), Delete Row/Column/Table, then the grip's own Duplicate and Move. The
  same commands are in ⌘K's new Table group and the Mac app's Format ▸ Table. Columns can be widened by dragging
  their edge; a wide table scrolls sideways (TipTap's table extension, `apps/web/src/tables.ts`).
- **Tables in Markdown.** They travel as GitHub pipe tables: a header row, then `| --- |` (`:---:` and `---:` for
  centred and right-aligned columns), a `|` in a cell written `\|`, and a cell's second paragraph after `<br>`. A
  table without a header row gets an empty one, as GFM needs. Text that only looks like a table row isn't taken
  for one (`packages/shared/src/markdown.ts`). The MCP tools' descriptions say so.
- **Gallery view.** View options ▸ **View as Gallery** (⌘2 in the Mac app; ⌘1 for the list) shows a view's
  notes as cards: the note's first lines drawn small (title, headings, text, checklists with their boxes,
  bullets, numbers, quotes, code, a table's first rows), then its title, when and the row's facts. Each view keeps
  its own choice, like its sort. On a wide screen the cards take the room of the list and the note; a card opens
  its note there, with a Back button (and Escape) to the cards. Arrow keys move across the grid (← from the first
  card in a row goes to the sidebar); Return opens; ⌘-click, Shift-click, right-click and dragging to a folder
  work as in the list. Two columns on a phone. The preview reads the note in an inert document and draws it
  again from text, so the note's own markup never reaches the page (`apps/web/src/notePreview.tsx`).
- **Templates.** A note can be a template (`template` on the note, §10). Templates live in a **Templates** view
  at the bottom of the sidebar, by name, and in no other view, count, search, tag list or Smart Folder. Its empty
  state offers **Add Starter Templates**: Meeting Notes, Daily Journal, To-do List and Project Plan (with a
  table). A new note there is a template. An open template says so, without the folder and reminder buttons, and
  has **Use Template**.
- **Starting from one.** **New Note from Template** ▸ in the list's ••• menu, **New Note from …** for each
  template in ⌘K, File ▸ New Note from Template… in the Mac app, or Use Template. The note goes where a new note
  would, with `{{date}}` and `{{time}}` filled in (in the device's own format) and the cursor where `{{cursor}}`
  was. **Save as Template** in a note's menus copies it as a template (with Undo).
- **Assistants.** `list_templates` gives each template's Markdown, to fill in and pass to `create_note`;
  `list_notes`, `search_notes`, `list_tags` and note links leave templates out.
- **Tests.** Shared/web: pipe tables both ways, and text with pipes that isn't one. Server: templates sync and
  survive an older app's save, `list_templates`, kept out of lists, searches and tags; a table through
  `create_note` and `get_note`. End-to-end: a table by keyboard and its menu (columns, header row, deleting a row
  and the table) with the Markdown it saves; the gallery's cards, arrow keys, opening and coming back; templates
  from the starters to a note with the date and cursor in place, Save as Template and Use Template. The Markdown
  round trip includes a table; the every-command tour covers the new commands.

Not done: merged cells, and sorting a table by a column; a cover image on gallery cards (waits for images);
placeholders beyond `{{date}}`, `{{time}}` and `{{cursor}}`.

#### 7d — Quick capture — done Dec 16, 2026

What shipped:

- **Quick Note on the Mac.** ⌃⌥⌘N in any app, File ▸ Quick Note or the Dock menu opens a small window over
  whatever you're doing (on every Space, full-screen apps too), near the top of the screen the pointer is on. The
  first line is the note's title; `[ ] ` starts a checklist; a folder menu picks where it goes (remembered; Unfiled
  by default). **⌘↩ / Add Note** adds it, says so, and hides the window; **Esc** hides it and keeps what was typed
  for next time. The note appears in the main window at once (`apps/web/src/QuickNote.tsx`, `#quick-note`).
- **Choosing the shortcut.** Settings ▸ **Quick Note** (Mac app only): ⌃⌥⌘N, ⌃⌥N, ⌃⌘N, ⌃⌥Space or Off. If another
  app holds the one picked, it says so. Kept in the app's own settings file, not synced.
- **Share sheet on iPhone.** ProperNotes is in the share sheet for a web page, a link or text. It shows Title, Note,
  the link's site and a Folder picker; **Save** puts it in an inbox the app and its extensions share, and the
  app turns it into a note when it next opens or comes forward ("Added … from the share sheet", with Undo). A
  page's title becomes the note's title, then the link (`ios/App/ShareExtension`, `apps/web/src/capture.ts`).
- **Widgets.** **New Note** (small, and a round Lock Screen widget) opens a new note. **Recent Notes** (medium and
  large) has Note and Checklist buttons and the latest 3 or 6 notes, pinned first, with checklist progress;
  tapping one opens it. The app writes what the widget shows a second after notes change, and asks iOS to
  redraw it (`ios/App/Widgets`).
- **Links into the app.** `propernotes://new`, `propernotes://new?checklist=1`, `propernotes://note/<id>` and
  `propernotes://search`, for widgets, Shortcuts and other apps (`parseAppLink` in `apps/web/src/captureText.ts`).
- **Smaller fixes it needed.** A note that is only an empty checklist counts as empty, so it's dropped like a
  blank note and is titled "New Note", not "[ ]" (`isBlankBody` and `noteTitle` in `packages/shared`). Sync runs
  in one window at a time (Web Locks), since the Mac app can have several windows saving notes.
- **Tests.** Unit: a shared page, shared text, the `propernotes://` links, a Quick Note's title, an empty
  checklist. iPhone simulator: Safari ▸ Share ▸ ProperNotes ▸ Save, then the note in the app; both widgets in the
  gallery and on the Home Screen; a widget's note opening it; `propernotes://new?checklist=1`. Mac app, scripted
  with its own data folder: the shortcut and menu item, the window over the main one, ⌘↩ adding a note the main
  window lists, Esc keeping the draft, and changing or turning off the shortcut.

Not done: the web app as a share target (Web Share Target API); images and files from the share sheet (wait for
attachments); widget settings (choose a folder) and ticking checklist items from a widget; recording any key
combination for Quick Note (four choices for now); the share extension and widgets on a real iPhone (simulator
only), and Quick Note on Windows and Linux.

---

## 9. Platform specifics

### 9.1 iPhone (Capacitor)

- **Toolbar above the keyboard:** `Keyboard.setAccessoryBarVisible({ isVisible: false })`, then position the
  format strip with the `keyboardWillShow` height (and `visualViewport` in the PWA). The strip scrolls sideways like
  iOS 26 Notes: Aa · checklist · bullets · numbers · indent · outdent · move up · move down · flag · undo · redo ·
  hide keyboard.
- **Navigation:** stack transitions with an interactive left-edge swipe (Motion drag + `--ease-ios`); nothing
  interactive within 16 px of the left edge.
- **Touch:** ≥ 44 pt targets; swipe actions on rows; long-press menus (Base UI ContextMenu, 500 ms) with a haptic.
  **Prototype early:** drag activation (250 ms), long-press menus (500 ms) and iOS's own text callout compete for
  the same gesture.
- **Look:** a light touch of iOS 26 "Liquid Glass" only on floating bars (translucent `backdrop-filter`), never on
  note rows or text; system keyboard, alerts and share sheets already provide the real thing.
- **Pin Capacitor plugins to 8.x** until the app moves to Capacitor 9 deliberately (it needs iOS 16+, Xcode 27, Node 24).

### 9.2 Mac app (Electron)

- **Menu bar from the registry:** File (New Note, New Folder, Close), Edit (Undo, Redo, Find…), Format (Title,
  Heading, Subheading, Body, Monostyled; Bold…; Lists ▸; Checklist ▸ Check All, Uncheck All, Delete Checked; Indent,
  Outdent; Move Item Up/Down), Note (Pin, Move to…, Duplicate, Delete), View (Sidebar, Sort By ▸, Group by Date,
  Text Size), Window, Help (Keyboard Shortcuts). Disabled, not hidden, when unavailable.
- **Native context menus** via `webContents` `context-menu` + `Menu.popup({ frame })` (also brings macOS Writing
  Tools and Services); HTML menus on web and iPhone. Both come from the same command lists.
- **Window chrome:** `titleBarStyle: "hiddenInset"`, traffic lights over the sidebar, `vibrancy: "sidebar"`.
- **Quick Note (Phase 7d):** ⌃⌥⌘N in any app opens a small floating capture window; the shortcut is chosen in
  Settings.

### 9.3 Web / PWA

- Browser-safe keymap (§7.1); the `?` sheet shows the web variants.
- Installed PWA windows get the Mac keymap.
- View Transitions for pane swaps where supported; plain fades otherwise.

---

## 10. Data, sync and AI-connector implications

Most of this plan is UI-only. These items touch the data model and must round-trip through sync **and** the
Markdown used by the MCP tools (`packages/shared/src/index.ts` `htmlToText`/`markdownToHtml`), or Claude/ChatGPT
edits will silently strip them:

| Feature | Storage | Markdown for MCP | Server change |
|---|---|---|---|
| Numbered lists, quotes, dividers, code blocks | Already in the schema (StarterKit) | `1.`, `>`, `---`, fenced code (add to `markdownToHtml`) | none |
| Highlight | `<mark>` | `==text==` | none |
| Links | `<a href>` (StarterKit Link) | `[text](url)` | none |
| Collapsible sections | collapse state is per-device UI state, not synced | — | none |
| Search text cache | new local Dexie field `text` (lowercased plain text) | — | none (Dexie schema v3) |
| Note links | An ordinary `<a href="…/#/note/<id>">` (Phase 4; kept in Phase 7, as every link survives sync and Markdown as it is) | `[Title](…/#/note/<id>)` out; `[[Note title]]` in, resolved by title on write (Phase 7) | none |
| Tags | parsed from `#tag` text (Phase 7: `noteTags` in `packages/shared/src/tags.ts`; not in code or links) | `#tag` as-is | none stored; MCP `list_tags`, and `#tag` in `search_notes` (Phase 7) |
| Smart Folders | a `Folder` with `query` (the search text), synced like `color` (Phase 7) | — | `folders.query` column; MCP folder tools leave them out (Phase 7) |
| Dates on checklist items | `data-due="2026-12-20"` on `<li>` (Phase 7) | `📅 2026-12-20` suffix (Phase 7) | none |
| Tables | `<table>` with `<th>`/`<td>` cells holding paragraphs (TipTap Table, Phase 7) | GFM pipe table; `\|` in a cell, `<br>` between its paragraphs (Phase 7) | none |
| Templates | `template: true` on the note, synced like `remindAt` (Phase 7) | — | `notes.template` column; MCP `list_templates`, and templates left out of the other note tools (Phase 7) |
| Gallery view | per-view setting on the device, like the sort | — | none |
| Quick capture | ordinary notes; on iPhone the share-sheet inbox and the widget's note list live in the App Group `group.com.meggerling.notes`, on the device only (Phase 7) | — | none |
| Folder order, color, icon, nesting | new `Folder` fields `sortOrder`, `color`, `icon`, `parentId` | `list_folders` returns them | DB migration + sync fields |
| Note list sort/grouping, density, shortcut settings | local settings per device | — | none |

Every new node or mark gets a round-trip test in `apps/server/test/shared.test.ts`.

---

## 11. Quality bar and testing

- **Playwright e2e** for every command: run via shortcut, via palette and via menu; assert the same result.
  Keymap tests run against the web and the Mac profiles.
- **Accessibility:** axe in CI; a VoiceOver pass on Mac and iPhone per phase; the token contrast test.
- **Motion:** everything respects `prefers-reduced-motion`; a debug setting slows motion ×5 for review.
- **Performance budgets:** 60 fps scrolling 5,000 notes; search results in < 50 ms for 5,000 notes; open a note in
  < 100 ms; added JavaScript ≤ ~80 KB gzipped, lazy-loaded where possible.
- **Devices per phase:** a physical iPhone (keyboard open/closed, one-handed, swipe back), the Mac app, Safari, Chrome.

---

## 12. Risks and decisions

**Decided (Dec 15, 2026)**

1. Visual direction: the redesign. ✔
2. Component library: Base UI. ✔
3. Flags keep ⌥⌘1/2/3/0; text styles move to Apple's ⇧⌘T/H/J/B. ✔
4. Single-key shortcuts (N, /, j/k, g-sequences) on by default, list or sidebar focused only, with an off switch. ✔

**Taken as recommended when Phase 6 started (Dec 16, 2026)**: say if either should change.

5. Mac app context menus: **native** (vs the same HTML menus as web). ✔
6. Organization scope for 2027: **folder order and the redesign's ink picker first** (plus icons); tags and
   nested folders later (they change sync and MCP). ✔

**Risks**

- **CRDT compatibility** (roadmap §4): today `reorderList` replaces a list's whole contents, which under Yjs would
  lose or duplicate concurrent edits, and two devices would both re-sort. Phase 3 fixes this up front.
- `@dnd-kit/react` is 0.x: pin it and wrap it behind ProperNotes' own `useDraggableRow` so a swap stays local.
- Touch gesture collisions on iPhone (drag vs long-press vs text callout): prototype in Phase 3 on a device.
- Markdown round-trip: any format not handled in `packages/shared` is lost when an assistant edits a note.
- Capacitor 9 is now `latest` on npm: installing plugins without `@8` breaks the iOS build.
- View Transitions need iOS 18+; feature-detect and fall back.
- Electron accelerators and renderer key handlers firing twice: the menu owns accelerators on Mac (test it).
- Animation jank in WKWebView: transform/opacity only, measured in Safari's timeline on a real device.

---

## 13. Sources

- Apple Notes Mac shortcuts: https://support.apple.com/guide/notes/keyboard-shortcuts-apd46c25187e/mac
- Bear shortcuts: https://bear.app/faq/mac-keyboard-shortcuts · Craft shortcuts: https://support.craft.do/en/introduction/shortcuts · Craft gestures: https://support.craft.do/en/introduction/mobile-features/gestures
- Notion: https://www.notion.com/help/keyboard-shortcuts · Obsidian: https://obsidian.md/help/Plugins/Quick%20switcher, https://obsidian.md/help/hotkeys, https://forum.obsidian.md/t/separate-commands-for-moving-indenting-a-single-list-item-vs-all-of-its-children-or-add-toggle-to-change-the-behavior/121647
- Evernote: https://evernote.com/blog/command-control-essential-evernote-shortcuts/, https://evernote.com/blog/11-advanced-search-techniques/
- Google Keep: https://support.google.com/keep/answer/12862970 · Todoist: https://www.todoist.com/help/articles/use-task-quick-add-in-todoist-va4Lhpzz, https://www.todoist.com/help/articles/use-keyboard-shortcuts-in-todoist-Wyovn2
- Linear: https://linear.app/docs/creating-issues.md, https://linear.app/changelog/2019-10-07-contextual-command-menu, https://linear.app/changelog/undo-actions · Things 3: https://culturedcode.com/things/support/articles/2785159/
- Apple HIG: https://developer.apple.com/design/human-interface-guidelines/motion, https://developer.apple.com/design/human-interface-guidelines/keyboards · WWDC23 springs: https://developer.apple.com/videos/play/wwdc2023/10158/
- Animation practice: https://emilkowal.ski/ui/you-dont-need-animations, https://emilkowal.ski/ui/good-vs-great-animations · iOS transition curves: https://github.com/ionic-team/ionic-framework/blob/main/core/src/utils/transition/ios.transition.ts
- Undo over warnings: https://alistapart.com/article/neveruseawarning · Accessible toasts: https://www.scottohara.me/blog/2019/07/08/a-toast-to-a11y-toasts.html · WCAG 2.1.4: https://www.w3.org/WAI/WCAG21/Understanding/character-key-shortcuts
- Browser-reserved keys: Chromium `chrome/browser/ui/accelerator_table.cc` (`kReservedCommandIds`)
- Libraries: https://base-ui.com, https://github.com/mui/base-ui/releases, https://motion.dev/docs/react-reduce-bundle-size, https://github.com/clauderic/dnd-kit, https://github.com/jamiebuilds/tinykeys, https://github.com/ueberdosis/tiptap/tree/main/packages, https://capacitorjs.com/docs/apis/keyboard, https://www.electronjs.org/docs/latest/api/menu
