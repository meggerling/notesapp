# Sharing and collaboration: what it takes

*December 2026. Based on a read of the server (`db.ts`, `app.ts`, `mcp.ts`), the client sync
(`sync.ts`, `db.ts`), the editor (`Editor.tsx`, `listTools.ts`, `blockTools.ts`) and the existing plans
([roadmap.md](roadmap.md) §4 and §5.7, [distribution-plan.md](distribution-plan.md)).*

## 1. Summary

Sharing touches every layer: who owns a row, what sync sends to whom, how two people's edits merge,
how the editor shows other people, and how links and invites behave on a public hosted service.

The two hard parts are:

1. **Merging.** Today a note body is one HTML string, and a concurrent edit becomes a
   "(conflicted copy)" note. That is fine for one person on two devices. With two people ticking off the
   same grocery list it would happen constantly. **Editable sharing needs Yjs note bodies first**
   (roadmap §4). Read-only sharing and publish-to-web do not.
2. **Per-person state on a shared note.** `folderId`, `pinned` and `trashedAt` sit on the note itself.
   If Sam moves a shared note into their "Home" folder, it must not move in your account. Those fields
   have to move to a per-user table.

Everything else (invites, links, presence, UI) is ordinary work once those two are done.

**Recommended order:** publish to web and view-only sharing → Yjs migration with a live channel →
editable sharing with presence → shared folders and activity. Details in §9.

## 2. What exists today

| Area | Today | Why it matters for sharing |
|---|---|---|
| Ownership | `notes.user_id` / `folders.user_id`; a write to someone else's id is dropped (`apps/server/src/db.ts:387`) | Needs to become "owner or member with the right role" |
| Sync | Global `seq` counter; each device pulls `WHERE user_id = ? AND seq > cursor` (`db.ts:433`) | The global counter helps: an edit by Sam bumps `seq`, so your pull sees it. Access granted later needs its own `seq` (§4.2) |
| Merging | Whole-body upload with `baseUpdatedAt`; mismatch → server keeps its copy, device saves a "(conflicted copy)" (`apps/web/src/sync.ts`) | Unworkable for two people editing one note |
| Freshness | Poll every 30 s, plus on focus | Collaboration needs edits to arrive in well under a second |
| Editor | TipTap 3 + StarterKit; a remote version replaces the whole document with `setContent` (`apps/web/src/Editor.tsx:117`) | Wipes the cursor and any in-flight typing when someone else edits |
| List tools | Auto-sort replaces a list's whole contents (`apps/web/src/listTools.ts:124`), run from an `appendTransaction` (`listTools.ts:283`); block drag is delete + insert (`apps/web/src/blockTools.ts:79`) | Under a CRDT these lose or duplicate concurrent edits, and two clients would both re-sort |
| Attribution | `editedBy` = claude / chatgpt / assistant, else null (the user) | Needs "Sam edited this" |
| Identity | Username, optional verified email, no display name or avatar | Invites by email, names on carets and avatars |
| Email | Resend, live in production | Invite emails are ready to build |
| AI connector | All queries scoped to `user_id` | Must see shared notes, and respect view-only |
| Hosting | One Render instance, SQLite on a disk | Fine for WebSockets and for thousands of users; deploys briefly drop connections (clients reconnect) |
| Origins | Web, `capacitor://` on iOS, `app://quill` on Mac, all with a bearer token in localStorage | WebSocket auth can't use headers; public pages must not run on the app's origin (§6.3) |

## 3. Product scope

### 3.1 What to build, by phase

| | Feature | Needs Yjs? |
|---|---|---|
| **A** | **Publish to web.** Read-only page for one note at an unguessable link; unpublish any time | No |
| **A** | **Share view-only** with a person (by email or username); it shows up in their app | No |
| **B** | **Share with edit access**; edits merge, no conflicted copies | Yes |
| **B** | **Live presence**: avatars on the note, coloured carets, "Sam is editing" | Yes |
| **B** | **Edit link**: anyone with the link who signs in joins as an editor | Yes |
| **C** | **Shared folders**: every note inside is shared with the folder's members | Yes |
| **C** | **Activity line** ("Sam checked off 3 items"), who checked each item, assign items to people | Yes |
| **C** | Comments on a passage | Yes |

### 3.2 Roles

