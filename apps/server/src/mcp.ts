import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type Assistant,
  type FieldDef,
  type Note,
  type SharedNote,
  type NoteFields,
  type ListRules,
  type NoteListRules,
  BUILT_IN_LIST_RULES,
  noteListRules,
  findOption,
  noteFieldValues,
  appendMarkdown,
  composeBody,
  htmlToMarkdown,
  htmlToText,
  linkNoteTitles,
  newId,
  noteTags,
  fieldKey,
  tagKey,
  noteSnippet,
  noteTitle,
} from "@quill/shared";
import type { NotesDB } from "./db.ts";

/** Notes outside any folder. */
const UNFILED = "Unfiled";

/**
 * Which assistant is calling, from the HTTP User-Agent. The MCP endpoint is stateless, so the client's
 * name from the initialize handshake isn't available when a tool runs.
 */
export function assistantFromUserAgent(ua: string | undefined): Assistant {
  const s = (ua ?? "").toLowerCase();
  if (s.includes("openai") || s.includes("chatgpt")) return "chatgpt";
  if (s.includes("claude") || s.includes("anthropic")) return "claude";
  return "assistant";
}

/**
 * MCP tools for Claude (custom connectors / Claude Code / Claude Desktop) and
 * ChatGPT (developer-mode connectors / Apps SDK). `search` and `fetch` follow
 * the shape ChatGPT uses for deep research and company knowledge; the rest
 * list, write and organise notes.
 *
 * Builds the MCP server for one user; every tool only sees that user's notes. Notes it writes are
 * marked as edited by `assistant`, so the apps can show what the assistant changed.
 */
