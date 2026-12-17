# Evernote vs Quill: feature gap analysis

*December 2026. Sources: Evernote's compare-plans page, its blog (H1 2026 "115+ improvements" post and the Q3 2026 recap), v11 launch coverage (Jan 2026), and 2026 reviews. Evernote's help center blocked automated fetches, so items marked **[unverified]** came from search snippets only. The Quill column reflects the code on `claude/block-handles`, not the plans.*

## TL;DR

Evernote has grown into a heavy "everything" workspace. Since v11 shipped in January 2026 it has added:

- an AI assistant
- meeting recording with transcription
- a calendar
- a PDF editor
- callouts, toggles and Mermaid diagrams
- shared spaces

Quill is a fast, offline-first text notes app. It has a strong list and flag system and a working MCP connector, but it lacks most of Evernote's core building blocks. The gaps that matter most, roughly in this order:

1. **Attachments and images.** Quill has none: no images, files or PDFs. This is the biggest gap, and it blocks several others (scanning, the web clipper, OCR).
2. **Import and export.** Quill has none. Evernote ENEX import is the obvious way to win switchers; Markdown export builds trust.
3. **Capture.** Quill has no web clipper, share extension, email-in address or widgets.
4. **Organization depth.** Quill has no tags, nested folders, saved searches or note links.
5. **Rich blocks.** Quill has no tables, slash menu, callouts, toggles or templates.
6. **Sharing.** Quill has none at all. Evernote has invites, public links, comments and spaces.
7. **Reminders and due dates.**
8. **Version history and locked notes.**
9. **Platforms.** Quill has no Android or Windows app.
10. **AI inside the app.** Quill has none. Evernote has chat over all notes, semantic search and AI edits.

Most of these are already on our roadmap (`docs/roadmap.md` §5, `docs/integrations-plan.md`, `docs/sharing-plan.md`). The table below shows how Evernote raises the bar for each one.

---

## Feature-by-feature

Legend: ✅ Quill has it · 🟡 partial · ❌ missing · 📋 already planned in our docs

### Organization

| Evernote | Quill | Notes |
|---|---|---|
| Notebooks | ✅ folders | One level only |
| Stacks (groups of notebooks) | ❌ 📋 | Nested folders are on roadmap §5.3 |
| Tags (nested), inline `#tags` | ❌ 📋 | |
| Spaces (shared or personal hubs) | ❌ | Closest to the shared folders in sharing-plan phase C |
| Shortcuts sidebar | ❌ | Pinning covers part of this |
| Pinned notes | ✅ | |
| Saved searches | ❌ 📋 | Smart folders |
| Tabs: several notes open, draggable | ❌ | The Mac app has New Window only |
| Daily notes with a template | ❌ 📋 | |
| Note links (Cmd+L), `@`-mention notes, notebooks and people | ❌ 📋 | `[[` links are planned |
| Backlinks panel | ❌ | Evernote may not have this either **[unverified]**, so it could be a way to stand out |
| Custom note thumbnails | ❌ | Low value |

### Editor

| Evernote | Quill | Notes |
|---|---|---|
| H1–H4, lists, checklists, quote, divider, code | ✅ | We have H1–H3 |
| Slash `/` menu, searchable Insert menu | ❌ 📋 | "Turn into" in the block menu is partial |
| Tables (sort, filter, header row and column, images in cells, paste from Excel or Sheets) | ❌ 📋 | Evernote's tables are now very capable |
| Callout blocks (color and emoji) | ❌ | |
| Toggle headings, text and lists | ❌ 📋 | Collapsible headings |
| Mermaid diagrams | ❌ | |
| Images inline, text wrapping around them, HEIC | ❌ 📋 | Blocked on attachments |
| Floating table of contents | ❌ | Cheap to build from the headings |
| `@` dates in natural language | ❌ | |
| Templates gallery; save any note as a template | ❌ 📋 | |
| Auto title suggestion | ❌ 📋 | AI auto-titles |
| Markdown paste | 🟡 | TipTap handles some of this; worth verifying |
| Highlighter palettes, text color, default font | 🟡 | We have one yellow highlight |
| Link editing UI and link preview cards | ❌ | We have links but no way to edit them |
| Find and replace in a note | ❌ 📋 | |
| Block drag handles, move sections | ✅ | Ours are arguably better (a heading carries its section) |

