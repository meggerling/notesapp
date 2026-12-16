import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type Assistant, type Note, type SharedNote, composeBody, htmlToText, markdownToHtml, newId, noteSnippet, noteTitle } from "@quill/shared";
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
 * the shape ChatGPT uses for deep research and company knowledge; the rest are
 * full read/write tools.
 *
 * Builds the MCP server for one user; every tool only sees that user's notes. Notes it writes are
 * marked as edited by `assistant`, so the apps can show what the assistant changed.
 */
export function createMcpServer(db: NotesDB, userId: string, publicUrl: string, assistant: Assistant = "assistant"): McpServer {
  const server = new McpServer(
    { name: "quill-notes", version: "0.1.0" },
    {
      instructions:
        "Quill Notes is the user's personal notes app. " +
        "Some notes may be shared with the user by other people (marked sharedBy); view-only ones can't be changed. " +
        "Use search_notes or list_notes to find notes, get_note to read one, and create_note / update_note to write. " +
        "Note content is accepted as Markdown (headings, lists, '- [ ]' checklists, bold/italic). " +
        "List and checklist items can be flagged by starting their text with 🔴 (urgent), 🟡 or 🟢, " +
        "e.g. '- [ ] 🔴 Call the bank'; flagged items are kept at the top of their list.",
    },
  );

  const noteUrl = (id: string) => `${publicUrl}/#/note/${id}`;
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
  });
  const viewOnly = (n: SharedNote) => `"${noteTitle(n.body)}" is shared with the user as view-only, so its text can't be changed.`;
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
    return f ? { id: f.id } : { error: `No folder named "${folder}". Use list_folders or create_folder first.` };
  };

  // ---- ChatGPT-compatible search/fetch --------------------------------------

  server.registerTool(
    "search",
    {
      title: "Search notes",
      description: "Search the user's notes. Returns matching note ids and titles; use fetch to read one.",
      inputSchema: { query: z.string().describe("Words to search for") },
      annotations: { readOnlyHint: true },
    },
    async ({ query }) =>
      json({ results: db.searchNotes(userId, query, 20).map((n) => ({ id: n.id, title: noteTitle(n.body), url: noteUrl(n.id) })) }),
  );

  server.registerTool(
    "fetch",
    {
      title: "Fetch note",
      description: "Read the full text of a note by id.",
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const n = db.getNote(userId, id);
      if (!n) return fail(`Note ${id} not found`);
      return json({
        id: n.id,
        title: noteTitle(n.body),
        text: htmlToText(n.body),
        url: noteUrl(n.id),
        metadata: { folder: folderName(n.folderId), updatedAt: new Date(n.updatedAt).toISOString() },
      });
    },
  );

  // ---- Full notes tools ------------------------------------------------------

  server.registerTool(
    "list_folders",
    {
      title: "List folders",
      description: "List the user's note folders. 'Unfiled' holds notes that aren't in a folder.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => json([{ id: null, name: UNFILED }, ...db.listFolders(userId).map((f) => ({ id: f.id, name: f.name }))]),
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
      return json(db.listNotes(userId, { folderId, limit: limit ?? 30 }).map(summary));
    },
  );

  server.registerTool(
    "search_notes",
    {
      title: "Search notes",
      description: "Full-text search across all notes. All words must match.",
      inputSchema: { query: z.string(), limit: z.number().int().min(1).max(100).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }) => json(db.searchNotes(userId, query, limit ?? 20).map(summary)),
  );

  server.registerTool(
    "get_note",
    {
      title: "Read note",
      description: "Read a note's full content as plain text (checklists shown as '- [ ]' / '- [x]').",
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const n = db.getNote(userId, id);
      if (!n) return fail(`Note ${id} not found`);
      return json({ ...summary(n), trashed: n.trashedAt !== null, content: htmlToText(n.body), url: noteUrl(n.id) });
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description: "Create a new note. Content is Markdown; supports headings, lists and '- [ ] ' checklists. " +
        "Flag a list item by starting it with 🔴 (urgent), 🟡 or 🟢.",
      inputSchema: {
        title: z.string().describe("Note title (shown as the first line)"),
        content: z.string().default("").describe("Note body in Markdown"),
        folder: z.string().optional().describe("Folder name or id; defaults to 'Unfiled' (no folder)"),
        pinned: z.boolean().optional(),
        reminder: reminderArg,
      },
    },
    async ({ title, content, folder, pinned, reminder }) => {
      const r = resolveFolder(folder);
      if ("error" in r) return fail(r.error);
      const remindAt = parseReminder(reminder);
      if (remindAt && typeof remindAt === "object") return fail(remindAt.error);
      const now = Date.now();
      const note: Note = {
        id: newId(),
        folderId: r.id,
        body: composeBody(title, content),
        pinned: pinned ?? false,
        createdAt: now,
        updatedAt: now,
        trashedAt: null,
        deleted: false,
        remindAt: remindAt ?? null,
        editedBy: assistant,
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
        "Change a note. mode 'append' adds Markdown to the end (good for adding items to a list); " +
        "'replace' rewrites the whole note with the given title and content. Can also move, pin or unpin it, or set or clear a reminder.",
      inputSchema: {
        id: z.string(),
        mode: z.enum(["append", "replace"]).default("append"),
        content: z.string().optional().describe("Markdown to append, or the new body when replacing"),
        title: z.string().optional().describe("New title (replace mode). Defaults to the current title."),
        folder: z.string().optional().describe("Move to this folder"),
        pinned: z.boolean().optional(),
        reminder: reminderArg,
      },
    },
    async ({ id, mode, content, title, folder, pinned, reminder }) => {
      const n = db.getNote(userId, id);
      if (!n) return fail(`Note ${id} not found`);
      const remindAt = parseReminder(reminder);
      if (remindAt && typeof remindAt === "object") return fail(remindAt.error);
      const next: Note = { ...n, updatedAt: Math.max(Date.now(), n.updatedAt + 1) };
      if (mode === "replace" && (content !== undefined || title !== undefined)) {
        next.body = composeBody(title ?? noteTitle(n.body), content ?? "");
      } else if (content) {
        next.body = n.body + markdownToHtml(content);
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
      db.putNote(userId, next);
      return json({ updated: summary(next), content: htmlToText(next.body) });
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
      const n = db.getNote(userId, id);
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
      if (existing) return json({ id: existing.id, name: existing.name, alreadyExisted: true });
      const f = { id: newId(), name: name.trim(), updatedAt: Date.now(), deleted: false };
      db.putFolder(userId, f);
      return json({ id: f.id, name: f.name });
    },
  );

  return server;
}
