# Yjs spike (phase B): results

Branch `claude/yjs-spike`. Answers the questions in [sharing-plan.md §5.3](sharing-plan.md#53-spike-first-about-a-week)
and wires live editing end to end, behind a setting, to prove the architecture in §5.1.

## Verdict: go, with checked items sorted on screen only

Yjs and Hocuspocus do what the plan needs. Notes convert to Yjs and back without changing, edits made
offline on two devices merge, an AI write merges with an unsynced phone edit, and the documents stay
small. Two people editing one checklist live works in the browser, with carets, viewers kept read-only,
and older apps still syncing HTML alongside.

The one thing that did **not** merge well was **auto-sort moving checked items in the document**.
A move is a delete plus an insert, so two devices that move the same item offline ended up with two
copies of it, and typing into an item while another device moved it was lost. Decided and done on
this branch: lists are now **sorted on screen only** (see "Auto-sort" below), and with that every
merge case in the tests converges with nothing lost.

## What was built

| Piece | Where |
|---|---|
| Shared editor schema (StarterKit config, task list, highlight, priority) used by the web editor and the server | `packages/editor-schema` |
| HTML ↔ Yjs on the server; apply a new HTML version as the smallest change | `apps/server/src/ydoc.ts` |
| Hocuspocus on the server's own port at `/collab`: sign-in by session token, viewers read-only, access checked again on every message, documents stored in SQLite with their HTML | `apps/server/src/collab.ts`, migration 4 (`notes.ydoc`) |
| Whole-note writes over HTTP (older apps, sync v1/v2, the AI connector) merged into the live document three-way | `db.onBodyWritten` → `collab.applyBody` |
| Web editor on the Yjs document when connected, with carets and Yjs undo; falls back to HTML editing if it can't connect in 5 s | `apps/web/src/live.ts`, `Editor.tsx` |
| Lists sorted on screen only (flags first, checked items last); put in that order in the note only when you drag, move or join items, or select across them; Up/Down follow the screen | `listTools.ts` ("Screen order"), `styles.css` (`.visual-sort`) |
| Spike questions as tests (31) and live editing end to end (7) | `apps/server/test/yjs-spike.test.ts`, `collab.test.ts` |
| Read-only conversion check for a copy of the production database | `npm run yjs-check -w @quill/server -- <copy.db>` |

To try it: start the server with `LIVE_EDITING=1` (it also allows sharing with edit access), then in each
browser `localStorage.setItem("quill.liveEditing", "1")` and reload. Without the server setting nothing
changes: no `/collab`, edit sharing stays off.

## Findings

### 1. Converting notes

- All 10 kinds of note in the test corpus (headings, nested lists, checklists with priorities, marks,
  links, code, quotes, empty notes, plain text) convert HTML → Yjs → HTML to the same document, and a
  second conversion gives the same result. The HTML differs only in attribute order.
- **Conversion must happen once, on the server.** Two devices converting the same note separately and
  then merging produce the note twice (test: "two independent conversions of one note double it when merged"). `collab.ts`
  converts when a note is first opened live and stores the result at once; three clients opening a
  never-converted note together still get one copy (tested).
- Not run: the conversion over the real production notes. There's no copy of that database here. Run
  `yjs-check` on a copy before migrating; it reports any note that changes or fails, and the sizes.

### 2. Two devices editing offline

All converge to the same document: edits to different items, typing in the same item (merged
character by character), and deleting an item while the other device types in it (the item stays
deleted, with no half-item left behind).

### 3. Auto-sort with two clients

The first version kept the app's behaviour of moving a checked (or flagged) item in the note:

| Case | Moving items |
|---|---|
| Online, one at a time | Fine, once the sort skips changes that came from Yjs (otherwise both clients sort and the list doubles) |
| Two devices check different items offline | Fine |
| Two devices check **the same** item offline | `bread \| apples \| coffee \| ✓ milk \| ✓ milk`: duplicated |
| Device A types into an item while B checks (moves) it | `milk \| apples \| coffee \| ✓ bread`: A's typing is lost |

**Decision: sort on screen only.** Ticking or flagging no longer moves anything in the note; lists
whose stored order differs from their sorted order are drawn sorted (CSS `order` in a flex column,
with item numbers set for numbered lists). With that, all four cases converge with nothing lost (the
same item checked twice is one item; the typing is kept), plus a mixed case of checking, unchecking
and flagging on two devices.

The note is put in screen order (a real move) only where its order starts to matter, which are
explicit actions and rare enough to merge safely:

| Action | Why |
|---|---|
| Dragging an item, or ⌘⇧↑/↓ | "Above" must mean above on screen |
| Backspace at the start of a block, Delete at the end of one, deleting across blocks | Joins with the item shown next to it, not the one stored next to it |
| Selecting across items (once the mouse is released) | A selection that looks continuous would otherwise include hidden items, and deleting it would delete them |

Up and Down are handled by the editor where the screen and the note disagree, so the caret goes to the
line shown above or below (keeping its x); elsewhere the browser does it as before. The Flagged view's
tick no longer reorders the note either, and published pages show checklists sorted the same way (by
CSS; numbered lists keep their stored order there so their numbers stay right).

Checked in the browser: the walk Down and back Up through a sorted checklist and numbered list,
ticking and unticking (nothing moves), Enter after the last unchecked item, a mouse selection across
items, a drag, and a published page. Tests cover the rest, including ticking with a selection still
across items (that moved items at first; fixed).

Left as they were: copying from an unsorted list copies the stored order, and the AI connector reads
the stored order (checked items may sit in the middle; the HTML says which are checked). Older app
versions still move items when they tick; that merges like any other edit.

### 4. An AI write against an offline phone edit

- The AI connector writes a whole note. Applied as the smallest change (`applyHtml`, using
  `updateYFragment`) it merges with the phone's offline edit: both kept
  (`milk, sourdough bread, apples, coffee beans, tea`).
- Replacing the whole document instead loses the phone's edit, as expected.
- The AI and the phone changing the same item merge into one (`green apples x6`).
- On the server the same thing is **three-way**: a pushed note is compared with the version that was
  last stored (which is what the device or the AI read) and only that difference goes into the live
  document, so someone's live typing that isn't stored yet is kept (tested). Comparing with the live
  document instead erased that typing; that was the first version, caught by the test.

### 5. Size after a month of grocery-list churn

30 days, 8 items typed a day (240 in all), checked off, checked items cleared each day:

| | Moving checked items | Sorted on screen only |
|---|---|---|
| HTML at the end | 8.1 KB | 8.1 KB |
| Yjs, garbage collection on (the default) | 12.7 KB | 7.8 KB |
| Yjs, garbage collection off | 36.3 KB | 21.1 KB |

Keep GC on (it is, by default). Compaction on store isn't needed at this size; storing
`encodeStateAsUpdate` already writes a compact snapshot.

### 6. Found in the live check

- **Access taken away while someone has the note open** did not apply to their open connection: a
  person made a viewer could still type into the note until they reloaded. Fixed: every message
  checks the person's access again, and a change closes the socket, so the client reconnects with
  what it has now (about a second). Tested ("access taken away while connected").
- Sharing again with a person who already has the note doesn't change their role. Phase A had only one
  role, so there was nothing to change; phase B needs a way to change someone's role (today it's
  remove, then share again).