export function createMcpServer(db: NotesDB, userId: string, publicUrl: string, assistant: Assistant = "assistant"): McpServer {
  const server = new McpServer(
    { name: "propernotes", version: "0.1.0" },
    {
      instructions:
        "ProperNotes is the user's personal notes app. " +
        "Some notes may be shared with the user by other people (marked sharedBy); view-only ones can't be changed. " +
        "Use search or list_notes to find notes, fetch to read one, and create_note / update_note to write. " +
        "Note content is accepted as Markdown (headings, lists, '- [ ]' checklists, bold/italic). " +
        "List and checklist items can be flagged by starting their text with 🔴 (most urgent), 🟡, 🟢, 🔵, 🟣 or ⚪ (least), " +
        "e.g. '- [ ] 🔴 Call the bank'. A note can be set to keep flagged items at the top of its lists; " +
        "write items in the order you want them, and the app sorts them where the note asks for it.",
    },
  );

  // Visible to Claude & ChatGPT (a setting in the user's defaults, on a folder or on a note): a note with
  // it off doesn't exist as far as these tools go. Everything below reads notes through `seen`.
  const visible = (() => {
    let rules: { defaults: ListRules; folders: Map<string, NoteListRules> } | undefined;
    return (n: Note): boolean => {
      rules ??= {
        defaults: noteListRules(BUILT_IN_LIST_RULES, db.getPrefs(userId).listDefaults?.v),
        folders: new Map(db.listFolders(userId).flatMap((f) => (f.lists ? [[f.id, f.lists] as const] : []))),
      };
      return noteListRules(rules.defaults, n.folderId ? rules.folders.get(n.folderId) : null, n.lists).assistants;
    };
  })();
  const seen = {
    getNote: (id: string) => {
      const n = db.getNote(userId, id);
      return n && visible(n) ? n : undefined;
    },
    // (Read without the limit, so hidden notes don't use up its places.)
    listNotes: (opts: Parameters<NotesDB["listNotes"]>[1] = {}) =>
      db.listNotes(userId, { ...opts, limit: 100_000 }).filter(visible).slice(0, opts.limit ?? 100_000),
    searchNotes: (query: string, limit = 20) => db.searchNotes(userId, query, 100_000).filter(visible).slice(0, limit),
  };

  const noteUrl = (id: string) => `${publicUrl}/#/note/${id}`;
  // "[[Note title]]" in what an assistant writes links to the note with that title (the most recently
  // edited one, if several share it), as the apps' own note links do.
  const withNoteLinks = (md: string) => {
    if (!md.includes("[[")) return md;
    const notes = seen.listNotes({ limit: 5000 });
    return linkNoteTitles(md, (title) => {
      const t = title.toLowerCase();
      const n = notes.find((x) => noteTitle(x.body).toLowerCase() === t);
      return n ? noteUrl(n.id) : null;
    });
  };
  const folderName = (id: string | null) =>
    id ? (db.listFolders(userId).find((f) => f.id === id)?.name ?? UNFILED) : UNFILED;
  const personName = (id: string) => {
    const u = db.getUser(id);
    return u ? (u.displayName ?? u.username) : "someone";
  };
  const summary = (n: Note | SharedNote) => ({
    id: n.id,
    title: noteTitle(n.body),
    snippet: noteSnippet(n.body),
    folder: folderName(n.folderId),
    pinned: n.pinned,
    updatedAt: new Date(n.updatedAt).toISOString(),
    // Notes someone else shared with this user.
    ...("role" in n && n.role !== "owner" ? { sharedBy: personName(n.ownerId), access: n.role === "viewer" ? "view" : "edit" } : {}),
    ...(n.remindAt ? { reminder: new Date(n.remindAt).toISOString() } : {}),
    ...(n.template ? { template: true } : {}),
    ...fieldsOf(n),
  });
  const viewOnly = (n: SharedNote) => `"${noteTitle(n.body)}" is shared with the user as view-only, so its text can't be changed.`;
  /** A note's field values by name, e.g. { Owner: "Alice", Labels: ["Home", "Urgent"] }. */
  const fieldsOf = (n: Note): { fields?: Record<string, string | string[] | null> } => {
    const values = noteFieldValues(n.fields, db.listFields(userId));
    if (!values.length) return {};
    return {
      fields: Object.fromEntries(
        values.map(({ field, options }) => [field.name, field.multi ? options.map((o) => o.name) : (options[0]?.name ?? null)]),
      ),
    };
  };
  const fieldsArg = z
    .record(z.string(), z.union([z.string(), z.array(z.string()), z.null()]))
    .optional()
    .describe(
      "Field values to set, by field name, e.g. { \"Owner\": \"Alice\", \"Labels\": [\"Home\", \"Urgent\"] }. " +
        "Values are matched to the field's options by name; a new name adds it as an option, and a new field name " +
        "creates the field (several values make it a multi-value field). null or [] removes the field from the note. " +
        "Fields not named are left as they are. See list_fields.",
    );
  /**
   * Applies field values given by name: finds or creates the fields and options (storing changed
   * definitions), and returns the note's new values.
   */
  const applyFields = (current: NoteFields | null | undefined, given: Record<string, string | string[] | null>): NoteFields | null => {
    const next: NoteFields = { ...(current ?? {}) };
    const now = Date.now();
    for (const [name, raw] of Object.entries(given)) {
      const values = (raw === null ? [] : Array.isArray(raw) ? raw : [raw]).map((v) => v.replace(/\s+/g, " ").trim()).filter(Boolean);
      let def: FieldDef | undefined = db.findField(userId, name);
      if (!def) {
        if (!values.length) continue;
        def = { id: newId(), name: name.trim(), multi: values.length > 1, options: [], sortOrder: null, updatedAt: now, deleted: false };
      }
      let changed = !db.findField(userId, def.id);
      const ids: string[] = [];
      for (const v of def.multi ? values : values.slice(-1)) {
        let o = findOption(def, v);
        if (!o) {
          o = { id: newId(), name: v, color: null };
          def = { ...def, options: [...def.options, o] };
          changed = true;
        }
        ids.push(o.id);
      }
      if (changed) db.putField(userId, { ...def, updatedAt: Math.max(now, def.updatedAt + 1) });
      if (values.length) next[def.id] = ids;
      else delete next[def.id];
    }
    return Object.keys(next).length ? next : null;
  };
  const reminderArg = z
    .string()
    .optional()
    .describe(
      "Remind the user about this note at this time: an ISO 8601 date-time with the user's UTC offset " +
        "(e.g. 2026-12-24T09:00:00-05:00). Use 'none' to remove a reminder. Their iPhone shows it as a notification.",
    );
  /** undefined: leave as is; null: clear; number: set. */
  const parseReminder = (r?: string): number | null | undefined | { error: string } => {
    if (r === undefined) return undefined;
    if (/^(none|clear|null|)$/i.test(r.trim())) return null;
    const t = Date.parse(r);
    return Number.isFinite(t) ? t : { error: `Couldn't read the reminder time "${r}". Use ISO 8601, e.g. 2026-12-24T09:00:00-05:00.` };
  };
  const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
  const fail = (msg: string) => ({ content: [{ type: "text" as const, text: msg }], isError: true });

  const resolveFolder = (folder?: string): { id: string | null } | { error: string } => {
    // Notes outside any folder: "Unfiled" in the apps ("Notes" before the redesign).
    if (!folder || ["unfiled", "notes"].includes(folder.trim().toLowerCase())) return { id: null };
    const f = db.findFolder(userId, folder);
    if (f?.query) return { error: `"${f.name}" is a Smart Folder (a saved search: ${f.query}); it holds no notes. Use list_folders for folders.` };
    return f ? { id: f.id } : { error: `No folder named "${folder}". Use list_folders or create_folder first.` };
  };

  // ---- Finding and reading notes ---------------------------------------------
  // One search tool and one read tool. The names and result shapes are the ones ChatGPT expects for
  // deep research and company knowledge ({ results: [{ id, title, url }] } and { id, title, text, url,
  // metadata }); the extra fields are for every other client. Two near-identical pairs used to sit
  // side by side here, and assistants hesitated or picked the thinner one.

  server.registerTool(
    "search",
    {
      title: "Search notes",
      description:
        "Full-text search across the user's notes (all words must match; '#tag' finds notes with that tag; " +
        "'field:value', e.g. owner:alice, status:\"to do\", owner:none or owner:any, finds notes by a field's value; " +
        "see list_fields). Returns each match's id, title, snippet, folder and field values; use fetch with the id " +
        "to read the whole note.",
      inputSchema: {
        query: z.string().describe("Words to search for"),
        limit: z.number().int().min(1).max(100).optional().describe("Most results to return (default 20)"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }) =>
      json({ results: seen.searchNotes(query, limit ?? 20).map((n) => ({ ...summary(n), url: noteUrl(n.id) })) }),
  );

  server.registerTool(
    "fetch",
    {
      title: "Read note",
      description:
        "Read a note by id. 'text' is plain text; 'content' is Markdown: the title as a '# ' heading, then **bold**, " +
        "*italic*, <u>underline</u>, ~~strike~~, ==highlight==, `code`, [links](url), > quotes, ``` code blocks, --- " +
        "dividers, | pipe | tables |, lists, and '- [ ]' / '- [x]' checklists with 🔴 🟡 🟢 🔵 🟣 ⚪ flags and '📅 YYYY-MM-DD' " +
        "due dates; links to other notes point at …/#/note/<id>. To change the note, edit 'content' and send all of " +
        "it back with update_note mode 'replace': everything written this way is kept.",
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const n = seen.getNote(id);
      if (!n) return fail(`Note ${id} not found`);
      return json({
        id: n.id,
        title: noteTitle(n.body),
        text: htmlToText(n.body),
        content: htmlToMarkdown(n.body),
        url: noteUrl(n.id),
        metadata: {
          folder: folderName(n.folderId),
          pinned: n.pinned,
          trashed: n.trashedAt !== null,
          updatedAt: new Date(n.updatedAt).toISOString(),
          ...fieldsOf(n),
        },
      });
    },
  );

  // ---- Full notes tools ------------------------------------------------------

  server.registerTool(
    "list_folders",
    {
      title: "List folders",
      description: "List the user's note folders, in the order the apps show them. 'Unfiled' holds notes that aren't in a folder.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      json([
        { id: null, name: UNFILED },
        // Smart Folders are saved searches: they hold no notes, so they aren't places to put one.
        ...db
          .listFolders(userId)
          .filter((f) => !f.query)
          .map((f) => ({ id: f.id, name: f.name })),
      ]),
  );

  server.registerTool(
    "list_tags",
    {
      title: "List tags",
      description:
        "List the #tags in the user's notes, most used first, with how many notes have each. A #word anywhere in a " +
        "note's text tags it; #work/clients is under #work. Find a tag's notes with search, e.g. '#work'.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const tags = new Map<string, { tag: string; notes: number }>();
      for (const n of seen.listNotes({ limit: 100_000 })) {
        for (const t of noteTags(n.body)) {
          const e = tags.get(tagKey(t)) ?? { tag: t, notes: 0 };
          e.notes++;
          tags.set(tagKey(t), e);
        }
      }
      return json([...tags.values()].sort((a, b) => b.notes - a.notes || a.tag.localeCompare(b.tag)));
    },
  );

  server.registerTool(
    "list_fields",
    {
      title: "List fields",
      description:
        "List the user's note fields: named properties with a pick-list of values, such as Owner (Alice, Bob) or " +
        "Status (To do, Doing, Done). 'multi' fields take several values per note. Notes show their values in " +
        "fetch (under metadata) and in list and search results; set them with the fields argument of create_note / " +
        "update_note; find notes with search, e.g. 'owner:alice', 'status:\"to do\"', 'owner:none' or 'owner:any'.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const notes = seen.listNotes({ limit: 100_000 });
      return json(
        db.listFields(userId).map((f) => ({
          name: f.name,
          search: fieldKey(f.name),
          multi: f.multi,
          options: f.options.map((o) => ({ name: o.name, notes: notes.filter((n) => n.fields?.[f.id]?.includes(o.id)).length })),
        })),
      );
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description: "List recent notes, newest first, optionally within a folder.",
      inputSchema: {
        folder: z.string().optional().describe("Folder name or id. Omit for all folders."),
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ folder, limit }) => {
      let folderId: string | null | undefined;
      if (folder) {
        const r = resolveFolder(folder);
        if ("error" in r) return fail(r.error);
        folderId = r.id;
      }
      return json(seen.listNotes({ folderId, limit: limit ?? 30 }).map(summary));
    },
  );

  server.registerTool(
    "list_templates",
    {
      title: "List templates",
      description:
        "List the user's note templates (notes they start others from, such as meeting notes or a daily journal), " +
        "with each one's Markdown. To start a note from one, fill in its {{date}} and {{time}} with the user's local " +
        "date and time, drop {{cursor}}, and pass the result to create_note. Templates aren't in list_notes or search.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      json(
        seen
          .listNotes({ templates: true, limit: 200 })
          .map((n) => ({ id: n.id, title: noteTitle(n.body), content: htmlToMarkdown(n.body) })),
      ),
  );

  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description: "Create a new note. Content is Markdown: headings, **bold**, *italic*, <u>underline</u>, ~~strike~~, " +
        "==highlight==, `code`, [links](url), > quotes, ``` code blocks, --- dividers, | pipe | tables | (a header " +
        "row, then | --- | --- |), lists and '- [ ] ' checklists. " +
        "Flag a list item by starting it with 🔴 (most urgent), 🟡, 🟢, 🔵, 🟣 or ⚪ (least). End a checklist item with '📅 YYYY-MM-DD' to give it " +
        "a due date. Link to another note with [[Its title]]. Tag the note by writing #tag anywhere in it. Indent by " +
        "two spaces to nest.",
      inputSchema: {
        title: z.string().describe("Note title (shown as the first line)"),
        content: z.string().default("").describe("Note body in Markdown"),
        folder: z.string().optional().describe("Folder name or id; defaults to 'Unfiled' (no folder)"),
        pinned: z.boolean().optional(),
        reminder: reminderArg,
        fields: fieldsArg,
      },
    },
    async ({ title, content, folder, pinned, reminder, fields }) => {
      const r = resolveFolder(folder);
      if ("error" in r) return fail(r.error);
      const remindAt = parseReminder(reminder);
      if (remindAt && typeof remindAt === "object") return fail(remindAt.error);
      const now = Date.now();
      const note: Note = {
        id: newId(),
        folderId: r.id,
        body: composeBody(title, withNoteLinks(content)),
        pinned: pinned ?? false,
        createdAt: now,
        updatedAt: now,
        trashedAt: null,
        deleted: false,
        remindAt: remindAt ?? null,
        editedBy: assistant,
        fields: fields ? applyFields(null, fields) : null,
      };
      db.putNote(userId, note);
      return json({ created: summary(note), url: noteUrl(note.id) });
    },
  );

  server.registerTool(
    "update_note",
    {
      title: "Update note",
      description:
        "Change a note. mode 'append' adds Markdown to the end (items continue a list the note ends with); " +
        "'replace' rewrites the whole note with the given title and content (Markdown as fetch returns it in 'content'; " +
        "a leading '# ' title line is fine). Can also move, pin or unpin it, set or clear a reminder, and set field values.",
      inputSchema: {
        id: z.string(),
        mode: z.enum(["append", "replace"]).default("append"),
        content: z.string().optional().describe("Markdown to append, or the new body when replacing"),
        title: z.string().optional().describe("New title (replace mode). Defaults to the current title."),
        folder: z.string().optional().describe("Move to this folder"),
        pinned: z.boolean().optional(),
        reminder: reminderArg,
        fields: fieldsArg,
      },
    },
    async ({ id, mode, content, title, folder, pinned, reminder, fields }) => {
      const n = seen.getNote(id);
      if (!n) return fail(`Note ${id} not found`);
      const remindAt = parseReminder(reminder);
      if (remindAt && typeof remindAt === "object") return fail(remindAt.error);
      const next: Note = { ...n, updatedAt: Math.max(Date.now(), n.updatedAt + 1) };
      if (mode === "replace" && (content !== undefined || title !== undefined)) {
        next.body = composeBody(title ?? noteTitle(n.body), withNoteLinks(content ?? ""));
      } else if (content) {
        next.body = appendMarkdown(n.body, withNoteLinks(content));
      }
      if (next.body !== n.body) {
        if (n.role === "viewer") return fail(viewOnly(n));
        next.editedBy = assistant;
      }
      if (folder !== undefined) {
        const r = resolveFolder(folder);
        if ("error" in r) return fail(r.error);
        next.folderId = r.id;
      }
      if (pinned !== undefined) next.pinned = pinned;
      if (remindAt !== undefined) next.remindAt = remindAt;
      if (fields) next.fields = applyFields(n.fields, fields);
      db.putNote(userId, next);
      return json({ updated: summary(next), content: htmlToMarkdown(next.body) });
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete note",
      description: "Move a note to the Trash (recoverable from the app for 30 days).",
      inputSchema: { id: z.string() },
      annotations: { destructiveHint: true },
    },
    async ({ id }) => {
      const n = seen.getNote(id);
      if (!n) return fail(`Note ${id} not found`);
      const now = Math.max(Date.now(), n.updatedAt + 1);
      db.putNote(userId, { ...n, trashedAt: now, updatedAt: now });
      return json({ trashed: noteTitle(n.body) });
    },
  );

  server.registerTool(
    "create_folder",
    {
      title: "Create folder",
      description: "Create a new folder for notes.",
      inputSchema: { name: z.string().min(1) },
    },
    async ({ name }) => {
      const existing = db.findFolder(userId, name);
      if (existing && !existing.query) return json({ id: existing.id, name: existing.name, alreadyExisted: true });
      const f = { id: newId(), name: name.trim(), updatedAt: Date.now(), deleted: false };
      db.putFolder(userId, f);
      return json({ id: f.id, name: f.name });
    },
  );

  return server;
}