- **Owner**: one per note. Edits, shares, changes roles, unshares, deletes for everyone.
- **Editor**: edits text, checks items, flags; can invite others only if the owner allows it (default off).
- **Viewer**: reads; editor is read-only, drag grips and format bar hidden.
- **Link viewer** (publish to web): no account, sees a rendered page, nothing else.

Keep it to these four. Ownership transfer can come later (needed when an owner deletes their account
and wants to keep a shared note alive; see §4.4).

### 3.3 Semantics to decide up front

- **Where a shared note appears for the recipient.** Recommended: at the top level of their notes with a
  "shared" badge, plus a "Shared with me" view in the sidebar. They can file it in any of *their*
  folders; that doesn't affect anyone else.
- **Pinning, trash and reminders are personal.** A member "deleting" a shared note means leaving it (with undo).
  Only the owner can trash it for everyone, after a confirmation that names the members.
- **Losing access.** When the owner removes you, the note disappears from your devices. If a device
  has edits that never synced, keep them as a private copy titled "(no longer shared)" rather than
  dropping them. Same rule as conflicted copies today: never lose text.
- **Notifications.** Email on invite (always). In-app badge on newly shared notes (reuse `seen.ts`). Push
  notifications later.

## 4. Data model and sync

### 4.1 New and changed tables (server)

```sql
-- Who can reach a note. The owner has a row too, so every query is one join.
note_members (
  note_id    TEXT NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL,          -- owner | editor | viewer
  added_by   TEXT,
  created_at INTEGER NOT NULL,
  removed    INTEGER NOT NULL DEFAULT 0,  -- tombstone so removal syncs
  seq        INTEGER NOT NULL,            -- bumped on add, role change, removal
  PRIMARY KEY (note_id, user_id)
)

-- Per-person view of a note: moves out of `notes`.
note_user_state (
  note_id    TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  folder_id  TEXT,                -- one of *this user's* folders
  pinned     INTEGER NOT NULL DEFAULT 0,
  trashed_at INTEGER,
  seen_at    INTEGER,             -- for the "new" badge
  seq        INTEGER NOT NULL,
  PRIMARY KEY (note_id, user_id)
)

-- Invites to an address that may not have an account yet. Only hashes stored.
note_invites (
  id, note_id, email, role, token_hash, invited_by, created_at, expires_at, accepted_at
)

-- Publish-to-web and edit links. Revocable; only the hash stored.
share_links (
  token_hash PRIMARY KEY, note_id, kind,   -- 'publish' | 'edit'
  created_by, created_at, revoked_at, views
)

users: + display_name, + avatar_color
notes: user_id → owner_id (keep the column, add members rows for existing notes in a migration),
       + last_editor_id, + format ('html' | 'yjs'), + ydoc BLOB (phase B)
```

This is the moment to introduce a real migrations table, as roadmap §6 and the distribution plan both
ask; the ad-hoc `addColumn` calls in `db.ts` won't stretch to a data migration of this size.

### 4.2 Sync changes

- **Pull** becomes "notes I'm a member of that changed, or whose membership or my per-user state changed":

  ```sql
  SELECT n.*, m.role, s.folder_id, s.pinned, s.trashed_at
  FROM note_members m
  JOIN notes n ON n.id = m.note_id
  LEFT JOIN note_user_state s ON s.note_id = n.id AND s.user_id = m.user_id
  WHERE m.user_id = ? AND (n.seq > ? OR m.seq > ? OR s.seq > ?)
  ```

  Without `m.seq`, a note shared with you after your cursor passed its `seq` would never arrive. A
  removed membership comes back as a tombstone for that user only.
- **Push** splits each note: body goes to `notes` (only if role is owner or editor), folder/pinned/trash
  go to `note_user_state` (always allowed for any member). A viewer's body change comes back as rejected,
  which the client already handles.
- **The wire format can stay `Note`-shaped** for the client: the server composes per-user fields in and
  splits them out. Add `role`, `ownerId`, `members` (id, display name, role) and `lastEditor`.
- **Version the protocol** (`/api/v2/sync`). Older iOS builds on TestFlight keep using v1, which should
  only return notes the user owns, so an old client never sees a shared note it can't handle.
- **Folders stay private** until phase C. Shared folders need their own membership table, and notes
  inherit access from the folder; worth designing then, not now.

### 4.3 Client storage (Dexie)

A `version(3)` adding `role`, `ownerId`, `lastEditorId` to notes and a `members` table (or a members
array on the note), and in phase B a `ydoc` blob plus a queue of unsent Yjs updates per note.