### Tasks, reminders, calendar

| Evernote | Quill | Notes |
|---|---|---|
| In-note tasks | ✅ checklists | |
| Flags and priorities | ✅ | Ours are richer: three colors, auto-sorting, `!!!` syntax, a cross-note Flagged view |
| Due dates and reminders with notifications | ❌ 📋 | Needs push notifications on iOS and the web |
| Recurring tasks | ❌ | |
| Assign tasks to people | ❌ 📋 | Sharing-plan phase C |
| Central Tasks view with filters | 🟡 | The Flagged view covers flagged items only |
| Calendar view with Google and Outlook sync; link notes to events | ❌ | Possible tie-in with ProperCal |
| AI can create and move events | ❌ | |

### Search

| Evernote | Quill | Notes |
|---|---|---|
| Full-text search | ✅ | In memory, and fast |
| Search operators (`intitle:`, `tag:`, `created:`, `todo:`) | ❌ | |
| OCR in images, PDFs and scans; searchable image captions | ❌ | Blocked on attachments |
| Semantic, natural-language search | ❌ 📋 | |
| Highlighted matches; open the note at the first match | ❌ | Cheap and high value |
| Spotlight (iOS) | ❌ 📋 | |
| Create a note from a search | ✅ | We do this and Evernote doesn't |

### Capture

| Evernote | Quill | Notes |
|---|---|---|
| Web Clipper for Chrome, Safari and Firefox (article, simplified, full page, bookmark, screenshot, PDF) | ❌ 📋 | |
| Forward email to a personal address | ❌ 📋 | Postmark inbound |
| Document scanner (edge detection, PDF, AI cleanup) | ❌ 📋 | |
| iOS and Android share extension | ❌ 📋 | |
| Widgets, Quick Note, Siri Shortcuts | ❌ 📋 | App Intents |
| Dictation | 🟡 | The OS keyboard provides it |

### Audio and meetings

These are new and heavily marketed by Evernote in 2026.

| Evernote | Quill |
|---|---|
| Recorder for meetings or voice notes, pause and resume, choice of microphone | ❌ |
| Live transcription, speaker detection, translation | ❌ |
| Video transcription (Q3 2026) | ❌ |
| AI meeting notes (recap, topics, takeaways) | ❌ |
| Calendar-linked recordings | ❌ |

None of this is planned. It is expensive, and as a product line it competes with Otter and Granola. **Recommendation:** skip it for launch. At most, consider a simple voice note with transcription later.

### Attachments and PDFs

| Evernote | Quill |
|---|---|
| File attachments with inline previews | ❌ 📋 (R2) |
| PDF editor: annotate, reorder, merge, split, redact (Q3 2026) | ❌ |
| Image markup | ❌ |
| Print | ❌ |

### AI

| Evernote | Quill | Notes |
|---|---|---|
| MCP server for Claude, ChatGPT and Cursor | ✅ | **Evernote limits theirs to paid plans; ours could be on every plan.** Ours also tracks which assistant edited a note, with an unread dot. Evernote doesn't. |
| AI Assistant chat over the whole account, with citations | ❌ 📋 | |
| Edit mode with accept/reject diffs | ❌ 📋 | The AI activity log with revert is planned as P0 |
| AI organizes notes (tags, notebooks, renames) | ❌ | |
| Saved AI Prompts, AI Memory | ❌ | |
| AI Edit: summarize, rewrite, fix typos, translate | ❌ 📋 | |
| AI image captions | ❌ | |
| Turn each AI feature on or off | n/a | |

### Sharing and collaboration

| Evernote | Quill |
|---|---|
| Share a note by email (view, edit, edit-and-invite) | ❌ 📋 phase A/B |
| Public link, view or edit | ❌ 📋 phase A/B |
| Shared notebooks and spaces | ❌ 📋 phase C |
| Inline threaded comments with email notifications (beta) | ❌ 📋 phase C |
| Note access requests | ❌ |
| Real-time co-editing with presence | ❌ 📋 phase B (Yjs) |
| Lite web editor for shared links | ❌ |

### Sync, platforms, history

