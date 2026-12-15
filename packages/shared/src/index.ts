// Types and helpers shared by the server, the web/iOS client and the MCP tools.

export interface Folder {
  id: string;
  name: string;
  /** Client-side wall clock (ms) of the last edit. Used for last-writer-wins. */
  updatedAt: number;
  deleted: boolean;
}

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
}

export interface SyncPullResponse {
  folders: Folder[];
  notes: Note[];
  cursor: number;
}

export interface SyncPushRequest {
  folders: Folder[];
  notes: Note[];
}

export interface SyncPushResponse {
  /** Records the server kept instead of the pushed version (server copy was newer). */
  rejected: { folders: Folder[]; notes: Note[] };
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

/** Converts note HTML to readable plain text (checklists become [ ] / [x]). */
export function htmlToText(html: string): string {
  // An empty paragraph is a deliberate blank line; other block boundaries are single breaks.
  let s = html.replace(/<p>(\s|<br\s*\/?>)*<\/p>/gi, "\u0000");
  // Checklist items: <li data-type="taskItem" data-checked="true">
  s = s.replace(/<li[^>]*data-checked="true"[^>]*>/gi, "\n- [x] ");
  s = s.replace(/<li[^>]*data-checked="false"[^>]*>/gi, "\n- [ ] ");
  s = s.replace(/<li[^>]*>/gi, "\n- ");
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
    .replace(/`(.+?)`/g, "<code>$1</code>");
}

/**
 * Converts a small, practical subset of Markdown (what AI assistants usually
 * write) into the HTML the editor understands: headings, bullet/numbered
 * lists, checklists, bold/italic/strike/code and paragraphs.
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
      out.push(
        `<li data-type="taskItem" data-checked="${checked}"><label><input type="checkbox"${checked ? " checked" : ""}><span></span></label><div><p>${inlineMd(m[2])}</p></div></li>`,
      );
    } else if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
      openList("ul");
      out.push(`<li><p>${inlineMd(m[1])}</p></li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      openList("ol");
      out.push(`<li><p>${inlineMd(m[1])}</p></li>`);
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
    .map((l) => l.replace(/^- (\[[ x]\] )?/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, max);
}

export function newId(): string {
  return globalThis.crypto.randomUUID();
}
