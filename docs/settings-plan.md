# Settings plan: your defaults and each note's own options

*Dec 17, 2026. Status: phase 1 built (Dec 18, 2026), on branch `claude/note-list-options`. Decisions in §11 taken as
recommended. Where the build differs from the proposal, §12 says how.*

## Summary

Today one rule sorts every list in every note: flagged items jump to the top (red, then yellow, then green), and
nothing can turn that off. Settings has one list switch, Move Checked Items to Bottom, but it is stored per device,
even though it rewrites the note's order. A single list can be set to Keep Sorted, but that setting lives in the
note's HTML, and it is lost when Claude or ChatGPT rewrites the note.

This plan splits the options into layers. Each one inherits from the layer below it:

| Layer | What it decides | Stored | Who it applies to |
|---|---|---|---|
| Built-in | The fallback | Code | Everyone |
| **Your defaults** (Settings ▸ Lists) | How lists behave in any note that hasn't chosen for itself | Your account (phase 2; on this device until then) | All your devices |
| **Note options** (note ••• ▸ Lists) | How this note's lists keep their order | On the note, synced | Every device and person with the note |
| **List** (item menu ▸ Sort List) | An exception for one list | In the note's text (already exists) | Every device and person with the note |

What changes:

1. **Flagged Items on Top becomes an option, off by default.** Flags still show, get counted and appear in the
   Flagged view. They just don't move items unless the note asks for it.
2. **New note options:** Flagged Items on Top, Checked Items at Bottom, and Keep Lists Sorted By.
3. **Settings ▸ Lists holds your defaults for those three options.** A note follows your defaults until you change
   one of its options, and then it keeps its own value for that option only.
4. **Each setting is stored where it belongs.** Settings that change a note's content go with the note. Settings
   about your screen stay on the device. Your other preferences follow your account.

Phase 1 (≈ 3–4 days) ships the sorting options. Phase 2 (≈ 3 days) syncs your defaults across devices and should
follow straight after. Phase 3 adds more note options; pick them by appetite.

---

## 1. Today

| What | Decided by | Stored | Code |
|---|---|---|---|
| Flagged items rise to the top of every list, and an item can only be dragged among items with the same flag | Hard-coded, no switch | — | `apps/web/src/listTools.ts:272` `sortKey`, `:342` `groupRange`, `:516` `sortAllLists` |
| Checked items sink to the bottom | Settings ▸ Lists ▸ Move Checked Items to Bottom (on) | This device (`quill.settings`) | `settings.ts:18`, `Editor.tsx:156` |
| One list kept sorted (Priority, A→Z, Z→A, edited, created) | Item menu ▸ Sort List ▸ Keep Sorted | On the list in the note's HTML (`data-sort-auto`, `data-sort`) | `listTools.ts:936–947`, `Editor.tsx:958–1004` |
| Ticking an item in the Flagged view re-sorts its list | Its own copy of the hard-coded rule | — | `actions.ts:308–317` |
| Note list sort, group by date, compact, gallery, folded Pinned shelf | View menu, per view | This device (`quill.views`) | `viewPrefs.ts` |
| Folded checked items, folded sections | Per note | This device | `listTools.ts:653`, `sections.ts:102` |
| Smart punctuation | Always on | — | `Editor.tsx:130` |
| Single-key shortcuts, Quick Note keys, change alerts, Work Offline | Settings | This device | `settings.ts`, `SettingsSheet.tsx` |
| Pinned, folder, reminder, template | Per note | Synced on the note | `packages/shared/src/index.ts:62` |

The Claude and ChatGPT tools also tell assistants that "flagged items are kept at the top of their list"
(`apps/server/src/mcp.ts:51`).

## 2. What's wrong with that

1. **Priority sorting applies everywhere.** Even where flags are only markers (a reading list, or meeting notes
   with one red "blocker"), the list reshuffles every time an item is flagged. You also can't drag an unflagged item
   above a flagged one.
