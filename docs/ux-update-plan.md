# UX update: settings rebuilt, iPhone and Mac polish

*Dec 31, 2026. Status: all six phases approved, in order. Phase 0 is up for review (PRs #48 and #49);
phase 1 is built on `claude/settings-rebuild` (PR #50) and phase 2 on `claude/settings-sync`. Follows [ux-plan.md](ux-plan.md) (phases 0–7 shipped) and
[settings-plan.md](settings-plan.md) (phase 1 shipped, folder level built but not landed).*

## Summary

The interaction work of the last two weeks (keyboard, lists, menus, ⌘K, gestures) put ProperNotes level with the
best apps on what you can *do*. What now lags is how the app explains and presents itself:

1. **Settings is one long scrolling sheet** with seven unrelated sections, no Appearance options at all, and no way
   to tell what syncs.
2. **The three levels (your defaults, folder, note) exist but don't look like one system.** Each shows the same
   options in a different layout, and nothing on screen says where a value comes from or how to go back.
3. **The iPhone app still has web tells**: opaque bars, a crowded note toolbar, a folders screen that is the
   desktop sidebar stretched, a Settings sheet that opens as a sliver.
4. **The Mac and web app lack the "calm" features** reviewers praise in Bear and UpNote: an info panel, focus mode,
   type controls, a note in its own window, a first run that teaches.

Recommended order: land the groundwork, rebuild Settings (the part you asked for), then the iPhone pass, then
Mac and web. Estimates are for ordering only.

## 1. What I looked at

- **The app as it is** on the `claude/flag-styles` build (the newest settings work), at desktop and phone sizes.
- **Three research passes** (sources in §7): how the best apps lay out settings and show inherited values; iPhone
  conventions after iOS 26/27; Mac and web notes apps.

### Findings in the app

| # | Where | What happens today |
|---|---|---|
| 1 | Settings | A modal sheet, one scroll: Account, Lists, Keyboard, Notifications, Connected Apps, Connector Link, Quick Note. No search, no navigation. |
| 2 | Settings | No Appearance: theme follows the system only; no text size, font or line width. |
| 3 | Settings ▸ Lists | "Your defaults" are stored per device. The same note can sort differently on the Mac and the iPhone, and in a shared note two people's devices disagree. |
| 4 | Folder ▸ List Options | Same options as Settings but a different layout (segmented control and a long radio list instead of selects). |
| 5 | Folder and note options | Whether the folder or note has its own values shows only as one grey subtitle ("its own settings"). No per-row marker, no per-row reset, no "why is this list sorting?" answer. |
| 6 | Folder and note options | Only list rules have levels. Full Width and Visible to Claude & ChatGPT (planned) have nowhere to live yet. |
| 7 | iPhone note | On main the toolbar still overflows (Back truncates to "Ev…"); the ☰ fix is built but not landed. |
| 8 | iPhone folders | The dark desktop sidebar at full width, with a 20 px gear in the bottom corner as the only way into Settings. |
| 9 | iPhone Settings | Opens as a sliver at the bottom of the screen and has to be dragged up. |
| 10 | iPhone | Never run on a physical device (ux-plan phases 0 and 5 both note this). |
| 11 | First run | A sign-in screen, then an empty app. Nothing teaches flags, sorting or ⌘K. |
| 12 | Repo | Three finished pieces are uncommitted in worktrees: `claude/flag-styles` (folder level, custom flags), `claude/mobile-menu` (☰), `claude/dictate`. Local `main` is behind `origin/main` (sharing merged since). |

## 2. Settings, rebuilt

### 2.1 One system, three levels

```
your defaults (account)  →  folder  →  note  →  one list (Keep Sorted, exists)
```

Rules, each taken from an app that does it well:

1. **Inherit, never copy** (Google Calendar's `useDefault`). A folder or note stores only what it changed. Already
   how `ListRules` works; it becomes the rule for every levelled option.
2. **The same option list, in the same order, at every level.** One component draws Settings ▸ Lists & Notes,
   Folder Settings and Note Settings, so you learn one layout.
3. **Every control shows the value in effect, and where it comes from** when that isn't the level you're on:
   a grey caption "From folder Work" or "Your default". (VS Code's "Modified in…", Slack's defaults.)
4. **An override is marked and has a one-step way back.** A teal dot on the row and "Use folder setting" beside it;
   "Reset all" at the foot. (VS Code's bar and Reset Setting; Todoist's orange dot and Reset all.)
5. **Changing a control is how you override.** Flip the switch in Note Settings and the note has its own value.
   No three-way "Same as folder / On / Off" pop-ups.
6. **Overrides are findable from the top.** Settings ▸ Lists & Notes ends with **Folders and notes with their own
   settings**: each row jumps there, × resets it. (Slack's "Exceptions to the defaults".) The folder's and note's
   ••• also carries a small dot when it has any.
7. **Flag colours and names override as one group**, not swatch by swatch, so "this folder has its own flags" is
   one fact.

### 2.2 Where each level lives

Apple's guidance: general, rarely changed options go in Settings; options about one thing stay on that thing.

| Level | Mac and web | iPhone |
|---|---|---|
| Your defaults | Settings ▸ Lists & Notes | Settings ▸ Lists & Notes |
| Folder | Right-click or ••• ▸ **Folder Settings…** (a popover beside the folder) | Long-press ▸ Folder Settings… (sheet, medium then large) |
| Note | ••• ▸ **Note Settings…**, and a tab of the new info panel (§4) | ☰ ▸ Note Settings… (sheet) |

"List Options" becomes "Folder Settings" and "Note Settings", because they will hold more than lists.

### 2.3 What can be set at each level

| Option | Your default | Folder | Note |
|---|---|---|---|
| Flagged Items on Top · Checked Items at Bottom · Keep Lists Sorted | ✓ | ✓ | ✓ |
| Number of flags · flag colours and names | ✓ | ✓ | ✓ |
| New Items Keep the Flag | ✓ | | |
| **Full Width** (new) | ✓ | ✓ | ✓ |
| **Visible to Claude & ChatGPT** (new; the server enforces it) | ✓ | ✓ | ✓ |
| **New notes start from** a template (new) | ✓ | ✓ | |
| Note list sort and grouping (exists in the view menu) | ✓ | ✓ | |

Hiding a folder from the assistants ("Private", "Journal") is the natural use, more than hiding single notes.
Making a note *more* visible than its folder asks once.

### 2.4 Settings itself

Panes, replacing the single scroll:

| Pane | Holds | Follows |
|---|---|---|
| Account | Sign-in, email, password, sign-in methods, delete account | Account |
| **Lists & Notes** | The levelled options of §2.3, then the folders and notes with their own settings | All your devices |
| **Appearance** (new) | Theme (System · Paper · Midnight), text size, note font (Serif · Sans · Mono), line width | This device |
| **Writing** (new) | Smart punctuation, check spelling | All your devices |
| Keyboard | Single-key shortcuts, all shortcuts | This device |
| Notifications | Notes changed on other devices (iPhone) | This device |
| Claude & ChatGPT | Connected apps and the connector link, merged | Account |
| Quick Note (Mac) | The shortcut in any app | This Mac |
| Data (new) | Work offline, export all notes as Markdown, version | — |

- **Mac and web:** a wide dialog with the panes in a left sidebar and a search field that filters settings
  (VS Code, Linear). It reopens on the last pane. On the Mac, ⌘, opens it; a separate Settings window comes with
  the Mac work in §4.
- **iPhone:** a full-height sheet with a grouped list of panes, each row showing its current value as secondary
  text ("Appearance · Midnight"), pushing to the pane. Device-only panes sit in a group titled "This iPhone".
- **Each pane says what it follows**: "All your devices" or "This Mac" (Obsidian and Raycast list exactly what
  syncs). This needs settings-plan phase 2 (defaults on the account), which stops finding 3.

## 3. iPhone

Ranked by how much each changes the feel:

1. **Land the ☰ note toolbar**, then restyle the bars as iOS 26 does: a few floating capsule groups over content
   that fades at the edge, in place of opaque header strips. Approximated with `backdrop-filter`; real Liquid Glass
   can't be drawn from a web view and isn't worth chasing.
2. **A folders screen of its own**: a grouped list on paper with large rows and counts, Settings as a button at the
   top right, search at the bottom (now Apple's rule, and where the note list already has it).
3. **Sheets that behave**: every sheet opens at a useful height (Settings at full), has a grabber, medium and
   large stops, and swipes away. One sheet at a time.
4. **A format bar that follows the selection** (Apple Notes, iOS 26): text selected shows bold, italic, highlight,
   link; a list item shows indent, outdent, flag, move; the rest scrolls sideways.
5. **Select mode** for the note list (deferred in ux-plan phase 2): swipe along rows or ••• ▸ Select, then the
   existing bulk actions in a bottom bar.
6. **System entry points**: a Control Center and Lock Screen control for New Note, and App Intents for Siri and
   Shortcuts (new note, add to a note, open a folder). Widgets and the share extension already exist.
7. **A pass on a real iPhone**: Dynamic Type to 200%, Reduce Motion, Reduce Transparency, the format bar after the
   keyboard closes (an iOS 26 regression), 44 pt targets, no tap flash or text callout on buttons.

## 4. Mac and web

1. **Info panel** (Bear's ⓘ): outline from the headings, notes that link here, word count and dates, and a
   **Settings** tab that is the note's settings from §2. Toggle with a toolbar button and ⌥⌘I.
2. **Focus mode** (UpNote, Bear): one key hides both side panes and centres the note.
3. **A note in its own window**, and Keep on Top for it (UpNote, Raycast Notes).
4. **Settings as a real Mac window** on ⌘, (Apple's guidance), sharing the web dialog's panes.
5. **A first run that teaches** (Things' tutorial project): a "Meet ProperNotes" folder with three short notes on
   flags and sorting, ⌘K, and sharing. Deletable, and re-creatable from Help. Proper empty states for an empty
   folder, no search results and an empty Trash.
6. **Type anywhere to search** when nothing has focus and single keys are off (Things' Quick Find); recent
   searches under the search field.

Left out on purpose: tabs (the app is three panes; windows cover the need), a theme gallery (two good themes beat
28), and anything that adds AI to the interface (reviewers punish it; the connector stays opt-in).

## 5. Order of work

| Phase | What | Rough size |
|---|---|---|
| 0 | Groundwork: rebase and land `claude/flag-styles` and `claude/mobile-menu` on today's main | 1 day |
| 1 | Settings rebuilt: one options component for all three levels, markers and resets, Folder Settings and Note Settings, the panes, Appearance and Writing, Full Width | 1 week |
| 2 | Defaults follow the account; the list of folders and notes with their own settings; Visible to Claude & ChatGPT; new notes from a template | 4–5 days |
| 3 | iPhone pass (§3, items 1–5 and 7) | 1 week |
| 4 | Mac and web (§4) | 1 week |
| 5 | iPhone system entry points (§3 item 6) | 2–3 days |

Built in phase 1, beyond the table: Settings search, a Data pane (Work Offline, Export All Notes as Markdown
in a .zip), and the list of folders and notes with their own settings (brought forward from phase 2, since it
needed nothing from the server).

Built in phase 2: the preferences that follow the account are your defaults (Lists & Notes), New Items Keep
the Flag, Smart Punctuation and Check Spelling (`packages/shared/src/prefs.ts`); each is stored with the time
it changed and the later change wins. They come down with every sync and go up from `POST /api/me/prefs`.
Appearance and Keyboard stay with the device. Visible to Claude & ChatGPT is enforced in `apps/server/src/mcp.ts`:
every read there goes through `seen`, which leaves out a note whose setting (its own, its folder's, your
default) is off.

Built in phase 3 (`claude/iphone-pass`): the folders screen on paper (grouped cards, Settings at the top right,
search and New Note at the bottom), floating translucent bars on the list and note screens with solid ones
under Reduce Transparency, and Select mode for the note list (••• ▸ Select Notes). Still open from §3: the pass
on a real iPhone.

Built after phase 5 (`claude/iphone-sheets-format-bar`): medium and large stops for the phone sheets that can be
tall (Note Info, Note and Folder Settings, Move to Folder, Version History): they open at half the screen, a
drag up takes them to full height, where they scroll, and a drag down brings them back and then away. Settings
stays at full height and Share at the height of what's in it. And the format bar follows the selection on touch
screens: selected text brings bold, italic, underline, highlight and Link to the front; a list item brings
outdent, indent, flag and move; the rest scrolls sideways.

Built in phase 4 (`claude/mac-web-pass`): Note Info (⌥⌘I; outline, linked from, words and dates, a Settings
tab), Focus Mode (⌘.), a note in a window of its own (the note's menu ▸ Open in New Window) with Keep on Top
in the Mac app, Settings as a Mac window (⌘,), the Meet ProperNotes folder on first run, and a fuller empty
state. Search needed nothing new: / goes to the search field from anywhere, typing in the list travels to a
title, and recent searches were already under the field.

Built in phase 5 (`claude/iphone-entry-points`): New Note and New Checklist controls for Control Center, the
Lock Screen and the Action button (iOS 18 on), and four actions for Siri and Shortcuts (New Note, New
Checklist, Add Note, Search Notes; iOS 16 on). The app builds for the simulator and its bundle lists the
actions; tapping a control and asking Siri still need trying on a real iPhone, with a signed build.

Each phase ends shippable, with end-to-end tests in `apps/web/e2e` as before.

## 6. Decisions

*All taken as recommended, Dec 31, 2026.*

1. **Land the two finished branches first?** Recommended: yes. Phase 1 builds directly on the folder level in
   `claude/flag-styles`, and both are uncommitted.
2. **Scope.** Recommended: all phases in the order above. Phases 0–2 alone already deliver "rebuild the settings
   with folder and note levels".
3. **New levelled options.** Recommended: Full Width and Visible to Claude & ChatGPT at all three levels, and
   New Notes Start From at defaults and folder.
4. **iOS 26 look.** Recommended: floating translucent bars and inset sheets, lightly. The alternative is to keep
   today's solid bars, which now read as an older app.
5. **Rename "List Options"** to Folder Settings and Note Settings. Recommended: yes.

## 7. Sources

Settings: Apple HIG Settings (developer.apple.com/design/human-interface-guidelines/settings) · VS Code settings
scopes and indicators (code.visualstudio.com/docs/configure/settings) · Slack per-channel notifications
(slack.com/help/articles/360056534254) · Todoist view defaults (todoist.com/help/articles/4407240443282) ·
Google Calendar `useDefault` (developers.google.com/workspace/calendar/api/concepts/reminders) · Linear settings
(linear.app/blog/settings-are-not-a-design-failure) · Obsidian and Raycast on what syncs
(obsidian.md/help/sync/settings, manual.raycast.com/cloud-sync) · Android settings pattern
(developer.android.com/design/ui/mobile/guides/patterns/settings) · NN/g on defaults
(nngroup.com/articles/customization-personalization).

iPhone: HIG search fields, toolbars, sheets, accessibility · Adopting Liquid Glass
(developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass) · Notes' adaptive toolbar
(9to5mac.com/2025/08/07/ios-26s-notes-app-adds-a-clever-new-way-to-use-its-many-tools) · Things gestures
(culturedcode.com/things/support/articles/2803582) · WebKit in Safari 26 (webkit.org/blog/17333).

Mac and web: Bear info panel (bear.app/faq/how-to-use-the-info-panel-table-of-contents-and-backlinks-in-bear) ·
UpNote focus mode (help.getupnote.com/write-and-edit/focus-mode) · Raycast Notes (raycast.com/blog/raycast-notes) ·
Things tutorial project (culturedcode.com/things/support/articles/2803553).

Not verified from a first-party source: Slack's and Notion's settings layouts, and macOS 27 Notes specifics.