- The note list's preview of a live note can lag behind the editor until the next sync.

## Gaps before phase B can ship

- **Offline editing of live notes.** The spike keeps the Yjs document in memory only; with no
  connection the editor falls back to HTML editing, which still syncs and merges three-way on the
  server. Phase B stores the Yjs document per note in IndexedDB (y-indexeddb or Dexie) so a live note
  opens and edits offline and merges when back.
- **iOS and the Mac app** run the same web code, so the setting works there too, but this wasn't
  checked; nor were WebSockets through Render (Render supports them).
- **One server process.** Hocuspocus keeps open documents in that process's memory, which fits the one
  Render instance; more than one needs its Redis extension.
- **Version history and undo.** Yjs undo only undoes your own changes (right for shared notes, a small
  change for single-device ones). Version history (snapshots) isn't in the spike.
- The tests the plan lists for phase B that this doesn't cover yet: Playwright with two browser
  contexts, an old v1 client alongside, and deleting an owner's account while a note is open live.

## Effort

The plan's 5–8 weeks for phase B still looks right. The spike covers roughly the first two of them:
server Hocuspocus and storage, the shared schema, server-side conversion, connector writes through Yjs,
carets, the editor role on the server, and sorting on screen. What remains is offline Yjs storage on
devices, role changes and edit links in the UI, version history, migration of existing notes, and the
tests above.
