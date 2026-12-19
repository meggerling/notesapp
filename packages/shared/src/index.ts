// Types and helpers shared by the server, the web/iOS client and the MCP tools.

export interface Folder {
  id: string;
  name: string;
  /**
   * The folder's ink (one of FOLDER_INKS). null or missing: picked from the id (see folderInk).
   * Older clients leave it out; the server then keeps the stored value.
   */
  color?: FolderInk | null;
  /** Client-side wall clock (ms) of the last edit. Used for last-writer-wins. */
  updatedAt: number;
  deleted: boolean;
}

/** Folder colours. Each has a light and a dark variant in the apps' styles. */
export const FOLDER_INKS = ["ultramarine", "oxblood", "teal", "plum", "moss", "sepia", "slate", "rose"] as const;
export type FolderInk = (typeof FOLDER_INKS)[number];

/** The folder's chosen ink, or one picked from its id so every folder has a stable colour. */
export function folderInk(folder: Pick<Folder, "id" | "color">): FolderInk {
  if (folder.color && (FOLDER_INKS as readonly string[]).includes(folder.color)) return folder.color;
  let h = 0;
  for (const c of folder.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return FOLDER_INKS[h % FOLDER_INKS.length];
}

/** Who made a note's latest change, when it wasn't the user on one of their devices. */
export type Assistant = "claude" | "chatgpt" | "assistant";
export const ASSISTANT_NAMES: Record<Assistant, string> = { claude: "Claude", chatgpt: "ChatGPT", assistant: "An assistant" };

export interface Note {
  id: string;
  folderId: string | null;
  /** Rich text body as HTML (the first line is the title, like Apple Notes). */
  body: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  /** Soft-deleted notes live in "Recently Deleted". */
  trashedAt: number | null;
  /** Tombstone: permanently deleted, kept only so the deletion syncs. */
  deleted: boolean;
  /**
   * Set when an AI assistant (through the MCP tools) wrote the latest text; cleared when the user
   * edits the text on a device. Older clients leave it out.
   */
  editedBy?: Assistant | null;
  /**
   * When to remind (ms since epoch), or null for no reminder. Each iPhone schedules its own local
   * notification for it, so reminders fire offline. Older clients leave it out; the server then
   * keeps the stored value instead of clearing it.
   */
  remindAt?: number | null;
}

/** Registers this device for push notifications (POST /api/devices). */
export interface DeviceRegistration {
  /** APNs device token, hex. */
  token: string;
  platform: "ios";
  /** Show a visible "changed on another device" alert, not only a silent sync. */
  alerts: boolean;
}

export interface SyncPullResponse {
  folders: Folder[];
  notes: Note[];
  cursor: number;
}

/**
 * A note as a device uploads it. `baseUpdatedAt` is the server version this edit started from
 * (null for a note created on the device). When the server's copy has moved on since then, someone
 * else edited the note meanwhile (another device, Claude, ChatGPT): the server keeps its copy and
 * sends it back, and the device keeps its own edits as a separate note rather than losing either.
 * Older clients leave it out and get last-writer-wins on `updatedAt`.
 */
export type PushNote = Note & { baseUpdatedAt?: number | null };

export interface SyncPushRequest {
  folders: Folder[];
  notes: PushNote[];
}

export interface SyncPushResponse {
  /**
   * The server's copy, for records it didn't take as pushed: it was newer, it changed since the
   * pushed edit's base, or it was stored with a later `updatedAt`. Devices adopt these.
   */
  rejected: { folders: Folder[]; notes: Note[] };
  cursor: number;
}

// ---------------------------------------------------------------------------
// Sync v2: notes can be shared (/api/v2/sync)
// ---------------------------------------------------------------------------

/**
 * What someone can do with a note. The owner can also share it and delete it for everyone; an
 * editor changes the text; a viewer only reads. Everyone keeps their own folder, pin and trash.
 */
export type NoteRole = "owner" | "editor" | "viewer";
export const NOTE_ROLES: readonly NoteRole[] = ["owner", "editor", "viewer"];

export interface NoteMember {
  userId: string;
  /** Display name, or the username when none is set. */
  name: string;
  role: NoteRole;
  /** Joined with the note's edit link (only in what the owner's share sheet gets). */
  joinedByLink?: boolean;
}

/**
 * A note as one person sees it. `folderId`, `pinned`, `trashedAt` and `remindAt` are that person's own;
 * `body`, `createdAt`, `updatedAt`, `deleted` and `editedBy` are the same for everyone.
 * A note this person lost access to arrives as `deleted`.
 */
export interface SharedNote extends Note {
  role: NoteRole;
  ownerId: string;
  /** Who last changed the text (an account id), when known. */
  lastEditorId: string | null;
  /** Everyone with access, when anyone besides the owner has it. */
  members?: NoteMember[];
}

/**
 * A note as a v2 device uploads it. Leave `body` out when the text didn't change on this device
 * (only the folder, pin, trash or reminder did): then someone else's edit in the meantime isn't a conflict.
 */
export type PushNoteV2 = Omit<PushNote, "body"> & { body?: string };

export interface SyncPullResponseV2 {
  folders: Folder[];
  notes: SharedNote[];
  cursor: number;
}

export interface SyncPushRequestV2 {
  folders: Folder[];
  notes: PushNoteV2[];
}

export interface SyncPushResponseV2 {
  rejected: { folders: Folder[]; notes: SharedNote[] };
  cursor: number;
}

// ---------------------------------------------------------------------------
// Text helpers (no DOM, so they run on the server too)
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** List items can be flagged red (most urgent), yellow or green. */
export type Priority = "red" | "yellow" | "green";
export const PRIORITIES: readonly Priority[] = ["red", "yellow", "green"];
/** How a flag is written in Markdown/plain text: "- [ ] 🔴 Call the bank". */
export const PRIORITY_EMOJI: Record<Priority, string> = { red: "🔴", yellow: "🟡", green: "🟢" };

/** Splits a leading flag emoji off a list item's text. */
function takePriority(text: string): { priority: Priority | null; text: string } {
  for (const p of PRIORITIES) {
    const e = PRIORITY_EMOJI[p];
    if (text.startsWith(e)) return { priority: p, text: text.slice(e.length).trimStart() };
  }
  return { priority: null, text };
}
const priorityAttr = (p: Priority | null) => (p ? ` data-priority="${p}"` : "");

/** Converts note HTML to readable plain text (checklists become [ ] / [x]). */
export function htmlToText(html: string): string {
  // An empty paragraph is a deliberate blank line; other block boundaries are single breaks.
  let s = html.replace(/<p>(\s|<br\s*\/?>)*<\/p>/gi, "\u0000");
  // List items. Checklist items carry data-checked; flagged items carry data-priority.
  s = s.replace(/<li([^>]*)>/gi, (_m, attrs: string) => {
    const checked = /data-checked="(true|false)"/i.exec(attrs);
    const priority = /data-priority="(red|yellow|green)"/i.exec(attrs);
    let out = "\n- ";
    if (checked) out += checked[1] === "true" ? "[x] " : "[ ] ";
    if (priority) out += PRIORITY_EMOJI[priority[1] as Priority] + " ";
    return out;
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|h[1-6]|div|blockquote|pre|ul|ol)>/gi, "\n");
  s = s.replace(/<[^>]+>/g, "");
  s = s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m);
  return s
    .split("\n")
    .map((l) => l.replace(/\s+$/g, ""))
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .replace(/\n?\u0000\n?/g, "\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function inlineMd(s: string): string {
  return escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<em>$2</em>")
    .replace(/~~(.+?)~~/g, "<s>$1</s>")
    .replace(/==(.+?)==/g, "<mark>$1</mark>")
    .replace(/`(.+?)`/g, "<code>$1</code>");
}

/**
 * Converts a small, practical subset of Markdown (what AI assistants usually
 * write) into the HTML the editor understands: headings, bullet/numbered
 * lists, checklists, bold/italic/strike/code, ==highlight== and paragraphs.
 */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let list: "ul" | "ol" | "task" | null = null;

  const closeList = () => {
    if (list) out.push(list === "ol" ? "</ol>" : "</ul>");
    list = null;
  };
  const openList = (kind: "ul" | "ol" | "task") => {
    if (list === kind) return;
    closeList();
    out.push(kind === "ol" ? "<ol>" : kind === "task" ? '<ul data-type="taskList">' : "<ul>");
    list = kind;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/))) {
      openList("task");
      const checked = m[1].toLowerCase() === "x";
      const item = takePriority(m[2]);
      out.push(
        `<li data-type="taskItem" data-checked="${checked}"${priorityAttr(item.priority)}><label><input type="checkbox"${checked ? " checked" : ""}><span></span></label><div><p>${inlineMd(item.text)}</p></div></li>`,
      );
    } else if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
      openList("ul");
      const item = takePriority(m[1]);
      out.push(`<li${priorityAttr(item.priority)}><p>${inlineMd(item.text)}</p></li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      openList("ol");
      const item = takePriority(m[1]);
      out.push(`<li${priorityAttr(item.priority)}><p>${inlineMd(item.text)}</p></li>`);
    } else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
      closeList();
      const level = m[1].length;
      out.push(`<h${level}>${inlineMd(m[2])}</h${level}>`);
    } else if (line.trim() === "") {
      closeList();
    } else {
      closeList();
      out.push(`<p>${inlineMd(line)}</p>`);
    }
  }
  closeList();
  return out.join("");
}

/** Builds a note body from a title plus Markdown content. */
export function composeBody(title: string, markdown: string): string {
  const t = title.trim();
  const body = markdownToHtml(markdown);
  return t ? `<h1>${escapeHtml(t)}</h1>${body}` : body;
}

/** The title is the first non-empty line, like Apple Notes. */
export function noteTitle(body: string): string {
  const first = htmlToText(body).split("\n").find((l) => l.trim() !== "");
  return (first ?? "").replace(/^- (\[[ x]\] )?/, "").trim().slice(0, 120) || "New Note";
}

/** Text after the title, collapsed to one line, for list previews. */
export function noteSnippet(body: string, max = 140): string {
  const lines = htmlToText(body).split("\n").filter((l) => l.trim() !== "");
  return lines
    .slice(1)
    .map((l) => l.replace(/^- (\[[ x]\](\s|$))?/, ""))
    .filter((l) => l.trim() !== "")
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, max);
}

export interface NoteStats {
  /** Checklist items, and how many are checked. */
  tasks: number;
  done: number;
  /** Flagged list items that aren't checked off, by colour. */
  flags: Record<Priority, number>;
  words: number;
}

/** What's inside a note, for list rows and the note footer. */
export function noteStats(html: string): NoteStats {
  const flags: Record<Priority, number> = { red: 0, yellow: 0, green: 0 };
  let tasks = 0;
  let done = 0;
  for (const m of html.matchAll(/<li([^>]*)>/gi)) {
    const attrs = m[1];
    const checked = /data-checked="(true|false)"/i.exec(attrs);
    if (checked) {
      tasks++;
      if (checked[1] === "true") done++;
    }
    const p = /data-priority="(red|yellow|green)"/i.exec(attrs);
    if (p && checked?.[1] !== "true") flags[p[1] as Priority]++;
  }
  const words = htmlToText(html)
    .replace(/^- (\[[ x]\] )?/gm, "")
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return { tasks, done, flags, words };
}

export function newId(): string {
  return globalThis.crypto.randomUUID();
}