### 4.4 Account deletion and edge cases

- Deleting an account deletes notes it owns **for every member**. Warn with the list of shared notes,
  and later offer to transfer ownership first.
- Removing a member from a note they had pinned or filed: drop their `note_user_state` row.
- A member's AI connector (§7) must lose access at the same moment.

## 5. Merging: Yjs (phase B)

Roadmap §4 already recommends Yjs for note bodies. Sharing is what turns it from "nice" into "required".
The extra points collaboration adds:

### 5.1 Architecture

- **Server:** [Hocuspocus](https://tiptap.dev/docs/hocuspocus) (TipTap's open-source Yjs server, MIT)
  attached to the existing Express server's HTTP upgrade. It keeps a document in memory while anyone has
  it open, and its hooks do the work: `onAuthenticate` (token → user → role on this note; viewers get a
  read-only connection), `onLoadDocument` / `onStoreDocument` (SQLite `notes.ydoc`, debounced), and
  `onChange` (re-derive `title`, `plain`, `body` HTML for the list, search and the connector).
- **Two paths into one document.** The WebSocket carries live edits for the note that's open. The HTTP
  sync stays the backbone for everything else: notes that aren't open, offline devices, the note list.
  Both must go through the same in-memory document when it's loaded (Hocuspocus's
  `openDirectConnection`), or a background push and a live edit can overwrite each other on save.
- **Client:** `@tiptap/extension-collaboration` and the collaboration caret extension, a
  `HocuspocusProvider` per open note, and the Yjs state stored in Dexie so the note opens and edits
  offline. StarterKit's undo/redo must be turned off (Yjs's undo replaces it, and only undoes your own
  changes, which is what you want with collaborators).
- **Auth over WebSocket:** browsers can't set headers on a WebSocket, so the session token goes in
  Hocuspocus's `token` parameter. Allow the `capacitor://localhost` and `app://quill` origins.

### 5.2 Code that has to change

- **`Editor.tsx:117`**: the effect that `setContent`s a newer synced version goes away; Yjs applies
  remote changes in place and keeps everyone's cursor.
- **`listTools.ts` auto-sort**: the `appendTransaction` must ignore transactions that came from Yjs
  (`ySyncPluginKey` meta), or both clients sort and the list doubles up. `reorderList` must move only the
  item that changed rather than replacing the whole list.
- **`blockTools.ts` block drag** (added in the last commit): delete + insert. Yjs has no move, so text
  someone else types in a block while you drag it is lost. Acceptable for a first version (moves are
  short and rare); note it in tests.
- **Shared editor schema.** The server has to turn Yjs into HTML and text, and the connector has to turn
  Markdown into Yjs, both with exactly the editor's schema. Move the custom node attributes (flags,
  `data-checked`, highlights) out of `apps/web` into a package the server can import without a DOM
  (e.g. `packages/editor-schema`, used with `@tiptap/core`'s `getSchema` and `@tiptap/html`).
- **Migration** from HTML to Yjs happens on the server only, never on two devices at once (two
  independent conversions of the same note merge into a doubled note). `format` per note allows a
  gradual rollout and rollback.

### 5.3 Spike first (about a week)

Server-side conversion of a copy of the production database; two Node `Y.Doc`s editing the same
checklist offline and merging; auto-sort with two clients; an AI `update_note` merging with an
offline phone edit; document size after a month of grocery-list churn (keep GC on, compact on store).
Go/no-go on the results before migrating real notes. **Done: go, see [yjs-spike.md](yjs-spike.md).**

## 6. Invites, links and publishing

### 6.1 Inviting a person

- Type an email or username. **Don't reveal whether an account exists**: the answer is always
  "Invited". Existing verified address → member row + email. Unknown address → `note_invites` row +
  email with a sign-up link; the invite is claimed when that address is verified.
- Invite links carry a random token (≥128 bits, hashed in the database, 14-day expiry, one use).
- Rate-limit invites per account and per recipient; they're an email-spam vector on a public service.

### 6.2 Edit links (phase B)

"Anyone with the link can edit": opening it asks you to sign in or sign up, then adds you as an editor.
The owner sees who joined and can remove them or turn the link off.

### 6.3 Publish to web (phase A)

- **Serve published pages from a separate origin** (for example `share.propernotes.app`, or the
  Cloudflare Pages site fetching from an API). The web app keeps the session token in localStorage, so any
  HTML injection on the app's own origin could steal it. Note HTML comes from devices and AI tools, so
  sanitise it with an allow-list on the server as well, and send a strict Content-Security-Policy.
- `noindex` by default (option to allow search engines later), a "Made with ProperNotes" footer, a
  report-abuse link.
- **Abuse handling is part of the feature**, not an afterthought: free public hosting attracts
  phishing pages. Takedown in the admin workbench (distribution plan §5), a views counter, rate limits,
  and terms of service that cover published content. Gating it to Pro (as the pricing table already
  plans) cuts most abuse.

### 6.4 Deep links into the apps

Invite and note links should open the app when it's installed: Universal Links on iOS (an
`apple-app-site-association` file on propernotes.app plus Associated Domains; `@capacitor/app` is already
installed for `appUrlOpen`), and a URL scheme or `open-url` handler in the Mac app.