2. **The "master" settings aren't shared between devices.** Every setting is per device. Move Checked Items to
   Bottom can be on for the iPhone and off on the Mac. Because sorting rewrites the note, whichever device edits
   last decides the order. Once notes can be shared (the sharing plan), two people's devices would fight over the
   order the same way.
3. **A list's Keep Sorted doesn't survive assistant edits.** The Markdown that `update_note` reads and writes
   (`packages/shared/src/markdown.ts`) has nowhere to keep `data-sort-auto`. A `replace` edit silently turns
   Keep Sorted off.
4. **There are no note-level options at all.** Nothing sits between "every note" and "one list".

## 3. Principles

1. **Settings that change a note's content belong to the note.** Sorting reorders the note's text, so its rules
   sync with the note. Every device, and everyone the note is shared with, then sees the same order.
2. **Settings are defaults, and a note can choose for itself.** A note follows your defaults until you change one
   of its options. From then on it keeps that one option. Everything else still follows your defaults.
3. **Nothing moves unless you asked for it.** By default only checked items move: that's the usual checklist
   convention and today's behaviour.
4. **Screen preferences stay on the device; the rest follows your account.** Theme, text size, list density and
   panes stay on each device. Preferences you'd want on every device follow your account. Each Settings section
   says which applies: "All your devices" or "This device".
5. **Every option is a command,** available from ⌘K, the menus and the Mac menu bar (one registry, as the UX plan
   requires).

## 4. How a list decides its order

For each list, each rule comes from the nearest layer that sets it:

```
list (Sort List ▸ Order)  →  note (••• ▸ Lists)  →  your defaults (Settings ▸ Lists)  →  built-in
```

| Rule | Can a list set it? | Note | Your default | Built-in |
|---|---|---|---|---|
| Flagged items on top | Only through Order ▸ Priority (see §6) | Yes | Off | Off |
| Checked items at bottom | No | Yes | On | On |
| Order | Yes | Yes | Manually | Manually |

The order works like today's sort key (`listTools.ts:318`). Items are grouped first: by flag colour (when Flagged
Items on Top is on), with checked items last (when Checked Items at Bottom is on). Then each group is ordered:
"Manually" leaves the items where they are; otherwise they sort A→Z, by date, and so on.

**A note stores only the options you changed on it.** Changing a default reaches every note that hasn't chosen for
itself, without rewriting any notes. This matters because changing any note field updates its `updatedAt`
(`actions.ts:22`), and `updatedAt` is also the "Date Edited" sort key. Rewriting every note would send all of them
to the top of Date Edited at once (see decision 2 for the alternative).

**A shared note carries all its rules.** When a note is shared, its current rules are written onto it, so every
member's device sorts it the same way, whatever their own defaults are. That's one write, done once.

## 5. Note options

### 5.1 The options

| Option | Values | Default | Applies to | Phase |
|---|---|---|---|---|
| **Flagged Items on Top** | On / off | Your default (Off) | Every list in the note: red, then yellow, then green, then the rest | 1 |
| **Checked Items at Bottom** | On / off | Your default (On) | Every checklist in the note. It also decides whether checked items can fold into "N Completed" | 1 |
| **Keep Lists Sorted By** | Manually · A→Z · Z→A · Recently Edited · Least Recently Edited · Newest First · Oldest First | Your default (Manually) | Lists in the note that don't set their own order | 1 |
| Full Width | On / off | Your default (Off) | The note's text column (useful for wide tables) | 3 |
| Visible to Claude & ChatGPT | On / off | Your default (On) | The whole note. When off, the assistant tools can't find, read or change it | 3 |
| Editors Can Invite | On / off | Off | Shared notes. Already in the sharing plan (its decision 6) | sharing |

### 5.2 Where they appear

**Note ••• menu (Mac and web),** after Find:

```
Lists                       ▸   Using your defaults            ← or "This note's own settings"
                                ✓ Flagged Items on Top
                                ✓ Checked Items at Bottom
                                ──────────────────────────
                                Keep Sorted By
                                ● Manually
                                ○ A → Z
                                ○ Z → A
                                ○ Recently Edited
                                ○ Least Recently Edited
                                ○ Newest First
                                ○ Oldest First
                                ──────────────────────────
                                Use My Defaults
```

- **iPhone** (no room for submenus): ••• ▸ **List Options…** opens a sheet with the same switches and a picker.
- **⌘K:** Flagged Items on Top, Checked Items at Bottom, Keep Lists Sorted By… (opens the choices), and Use My
  Defaults for Lists. **Mac menu bar:** Note ▸ Lists ▸, with the same items.
- **Use My Defaults** clears the note's own values. It's enabled only when the note has any.
- The submenu is always there, even in a note without a list yet, so you can set up a note before you write the
  list.

### 5.3 How the options behave

- **Turning a rule on** sorts the note's lists at once, with the usual slide (`ListMotion`). A toast says
  "Flagged items on top · Undo". A single Undo turns the rule back off and puts the items back where they were.
  Implementation: record the re-sort outside the editor's history (`addToHistory: false`) and push one entry onto
  the app's undo stack (`undo.ts`) that restores both the option and the order. ⌘Z reaches it as it reaches Pin
  and Move: from anywhere but the text (a menu gives focus back to its button). While you're typing, ⌘Z undoes
  text, as for every other app action.
- **Turning a rule off** moves nothing. Items stay where they are, and you can now drag them past each other.
- **Any order other than Manually** locks the list's order, as Keep Sorted does today. You can't drag the items,
  and Move Up/Down are disabled with a hint. An item you're typing in falls into place once you leave it
  (`typingIn`, `listTools.ts:324`).
- **Flags work the same when they don't sort:** their colour, the Flagged view, the counts in the note list, and
  ⌥⌘1/2/3.
- **Ticking an item in the Flagged view** follows the note's rules. Today that view has its own copy of the
  sorting rule (`actions.ts:308`). The fix is to move the sort key into `packages/shared`, so the editor, the
  Flagged view and later the server all use the same rule.
- **Assistant edits:** when Claude or ChatGPT adds a flagged item to a note with Flagged Items on Top, the item
  stays where it was written. The list falls into order the next time someone edits the note on a device. This is
  today's behaviour; phase 3 can sort on the server instead.
- **Templates:** Save as Template and Duplicate copy the note's own options. A note started from a template gets
  the template's options. So a "Groceries" template with flags on top makes every new grocery list behave that
  way. That covers most of what folder defaults would do (decision 4).
- **Date Edited:** changing a note's options moves the note up in Date Edited, just like pinning it or moving it
  to another folder does today.

## 6. List level (item menu ▸ Sort List)

The list's Sort List panel stays. Its Keep Sorted switch becomes an **Order** choice, and three things change:

1. **The first choice is "Same as Note"** (shown in grey with the note's order, e.g. "Same as Note (Manually)").
   It's selected when the list hasn't set its own order. **"Manually"** is a choice of its own, so one list can
   stay hand-ordered in a note sorted A→Z.
2. **Order ▸ Priority now means "this list keeps flagged items on top"**, even when its note doesn't. That gives a
   note with one task list and some plain lists flags-first in the task list only, and lists already set to Keep
   Sorted ▸ Priority keep working as they do now. Every other order follows the note's flag and checked grouping.
3. **The hint text** (`Editor.tsx:1001`) says what actually applies, e.g. "Checked items go to the bottom (this
   note's setting). Sub-items move with their item."

One-time sorting stays as it is (Sort Once By, Reverse Order). That includes **Sort Once By Priority**: a way to
gather the flagged items at the top once, without making it stick.

The stored attributes are compatible: `data-sort-auto` plus `data-sort="manual" | "priority" | "alpha" | …`
means the list sets its own order. No `data-sort-auto` means Same as Note.

**Not added:** per-list switches for Flagged or Checked. Each would need three states (on, off, same as note) for
a rare need, and like any list-level setting it would be lost on an assistant rewrite (problem 3). If people ask,
they can be added later as `data-flags-first` and `data-checked-last` on the list.

## 7. Settings

Each section header gets a caption: **All your devices** or **This device**. Until phase 2, every section is
"This device", as it is today.

| Section | Setting | Default | Scope | Status | Phase |
|---|---|---|---|---|---|
| Account | Signed in as, email, password, sign-in methods, Sign Out, Delete Account | — | Account | Exists | — |
| Account | Work Offline | Off | This device | Exists | — |
| **Lists** | Flagged Items on Top | **Off** | All your devices | New (today: always on, no switch) | 1 |
| | Checked Items at Bottom | On | All your devices | Moved (today: "Move Checked Items to Bottom", per device) | 1 |
| | Keep Lists Sorted By | Manually | All your devices | New | 1 |
| **Writing** | Smart Punctuation (curly quotes, —, …) | On | All your devices | New (today: always on) | 2 |
| | Check Spelling | On | All your devices | New (today: the browser's default) | 2 |
| **Note List** | Sort and group for views you haven't set | Date Edited, grouped by date | This device | New (`DEFAULT_VIEW` in `viewPrefs.ts`; the view menu still remembers each view's own choice) | 2 |
| **New Notes** | Visible to Claude & ChatGPT | On | All your devices | New | 3 |
| | Full Width | Off | All your devices | New | 3 |
| | Start From | Blank, or a template | All your devices | New | 3 |
| **Appearance** | Theme, Text Size, Reduce Motion | System | This device | Already planned (UX plan §6.9) | — |
| Keyboard | Single-Key Shortcuts, Show All Shortcuts | On | This device | Exists | — |
| Quick Note (Mac) | Shortcut in Any App | ⌃⌥⌘N | This device | Exists | — |
| Notifications (iPhone) | Notes Changed on Other Devices | Off | This device | Exists | — |
| Claude & ChatGPT | Connector link | — | Account | Exists | — |

The Lists section's caption reads: *"For notes that haven't chosen for themselves. To change one note, use its
••• menu ▸ Lists."*

Why each setting has its scope:

- **Lists and Writing follow your account.** You'd want them the same on every device. A Lists default that
  differed between devices would sort the same note differently on each one.
- **Note List and Appearance stay on the device.** A phone and a 27-inch screen want different density and text
  size, and the view menu already remembers each view's choices per device.
- **Keyboard stays on the device,** because an iPhone without a keyboard and a Mac need different shortcuts.

Some things are left out of Settings on purpose: each view's sort (the view menu sets it), folded items and
sections, pane widths and the hidden sidebar. The app remembers these where you set them.

## 8. Data model and sync

### 8.1 Note options (phase 1)

```ts
// packages/shared/src/listRules.ts, re-exported from index.ts
export type ListOrder = "manual" | "alpha" | "alpha-desc" | "edited" | "edited-old" | "newest" | "oldest";

export interface ListRules {
  flagsFirst: boolean;
  checkedLast: boolean;
  order: ListOrder;
}
/** What a note sets for itself: only the rules it changed. */
export type NoteListRules = Partial<ListRules>;

export const BUILT_IN_LIST_RULES: ListRules = { flagsFirst: false, checkedLast: true, order: "manual" };

/** A note's rules: its own, then your defaults. */
export function noteListRules(defaults: ListRules, own: NoteListRules | null | undefined): ListRules;
/** One list's rules: its own Keep Sorted (Priority: flags on top in this list), else its note's. */
export function rulesForList(note: ListRules, own: ListSort | null): ListRules;
/** Sort group and order over plain item data, shared by the editor and the Flagged view. */
export function itemGroup(item: { priority?: string | null; checked?: boolean }, rules: ListRules): number;
export function sortedIndices(items: SortableItem[], rules: ListRules): number[];
/** Known rules with valid values only; null if none are left. Used on every write. */
export function cleanListRules(v: unknown): NoteListRules | null;
```

```ts
// packages/shared/src/index.ts
export interface Note {
  // …
  /** How this note's lists keep their order, where it differs from your defaults. Older clients leave it out. */
  lists?: NoteListRules | null;
}
```

The field is `Note.lists` rather than a general `options` object. Phase 3's options will be fields of their own,
so each can be left out by older clients on its own.

- **Server:** `addColumn("notes", "list_rules", "TEXT")` (JSON). When a push leaves `lists` out, the stored value
  stays, as `template` does. Unknown keys and bad values are dropped (`cleanListRules`), which also bounds the size.
- **Web:** `LocalNote` carries `lists`. It's not indexed, so Dexie needs no new schema version. Sync sends and
  receives whole notes already, so it needed no change.
- **Conflicts:** last writer wins on the note, as with `pinned`. The sharing plan's sync v2 can merge per field
  later.
- **Claude and ChatGPT:** the connector's instructions stop promising that flagged items always rise
  (`mcp.ts`): write items in the order you want them, and the app sorts them where the note asks for it.
  `fetch` doesn't return the rules yet; assistants reading and setting them is phase 3.
- **Markdown:** no change. The options live outside the note's text, which is why they survive assistant rewrites.

### 8.2 Your defaults (phase 2)

- **Storage:** on the account, as a `prefs` JSON column on users with an `updatedAt` per key. Merging is
  last-writer-wins per key, so changing Smart Punctuation on the Mac and Lists on the iPhone at the same time keeps
  both changes.
- **Sync:** prefs come down in the sync pull when they've changed since the cursor, and go up like notes, so
  changing them works offline.
- **No account:** someone using ProperNotes without an account keeps them on the device.
- **Upgrading:** on the first sync after the update, if the account has no Checked Items at Bottom value yet, it
  takes this device's old `sinkChecked`.

Until phase 2 ships, the defaults are read from `quill.settings` on each device, just as Move Checked Items to
Bottom is now. That's no worse than today, but it's why phase 2 should follow phase 1 directly.

### 8.3 Existing notes and lists

- **Existing notes have no `lists`,** so they follow your defaults. Flagged items already at the top stay there.
  With Flagged Items on Top off, they just don't move again.
- **Lists set to Keep Sorted ▸ Priority** keep flagged items on top (see §6).
- **Lists set to Keep Sorted ▸ A→Z (or any other order) change slightly.** They used to keep flagged items on top
  as well. Now they follow the note's rule, which is off by default, so a flagged item in such a list sorts
  alphabetically with the others. This is rare; mention it in the release note.
- **The update rewrites nothing:** no notes are re-synced, and no notes jump to the top of Date Edited.

## 9. Code changes for phase 1

*As proposed. §12 has what was built and how it differs.*

| File | Change |
|---|---|
| `packages/shared/src/listRules.ts` (new), `index.ts` | `ListOrder`, `ListRules`, `NoteOptions`, `Note.options`, `listRules()`, and the sort key and comparison moved here from `listTools.ts` (taking plain data, so the Flagged view and the server can use them) |
| `apps/server/src/db.ts` | `notes.options` column; keep it when a push leaves it out; validation; return it in the pull |
| `apps/server/src/mcp.ts` | Tool description (`:51`); `fetch_note` returns the list options |
| `apps/web/src/db.ts`, `sync.ts` | Carry `options` |
| `apps/web/src/listTools.ts` | Replace `ListToolsOptions.sinkChecked` with `rules: () => { note: NoteOptions \| null; defaults: ListRules }`. `sortKey`, `sortedOrder`, `groupRange`, `sortAllLists`, `moveItemsTo` and `reverseList` resolve the rules per list. The fold plugin reads `checkedLast` per checklist. A transaction meta re-sorts the note when its options change |
| `apps/web/src/Editor.tsx` | Pass the note's rules (`:156`); item menu: Order with Same as Note and Manually, the hint text, and the `fixed` check (`:958–1004`) |
| `apps/web/src/actions.ts` | `setNoteListOptions` with undo; Duplicate and Save as Template copy options; ticking from the Flagged view uses the shared rules (`:308`); sharing writes the note's current rules onto it |
| `apps/web/src/settings.ts`, `SettingsSheet.tsx` | `listDefaults` replaces `sinkChecked` (reading the old key once); the Lists section |
| `apps/web/src/menus.tsx`, `commands/*.ts`, `desktopMenu.ts` | The Lists submenu, the iPhone List Options sheet, the commands, and the Mac menu items |
| Tests | Shared unit tests for `listRules` and the sort key. Server tests: options round-trip, an old client keeps them, `fetch_note` returns them. The e2e flag and sort checks in `apps/web/e2e/commands.test.mjs` (≈ 30 mentions) that assume flags always rise need updating |

New end-to-end tests:

1. In a note on default settings, flagging an item doesn't move it.
2. Turning on Note ▸ Lists ▸ Flagged Items on Top makes the flagged item rise. Undo puts it back and turns the
   option off again.
3. Another note is unaffected.
4. Order ▸ Priority on one list keeps flags on top in a note where the option is off.
5. With Checked Items at Bottom off in one note, ticking an item doesn't move it, and that note offers no
   "N Completed" fold.
6. Turning the default on in Settings applies to a note that hasn't chosen for itself, but not to one that has.
7. Ticking an item from the Flagged view follows the note's rules.
8. A note's options survive an assistant `replace`.
9. An old client that pushes the note without `lists` doesn't clear them.

## 10. Phases

**Phase 1: note list options (≈ 3–4 days).** The first three options in §5.1, the list changes in §6,
Settings ▸ Lists (on this device for now), the data model in §8.1, and the tests. This phase fixes "priority sort
everywhere".

**Phase 2: defaults that follow you (≈ 3 days).** Account prefs and their sync (§8.2), the section captions, the
Writing section (Smart Punctuation, Check Spelling) and the Note List default sort.

**Phase 3: more note options (pick by appetite).**

- **Visible to Claude & ChatGPT** per note (≈ 2 days). The server enforces it in every MCP tool, in search and in
  counts.
- **Full Width** per note (≈ ½ day).
- **Assistants can read and set list options** through an `options` field on `update_note` (≈ ½ day).
- **The server sorts lists after assistant writes,** using the shared sort key on HTML lists (≈ 1–2 days).
- **Start new notes from a template.**
- **Folder defaults,** if decision 4 goes that way.
- **Reset every note to your defaults.** This needs a separate "content edited" timestamp first, so a bulk change
  doesn't reorder Date Edited.

## 11. Decisions

*All five taken as recommended (Dec 18, 2026).*

1. **Should Flagged Items on Top be off by default?** Recommended: yes, as you asked. Your existing notes stop
   reshuffling when you flag something, and nothing moves when the update installs.
2. **Should notes follow your defaults live, or copy them when created?** Recommended: follow them live, storing
   only what each note changes (§4). Then Settings acts as a real master switch, and nothing rewrites your notes.
   The alternative, copying the defaults onto each new note, means a note never changes behaviour on its own. But
   changing a default would then only affect new notes, and applying it to old ones means rewriting every note,
   which scrambles Date Edited.
3. **Should Checked Items at Bottom stay on by default?** Recommended: yes. It's today's behaviour and what
   checklists usually do.
4. **Should folders have defaults (e.g., every note in Groceries keeps flags on top)?** Recommended: not now.
   Templates cover most of it, and a fourth layer is one more thing to explain. Revisit after phase 2.
5. **Should a note be hideable from Claude & ChatGPT (phase 3)?** Recommended: yes. Today the connector link opens
   every note. It needs server enforcement in every tool.

## 12. Phase 1 as built

What's in, by file: `packages/shared/src/listRules.ts` (the rules and the sort, shared); `apps/server/src/db.ts`
(the `list_rules` column); `apps/web/src/listTools.ts` (rules per list in place of `sinkChecked`, the re-sort when
rules change, and `undoListRulesSort`); `Editor.tsx` (the note's rules into the editor, the item menu);
`actions.ts` (`setNoteLists`, copies keep rules, the Flagged view's tick); `commands/app.tsx` (five commands);
`menus.tsx`, `desktopMenu.ts`, `ListOptionsSheet.tsx`, `SettingsSheet.tsx`, `settings.ts`.

Where it differs from the proposal above:

- **The item menu's Sort List** keeps its Keep Sorted switch rather than becoming an Order choice. Off means the
  list follows its note. On, its choices now start with **Manually**, so one list can stay hand-ordered in a note
  kept A → Z. In a note that keeps its lists in an order, the switch-off panel says so ("This note keeps its lists
  sorted A → Z") instead of offering Sort Once; the menu row reads "Note · A → Z". The hint says what applies.
- **⌘Z** follows the app's rule for its own actions (§5.3), not the editor's last change.
- **Settings ▸ Lists** reads the old Move Checked Items to Bottom value as the starting Checked Items at Bottom
  default, so nothing changes for someone who had turned it off.
- **Opening a note** whose rules changed while it was closed (say, a default in Settings) moves nothing. Its lists
  fall into order with its next change, as they did before for the checked-items switch.
- **Sharing** isn't on main yet, so "sharing writes the note's current rules onto it" waits for it. The sharing
  branch draws lists sorted on screen rather than moving items in the document (its decision 7); merging the two
  means giving its on-screen sort these rules in place of `sinkChecked`.

Tests: shared unit tests for the rules and the sort; a server test that rules sync, survive an older app and an
assistant's rewrite, and drop junk; an end-to-end test of the menu, Undo (button and ⌘Z), A → Z with typing,
Checked Items at Bottom off, another note left alone, and a Settings default; the command tour covers the Lists
submenu and the phone's List Options sheet. The end-to-end tests that expected flags to rise now opt their notes
in. Not covered end to end: Keep Sorted ▸ Priority in a note with flags off (the shared unit test covers its
rules), and ticking from the Flagged view.

## 13. Flags and folders (December 29)

**Flags are slots you can recolour and rename.** A note offers 3 to 6 flags (`ListRules.flagCount`,
default 3), most urgent first. Items still store their flag by the built-in colour's name
(`data-priority="red"` is flag 1, then yellow, green, blue, purple, gray), so existing notes, Markdown
(🔴 🟡 🟢 🔵 🟣 ⚪) and assistants are unchanged. `ListRules.flags` gives any slot its own colour
(`#rrggbb`, any colour) and name; recolouring a slot repaints every flag in it. A recoloured slot without
a name is called after its nearest everyday colour ("Orange"). The colours are CSS custom properties:
your defaults' on `<body>` (`<html>` keeps the theme's, which the colour wells show as the starting point),
a folder's or note's on the editor and on that note's row and Flagged items.

**A folder level between the note and your defaults.** `Folder.lists` holds options for the notes in
it, synced like `Note.lists` (server column `folders.list_rules`; clients from before it leave it out and
the stored ones stay). A note's rules are its own, then its folder's, then your defaults
(`noteListRules(defaults, folder, note)`). Flags merge slot by slot and field by field, so a folder can
recolour flag 1 while your name for it still shows, and a note can rename it again.

**Where:** Settings ▸ Lists (your defaults), a folder's menu ▸ List Options… (Smart Folders hold no notes,
so they have none), and a note's ••• ▸ Lists ▸ Customize Flags… or List Options… All three use the same
sheet rows: number of flags, then per flag a colour well, a name, and ↺ back to the level outside.

**Not covered:** Markdown and assistants see the slot's built-in emoji and name, not yours; the Flagged
view groups by slot and heads each group with your defaults' name (each item shows its own note's
colour); `flag:` searches use the built-in names. Your defaults are still per device until phase 2.
