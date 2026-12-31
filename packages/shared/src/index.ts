// Types and helpers shared by the server, the web/iOS client and the MCP tools.

export interface Folder {
  id: string;
  name: string;
  /**
   * The folder's ink (one of FOLDER_INKS). null or missing: picked from the id (see folderInk).
   * Older clients leave it out; the server then keeps the stored value.
   */
  color?: FolderInk | null;
  /**
   * Where it goes in the sidebar, lowest first (see sortFolders). null or missing: after the placed
   * folders, by name. Older clients leave it out; the server then keeps the stored value.
   */
  sortOrder?: number | null;
  /** Its symbol in the sidebar (one of FOLDER_ICONS), or null for a plain ink dot. Kept like `color`. */
  icon?: FolderIcon | null;
  /**
   * A Smart Folder: the search it shows (the search field's words and operators, e.g. "#work due:week").
   * It holds no notes of its own. null or missing: an ordinary folder. Kept like `color`.
   */
  query?: string | null;
  /**
   * List options for the notes in it, where they differ from the owner's defaults (a note's own go over
   * these; see listRules.ts). null: it follows the defaults. Missing (older clients): the stored ones stay.
   */
  lists?: NoteListRules | null;
  /** Client-side wall clock (ms) of the last edit. Used for last-writer-wins. */
  updatedAt: number;
  deleted: boolean;
}

/** Folder symbols, drawn by the apps in the folder's ink. */
export const FOLDER_ICONS = ["book", "utensils", "briefcase", "home", "cart", "plane", "heart", "star", "bulb", "code", "music", "leaf"] as const;
export type FolderIcon = (typeof FOLDER_ICONS)[number];

export const isFolderIcon = (v: unknown): v is FolderIcon => typeof v === "string" && (FOLDER_ICONS as readonly string[]).includes(v);

/** Sidebar order: folders that were put in place (sortOrder) first, in that order, then the rest by name. */
export function sortFolders<T extends Pick<Folder, "name" | "sortOrder">>(folders: T[]): T[] {
  const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  return [...folders].sort((a, b) => {
    const pa = a.sortOrder ?? null;
    const pb = b.sortOrder ?? null;
    if (pa !== null && pb !== null && pa !== pb) return pa - pb;
    if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1;
    return byName.compare(a.name, b.name);
  });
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
  /**
   * Its field values (Owner: Alice), by field and option id; see fields.ts. null: none. Older clients
   * leave it out; the server then keeps the stored values.
   */
  fields?: NoteFields | null;
  /**
   * How its lists keep their order, where it differs from the owner's defaults (Flagged Items on Top,
   * Checked Items at Bottom, Keep Lists Sorted By; see listRules.ts). null: it follows the defaults.
   * Older clients leave it out; the server then keeps the stored value.
   */
  lists?: NoteListRules | null;
  /**
   * A template: a note to start others from (New Note from Template). Templates are kept apart from the
   * other notes: they're in no view, search or count but Templates. Older clients leave it out; the server
   * then keeps the stored value.
   */
  template?: boolean;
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
  /** Field definitions. Older servers leave it out. */
  fields?: FieldDef[];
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
  fields?: FieldDef[];
}

export interface SyncPushResponse {
  /**
   * The server's copy, for records it didn't take as pushed: it was newer, it changed since the
   * pushed edit's base, or it was stored with a later `updatedAt`. Devices adopt these.
   */
  rejected: { folders: Folder[]; notes: Note[]; fields?: FieldDef[] };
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
  /** This account's field definitions (each person's own, like folders). */
  fields?: FieldDef[];
  /** The account's preferences, whole (they're small). Missing from older servers. */
  prefs?: Prefs;
  cursor: number;
}

export interface SyncPushRequestV2 {
  folders: Folder[];
  notes: PushNoteV2[];
  fields?: FieldDef[];
}