## 7. The AI connector

- `search_notes`, `list_notes`, `get_note` include notes shared with the user, labelled with the owner
  ("shared by Sam").
- Writes need editor access. A viewer's assistant gets a clear error, not a silent drop.
- AI edits on a shared note show as "Claude (for Sam) edited this", so other members know what happened.
- After Yjs, connector writes become Yjs transactions through the same in-memory document, so they merge
  with live edits instead of racing them.
- Later, OAuth scopes (roadmap §5.4) can limit an assistant to the user's own notes.

## 8. UI

- **Share sheet** (Base UI dialog, per the UX plan): invite field, member list with role menus, "copy
  link", publish toggle with the public URL, "stop sharing" / "leave".
- **Badges**: a small avatar stack on shared notes in the list; "Shared with me" in the sidebar.
- **In the note**: member avatars in the header (live ones highlighted), coloured carets and selections
  with names, "Edited by Sam · 2 min ago" in the footer (extend `editedBy`), read-only state for viewers.
- **Who checked what** on checklist items (phase C), assignment ("@Sam") later.
- **Version history** becomes much more important once other people can edit your notes ("Sam deleted
  half my list"). Yjs snapshots make it cheap; plan it for the same release as editable sharing.

## 9. Sequencing and effort

Rough sizes for one developer working with Claude.

| Phase | Work | Size |
|---|---|---|
| **0. Groundwork** | Migrations table · `note_members` + `note_user_state` with existing notes migrated · `/api/v2/sync` with membership-aware pull/push · display names · permission tests for every route and connector tool | 1–2 weeks |
| **A. Read-only sharing** | Invite by email/username, invite emails, view-only members · share sheet and "Shared with me" · publish to web on a separate origin with sanitising, CSP, abuse controls · deep links | 2–3 weeks |
| **Yjs spike** | §5.3; go/no-go | 1 week |
| **B. Live collaboration** | Hocuspocus on the server · Yjs in Dexie and the editor · server-side HTML↔Yjs with a shared schema · HTML→Yjs migration · list tools made merge-safe · editor role, edit links · presence and carets · connector writes via Yjs · version history | 5–8 weeks |
| **C. Together** | Shared folders · activity line · who checked what · assign items · comments | 3–5 weeks |

Phase A can ship before the CRDT and is worth doing first: it proves people want to share, builds the
membership model everything else uses, and publish-to-web is already on the Pro plan.

**Tests that must exist before phase B ships:** two Node `Y.Doc` clients editing offline and merging;
Playwright with two browser contexts as two users on one checklist; access removal while the other user
is mid-edit; an old v1 client alongside a v2 client; account deletion of an owner with members.

## 9a. Phase A progress

**Slice 1 (server API), done.** In `apps/server/src/sharing.ts`:

| Route | Who | What |
|---|---|---|
| `GET /api/notes/:id/sharing` | members | Your role, the members, and (owner only) pending invites and the roles you can share with |
| `POST /api/notes/:id/sharing` `{ to, role }` | owner | Share by username or email. Same answer for an email with or without an account |
| `DELETE /api/notes/:id/members/:userId` | owner, or yourself | Remove someone, or leave |
| `DELETE /api/notes/:id/invites/:inviteId` | owner | Withdraw a pending email invite |
| `GET /api/invites/:token` | anyone with the link | Who sent it, and to which address |
| `POST /api/invites/:token/accept` | signed in | Accept, only if your verified email is the one invited |

Email invites are also claimed as soon as an account verifies the invited address. Only view-only
sharing is offered (`editSharing` turns on edit access once note bodies merge). Invites are limited to
50 a day per sender and 5 emails a day per recipient; a note can have up to 50 people.

**Slice 2 (web app), done:**

- Sync uses v2 (falling back to v1 on servers without it), and downloads everything once after the
  switch, since v1 cursors skipped shared notes. A push leaves the text out when only the folder, pin,
  trash or reminder changed (`bodyDirty`), so someone else's edit meanwhile isn't a conflict.
- Notes shared with you appear in Everything with a badge naming the owner, and in a "Shared with me"
  view. View-only notes open read-only, with a "Shared with you by … · View only" banner; the footer
  names whoever else changed the note last.
- A Share button opens the share sheet: add people by email or username, see who has access, remove
  them or withdraw invites (owner), or leave (everyone else). Deleting a shared note warns that it goes
  for everyone; "deleting" someone else's note removes it from your account only.
- Settings has "Your name". Renaming refreshes your shared notes for their other members.
- Text kept from a note you lost access to becomes "(no longer shared)" instead of "(conflicted copy)".
- `#/invite/<token>` accepts the invite once signed in (the token waits through sign-up).

**Slice 3 (invite links), done:**

- Opening an invite link signed out shows who shared the note, with the invited address filled in for
  sign-up (or sign in instead). The link waits through sign-up, sign-in and reloads.
- Signing up from the link with the address it was sent to marks that address verified (the link was
  emailed there, so it proves it as a code would), and the note is there straight away. A different
  address is an ordinary sign-up.
- Signed in to an account without that address: a notice says which address the invite was for, and
  that verifying it in Settings accepts it (verifying now syncs, so the note appears).
- Opening a used link again opens the note for the person who accepted it; for anyone else it's used up.

**Slice 4 (iOS and Mac apps checked), done, no code changes needed:** both apps were built against a
local server and used as a viewer of a shared note. The server's CORS already covers
`capacitor://localhost` and `app://quill` for every sharing route (GET, POST, DELETE).

- Mac app: the note appears under "Shared with me", read-only with the banner. The owner's edit arrived on
  the next 30-second poll, and unsharing removed it as soon as the window got focus.
- iPhone (simulator): sign-in, the shared note, read-only (no keyboard), the share sheet as a bottom sheet,
  and "Leave this note" (a DELETE from the app) all work.
- Known gap: invite emails link to the web app, so a new person signs up there first. The apps then
  sync the note in. Opening links in the apps is §6.4 (Universal Links and a Mac URL handler), not
  done yet.

**Slice 5 (publish to web), done:**

- The owner publishes a note from the share sheet: a read-only page at `/p/<token>` (256 random bits)
  that anyone with the link can open. It shows the note as it is now, so edits appear at once. Trashing the note
  hides the page; deleting it or "Stop publishing" ends it, and publishing again makes a new link.
  The sheet shows the link (Copy, Open page) and a views count.
- The page is safe whatever the note holds:
  - The body is rebuilt from an allow-list of the editor's tags and attributes. Links are web and mail
    only, and every tag is closed and its text escaped.
  - It's sent with `default-src 'none'; sandbox` (no scripts, no outside requests, an opaque origin
    that can't read the app's storage), plus `noindex`, `no-store` and `frame-ancestors 'none'`.
  - The web app's service worker leaves `/p/` alone, or an installed app would show itself instead
    of the page.