| Evernote | Quill | Notes |
|---|---|---|
| Windows, Mac, iOS, Android, web | 🟡 | We have web/PWA, iOS (Capacitor) and Mac (Electron, unsigned). Android and Windows are on roadmap §5.6. |
| Offline notes | ✅ | **Offline is paid in Evernote; ours is offline-first on every plan** |
| Note history: snapshots, restore, export | ❌ 📋 | |
| Trash | ✅ | With a 30-day auto-purge |
| Real-time sync | 🟡 | We poll every 30 s; SSE is planned |

### Import and export

| Evernote | Quill |
|---|---|
| Export to ENEX, PDF or HTML | ❌ 📋 Markdown export (P0) |
| Import ENEX and folders | ❌ 📋 Evernote and Apple Notes import |

### Security and accounts

| Evernote | Quill |
|---|---|
| Two-factor authentication | ❌ 📋 (P2) |
| Encrypted text inside a note (Mac and Windows) | ❌ 📋 locked notes (P1) |
| Passcode lock on mobile | ❌ |
| SSO (SAML), SCIM | ❌ |
| Sign in with Google or Microsoft | ❌ 📋 |
| End-to-end encryption | ❌ (Evernote doesn't have it either, so it could set us apart) |

### Integrations

| Evernote | Quill |
|---|---|
| Gmail, Google Drive, Google Calendar | ❌ |
| Outlook mail and calendar | ❌ |
| Slack, Microsoft Teams | ❌ |
| Zapier | ❌ |

### Teams and enterprise

Evernote offers an admin console, SSO and SCIM, user activity history, business data ownership, and a split between private and business notebooks. **Quill has none of this, and none is planned.** That's fine for a consumer launch.

---

## Where Quill is already ahead or different

- **Offline-first on every plan.** Evernote charges for offline notebooks.
- **A generous free tier is possible.** Evernote Free allows 50 notes, 1 notebook and 1 device, and reviewers hate it. This is our clearest positioning wedge.
- **The MCP connector on every plan,** with attribution showing which assistant edited a note and the "From assistants" view. Evernote's MCP is paid-only and has no attribution.
- **List flags and auto-sorting:** `!!!` syntax, ⌥⌘1–3 shortcuts, flagged items floating to the top, a cross-note Flagged view. This is more fluid than Evernote's task flags.
- **Block movement:** drag handles, and moving a heading carries its whole section.
- **Simplicity and speed:** Evernote's "115+ improvements" add up to a lot of surface area.
- **Pricing headroom:** Evernote Starter is $14.99/mo or $99/yr and Advanced is $24.99/mo or $249.99/yr.

## Suggested priorities, Evernote-informed

**P0, needed for launch credibility**
1. Markdown export, plus ENEX import. ENEX import is the switcher's on-ramp, and Evernote's price hikes push people to leave.
2. Images and file attachments (R2), which unblock most other gaps.
3. Search polish: highlighted matches, opening the note at the first match, and basic operators.
4. Version history: snapshots and restore.

**P1, closes the gap for daily use**
5. Tags and nested folders; saved searches.
6. A slash menu, tables, callouts and toggles.
7. Reminders and due dates with notifications.
8. A share extension and web clipper (simplified-article mode first).
9. Note links (`[[`) with backlinks. This is a chance to beat Evernote.
10. Sharing phase A: public links and view-only invites.

**P2 / later**
- AI chat over notes and semantic search
- Templates and daily notes
- An Android app
- 2FA and locked notes
- A calendar via ProperCal
- Comments and co-editing

**Skip for now**
- The meeting recorder and transcription stack
- The PDF editor
- Enterprise admin, SSO and SCIM
- Mermaid diagrams
- The Slack, Teams and Outlook integrations

## Sources

- https://evernote.com/compare-plans
- https://evernote.com/features
- https://evernote.com/blog/115-improvements-since-v11
- https://evernote.com/blog/everyday-evernote-q3-2026
- https://evernote.com/blog/110-improvements-jan-jun-2025
- https://www.ghacks.net/2026/01/20/evernote-11-introduces-ai-assistant-semantic-search-and-meeting-notes/
- https://theproofdesk.com/evernote-review-2026
- https://www.eesel.ai/blog/evernote-pricing