export interface SyncPushResponseV2 {
  rejected: { folders: Folder[]; notes: SharedNote[]; fields?: FieldDef[] };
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

export {
  escapeHtml,
  flagColours,
  isPriority,
  MAX_FLAGS,
  MIN_FLAGS,
  PRIORITIES,
  PRIORITY_EMOJI,
  PRIORITY_NAMES,
  type Priority,
} from "./priority";
export { appendMarkdown, htmlToMarkdown, linkNoteTitles, markdownToHtml, safeHref } from "./markdown";
export { DUE_EMOJI, dayOf, daysUntil, dueLabel, dueLongLabel, isIsoDay, isoDay, parseDue, type DueState } from "./dates";
export { cleanTag, noteTags, replaceTag, tagKey, tagRanges, tagWithin, tagsInText } from "./tags";
import { noteTags } from "./tags";
export {
  FIELD_LIMITS,
  cleanFieldDef,
  cleanNoteFields,
  fieldKey,
  findOption,
  noteFieldValues,
  sortFields,
  type FieldDef,
  type FieldOption,
  type NoteFields,
} from "./fields";
import type { FieldDef, NoteFields } from "./fields";
export {
  BUILT_IN_LIST_RULES,
  LIST_ORDERS,
  LIST_ORDER_NAMES,
  PRIORITY_RANK,
  cleanFlagLooks,
  cleanListRules,
  colourName,
  flagColor,
  flagName,
  isFlagColor,
  MAX_FLAG_NAME,
  mergeFlagLooks,
  compareItems,
  isFlagCount,
  isListOrder,
  isListSort,
  itemGroup,
  noteListRules,
  parseListRules,
  rulesForList,
  sortedIndices,
  type ListOrder,
  type FlagLook,
  type FlagLooks,
  type ListRules,
  type ListSort,
  type NoteListRules,
  type SortableItem,
} from "./listRules";
import type { NoteListRules } from "./listRules";
import { escapeHtml, PRIORITIES, PRIORITY_EMOJI, type Priority } from "./priority";
import { htmlToMarkdown, markdownToHtml } from "./markdown";

/** A list item's flag, in its opening tag's attributes. */
const PRIORITY_ATTR = new RegExp(`data-priority="(${PRIORITIES.join("|")})"`, "i");

/** Converts note HTML to readable plain text (checklists become [ ] / [x]). */
export function htmlToText(html: string): string {
  // An empty paragraph is a deliberate blank line; other block boundaries are single breaks.
  let s = html.replace(/<p>(\s|<br\s*\/?>)*<\/p>/gi, "\u0000");
  // List items. Checklist items carry data-checked; flagged items carry data-priority.
  s = s.replace(/<li([^>]*)>/gi, (_m, attrs: string) => {
    const checked = /data-checked="(true|false)"/i.exec(attrs);
    const priority = PRIORITY_ATTR.exec(attrs);
    let out = "\n- ";
    if (checked) out += checked[1] === "true" ? "[x] " : "[ ] ";
    if (priority) out += PRIORITY_EMOJI[priority[1] as Priority] + " ";
    return out;
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<hr\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|h[1-6]|div|blockquote|pre|ul|ol|tr)>/gi, "\n");
  // A table's cells, side by side.
  s = s.replace(/<\/t[dh]>/gi, " ");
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

/**
 * Builds a note body from a title plus Markdown content. Content that already starts with the title
 * as a "# " heading (as fetch returns it in `content`) doesn't get it twice.
 */
export function composeBody(title: string, markdown: string): string {
  const t = title.trim();
  const first = /^\s*#[ \t]+(.*?)[ \t]*(?:\n|$)/.exec(markdown);
  if (first && (!t || first[1].trim() === t || htmlToText(markdownToHtml("# " + first[1])) === t)) return markdownToHtml(markdown);
  const body = markdownToHtml(markdown);
  return t ? `<h1>${escapeHtml(t)}</h1>${body}` : body;
}

/** A note as Markdown, for assistants and Copy as Markdown. */
export const noteMarkdown = (body: string) => htmlToMarkdown(body);

/** A list item with nothing in it yet, as htmlToText writes it: "- [ ]", "-", "1.". */
const EMPTY_ITEM = /^\s*(- ?(\[[ x]\])?|\d+\.)\s*$/;

/** The title is the first line with something in it, like Apple Notes. */
export function noteTitle(body: string): string {
  const first = htmlToText(body).split("\n").find((l) => l.trim() !== "" && !EMPTY_ITEM.test(l));
  return (first ?? "").replace(/^- (\[[ x]\](\s|$))?/, "").trim().slice(0, 120) || "New Note";
}

/** Nothing written yet: no text, at most empty list items (a new checklist left as it was). */
export const isBlankBody = (body: string) => htmlToText(body).split("\n").every((l) => l.trim() === "" || EMPTY_ITEM.test(l));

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
  /** The due dates (YYYY-MM-DD) of checklist items that aren't checked off, earliest first. */
  due: string[];
  /** Its #tags, as written (without the #), each once. */
  tags: string[];
  words: number;
}

/** What's inside a note, for list rows and the note footer. */
export function noteStats(html: string): NoteStats {
  const flags = Object.fromEntries(PRIORITIES.map((p) => [p, 0])) as Record<Priority, number>;
  let tasks = 0;
  let done = 0;
  const due: string[] = [];
  for (const m of html.matchAll(/<li([^>]*)>/gi)) {
    const attrs = m[1];
    const checked = /data-checked="(true|false)"/i.exec(attrs);
    if (checked) {
      tasks++;
      if (checked[1] === "true") done++;
      const d = /data-due="(\d{4}-\d{2}-\d{2})"/.exec(attrs);
      if (d && checked[1] === "false") due.push(d[1]);
    }
    const p = PRIORITY_ATTR.exec(attrs);
    if (p && checked?.[1] !== "true") flags[p[1] as Priority]++;
  }
  const words = htmlToText(html)
    .replace(/^- (\[[ x]\] )?/gm, "")
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return { tasks, done, flags, due: due.sort(), tags: noteTags(html), words };
}

export function newId(): string {
  return globalThis.crypto.randomUUID();
}
import type { Prefs } from "./prefs";
export { PREF_KEYS, cleanPrefs, isPrefKey, mergePrefs, parsePrefs, type PrefKey, type PrefValues, type Prefs } from "./prefs";