- `PUBLISH_URL` serves pages from a domain of their own. That domain serves pages and nothing else,
  and page links on the app's domain redirect there. Unset, pages use the app's domain, protected by
  the sandbox. This keeps §10 decision 5 open: any domain pointed at the server works.
- Abuse: 30 new pages a day per person, a "Report this page" link (`REPORT_EMAIL`), and
  `npm run take-down -w @quill/server -- <link>`. A takedown ends the page and blocks the note from
  being published again.
- Not done: gating to Pro (§10 decision 1; there's no billing yet), an admin workbench, and an option
  to let search engines in. The token is stored as is, not hashed, so the owner can copy the link
  again; the page is public anyway.

**Phase A is complete.** Next: §10 decisions, then the Yjs spike (phase B).

## 9b. Phase B: Yjs spike

Done; results in [yjs-spike.md](yjs-spike.md). **Go**, with one change, decided (decision 7) and done:
lists are sorted on screen only, since moving checked items duplicated or lost edits when devices merged.
Live editing works end to end behind `LIVE_EDITING=1` on the server and
`localStorage["quill.liveEditing"] = "1"` on a device: Hocuspocus at `/collab`, documents stored in
SQLite with their HTML, older apps and the AI connector merging in three-way, viewers read-only, access
changes applied to open connections. Next: phase B proper, starting with offline Yjs storage on devices.

## 9c. Phase B: live notes offline

Done. A note opened live once on a device keeps its Yjs document there (Dexie `ydocs`, version 4) and
from then on stays live on that device: it opens at once from the device, edits with no connection, and
sends what changed when the connection comes back, whether or not the note is open.

- **What's stored:** per note, the whole document and one flag, `pending` (changes made here the server
  hasn't confirmed). No queue of updates: on reconnect Yjs's handshake sends what the server lacks, and
  Hocuspocus confirms it (SyncStatus), which clears the flag. `apps/web/src/liveDoc.ts`.
- **First document from the server only.** A device never converts a note's HTML to Yjs itself (two
  devices doing it would double the note), so opening a note live for the first time needs the server;
  without it the editor edits HTML as before. It now falls back at once when the last sync couldn't
  reach the server, instead of showing a blank note for five seconds.
- **One document per note on the device** (`localDocs.ts`), shared by the editor, the Flagged view and
  sending offline changes. While it's open, the note's text for the list, search and the Flagged view
  follows the document; a pull over HTTP doesn't replace it with the server's older copy.
- **Offline changes to notes that aren't open** are sent after each sync (`sendPendingDocs`).
- **The Flagged view's tick** changes a live note's document, not its HTML: uploading the HTML as well
  would add the device's offline edits a second time.
- **Losing access:** a note deleted or unshared while it has unsent changes keeps them as a note of the
  account's own, "(no longer shared)" or "(conflicted copy)", as phase A does for HTML. Made a viewer
  with unsent changes: the same, and the device takes the server's document next time.
- **Shown:** the note's footer says "Waiting to sync" and the sidebar counts live notes with unsent
  changes; signing out warns about them too, and clears the documents.
- **Tests:** `test/offline-docs.test.ts` (the app's LiveDoc against the real /collab: opening offline,
  restart with unsent changes, two devices offline on the same checklist, an HTTP edit meanwhile, a
  viewer's changes never confirmed) and section 6 of `test/yjs-spike.test.ts` (the Flagged-view tick
  merging with typing). Checked in two browsers with the server stopped and restarted.
- **Not done:** a live note stays live on a device even with `quill.liveEditing` turned off, so rolling
  live editing back means keeping `/collab` running (or a client update that sends unsent documents
  as HTML). Not checked on iOS or the Mac app.

## 9d. Phase B: editors, role changes and edit links

Done, behind `LIVE_EDITING=1` like the rest of phase B (the server's `editSharing`).

| Route | Who | What |
|---|---|---|
| `PATCH /api/notes/:id/members/:userId` `{ role }` | owner | Make someone an editor or a viewer |
| `POST` / `DELETE /api/notes/:id/edit-link` | owner | Turn the note's edit link on (keeping the one it has) or off |
| `GET /api/links/:token` | anyone with the link | Who made it (not the note: a link can be passed on) |
| `POST /api/links/:token/join` | signed in | Join as an editor; a viewer becomes one; owner and editors unchanged |

- **Share sheet:** "Can view" / "Can edit" when adding people and on each person (owner only); an
  "Edit link" section to create, copy and turn off the link; people who came in with it are marked
  "joined with the link". The sheet updates when someone joins or leaves while it's open.
- **Opening `#/join/<token>`** works like an invite link: signed out, the sign-in screen says who
  invited you to edit, and the link waits through sign-up or sign-in.
- **Removed means removed:** someone the owner removes can't simply come back with the same link
  (migration 5, `note_members.kicked`); sharing with them directly lets them back. Leaving isn't removal.
  Turning the link off keeps everyone who joined; a new link is a new token.
- **A note anyone besides the owner can edit is always live**, on every device, whatever the device's
  `quill.liveEditing` setting (db.ts `editedTogether`): editing its HTML from two accounts would make
  conflicted copies. Only a server with live editing lets the owner give edit access, so that's safe.
  An open note switches to live the moment it becomes shared for editing, and stays live.
- **Role changes reach open notes at once:** the server closes that person's live connection (4403)
  when their access changes, rather than when they next send something (a viewer sends nothing), and
  the app syncs on that close, so read-only and the banner ("· You can edit" / "· View only") follow
  in a second or two instead of at the next 30-second sync.
- **The token is stored as is**, like publish links, so the owner can copy it again. It grants edit
  access to anyone signed in; turning it off is the remedy. Joining is limited to 50 notes a day per
  account, and a note's 50-person limit applies.
- **Tests:** `sharing-api.test.ts` (roles, links, removal, turned off, deleted note, edit sharing off)
  and `collab.test.ts` (someone who joined with the link edits live; made a viewer while connected,
  their edits stop; made an editor again, they edit). Checked in two browsers: link sign-up, both
  sides live without the device setting, role menu both ways with the note open, removal and the
  link refusing them.
- **Not done:** pending email invites keep the role they were sent with (withdraw and invite again);
  "can editors re-share" (§10 decision 6) stays owner-only; the iOS and Mac apps weren't checked
  (they don't open `#/join` links yet, §6.4, so people join on the web first).

## 9e. Phase B: version history, who's here, and what it takes to turn on

Done, still behind `LIVE_EDITING=1`.

- **Version history** (migration 7, `note_versions`; `NotesDB.keepVersion`), for every note, shared or not. An
  earlier text is kept once per stretch of editing (10 minutes), sooner when someone else takes over
  (2 minutes), and always before an AI tool's change, before more than half the note is removed, and before
  a note's first conversion to Yjs. At most 100 per note, for 90 days.
  - `GET /api/notes/:id/versions`, `GET …/versions/:version`, `POST …/versions/:version/restore`; owner and
    editors only. Someone it's shared with sees only texts from after it was shared with them.
  - Restoring merges into open editors like any other write, and keeps the text it replaced. Listing and
    restoring first store the live document, which can be 10 seconds ahead of the stored text.
  - In the app: ••• ▸ Version History… (also right-click, ⌘K and the Mac app's Note menu).
- **Who's here:** a circle per person with the note open, in the colour of their cursor (`Presence.tsx`): in
  the toolbar, or under it on a phone.
- **Deploys don't lose typing:** the server stores open documents on SIGTERM. The container now runs Node
  itself, not npm, so the signal reaches it.
- **Cut off at once:** signing out a session, deleting the note, or deleting its owner's account closes the live
  connections it covers. Deleting a note now also clears its Yjs state and history (the Yjs state used
  to stay in the database).
- **Schema version:** an editor removes what its schema doesn't know from a live document, for everyone.
  Apps send `SCHEMA_VERSION` (packages/editor-schema) when connecting, and the server refuses ones that
  don't fit; the note is then read-only with "Update ProperNotes". **Raise it whenever a node, mark or
  attribute is added.**
- **Removed while typing:** the rest of the sentence doesn't run single-key commands on the list.
- **Tests:** `versions.test.ts` (including a real server stopped mid-typing), `collab.test.ts`, and
  `apps/web/e2e/live.test.mjs`: two browsers on a real server, through typing at once, offline, restoring and removal.

**Existing notes aren't converted in bulk.** A note is converted the first time it's opened for editing together
(its text kept as a version first); other notes stay as they are, which also keeps their in-note sorting
(decision 7).

**To turn it on:** set `LIVE_EDITING=1` on the server. Once people have edited together, leave it on: devices keep
live notes offline and send changes through `/collab`.

## 10. Decisions for you

1. **Is sharing free or Pro?** Recommended: sharing free (it's how the app spreads: every invite is a
   sign-up), publish-to-web Pro, as in the pricing table.
2. **Commit to Yjs now?** Recommended yes, starting with the spike, since editable sharing is the goal.
   The alternative (three-way text merge) removes most conflicted copies for one person but doesn't
   give live editing.
3. **Phase A first, or go straight to live collaboration?** Recommended phase A first.
4. **Where shared notes appear** for the recipient (§3.3): top level with a badge plus a "Shared with me"
   view, or only in that view.
5. **Published pages' domain:** a subdomain of propernotes.app served by the Node server, or the
   Cloudflare Pages site.
6. **Can editors re-share?** Recommended: off by default, owner can allow it per note.
7. ~~**Auto-sort in shared notes**~~ **Decided: sorted on screen only**, in notes edited live: flagged
   items first and checked items last are drawn that way without moving them in the note. See
   [yjs-spike.md](yjs-spike.md#3-auto-sort-with-two-clients). Other notes keep sorting in the note,
   with motion (decided 2026-12-29, when it was ported onto the redesigned list tools).
