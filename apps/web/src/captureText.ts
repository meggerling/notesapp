/**
 * Quick capture, the parts with no device in them (docs/ux-plan.md, Phase 7d): the note a capture
 * becomes, and what a propernotes:// link asks for. capture.ts does the rest.
 */
import { escapeHtml } from "@quill/shared";

/** Something sent to ProperNotes from outside it: the share sheet, or the Mac app's Quick Note. */
export interface Capture {
  /** A page's title, or none (the text's first line is the title then). */
  title?: string;
  text?: string;
  /** A link that came with it (a web page shared from Safari). */
  url?: string;
  /** Where it goes: a folder's id, or Unfiled. */
  folderId?: string | null;
  createdAt?: number;
}

const httpUrl = (u?: string) => {
  try {
    const url = new URL((u ?? "").trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

/** The site's name for a link with no title: "example.com". */
const siteOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

/**
 * A capture as a note: its title (the page's, the text's first line, or the site's name), each line of the
 * text as a paragraph (one blank line kept between them), then the link, unless the text has it already.
 */
export function captureBody(c: Capture): string {
  const url = httpUrl(c.url);
  let lines = (c.text ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd());
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  let title = (c.title ?? "").trim().replace(/\s+/g, " ");
  if (!title && lines.length) title = lines.shift()!.trim();
  // The shared text is often just the link itself.
  if (url && lines.length === 1 && httpUrl(lines[0]) === url) lines = [];
  if (!title && url) title = siteOf(url);
  const paragraphs: string[] = [];
  for (const line of lines) {
    if (!line.trim() && (!paragraphs.length || paragraphs[paragraphs.length - 1] === "<p></p>")) continue;
    paragraphs.push(line.trim() ? `<p>${escapeHtml(line)}</p>` : "<p></p>");
  }
  // Once: not again if the title or the text has it.
  if (url && !`${title}\n${lines.join("\n")}`.includes(url)) paragraphs.push(`<p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`);
  return `<h1>${escapeHtml(title)}</h1>${paragraphs.join("") || "<p></p>"}`;
}

/** A new note that starts as a checklist (the widget's New Checklist), typing in its first item ({{cursor}}, as in templates). */
export const CHECKLIST_BODY =
  '<h1></h1><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>{{cursor}}</p></div></li></ul>';

/** What a propernotes:// link asks for (the iPhone's widgets open the app with one). */
export type AppLink = { kind: "new"; checklist?: boolean } | { kind: "open"; id: string } | { kind: "search" };

/**
 * propernotes://new, propernotes://new?checklist=1, propernotes://note/<id>, propernotes://search.
 * Anything else is null.
 */
export function parseAppLink(link: string): AppLink | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "propernotes:") return null;
  // propernotes://note/<id> reads as host "note", path "/<id>".
  const parts = [url.host, ...url.pathname.split("/")].filter(Boolean).map(decodeURIComponent);
  const [what, arg] = parts;
  if (what === "new") return { kind: "new", ...(/^(1|true|yes)$/.test(url.searchParams.get("checklist") ?? "") ? { checklist: true } : {}) };
  if (what === "checklist") return { kind: "new", checklist: true };
  if (what === "note" && arg && /^[\w-]{1,64}$/.test(arg)) return { kind: "open", id: arg };
  if (what === "search") return { kind: "search" };
  return null;
}

/**
 * The Mac app's Quick Note as a note: its first line is the title (a heading there already stays one).
 * `html` is what its editor holds: paragraphs, lists, a heading.
 */
export function quickNoteBody(html: string): string {
  const m = html.match(/^<p>(.*?)<\/p>/s);
  if (m && m[1].trim()) return `<h1>${m[1]}</h1>${html.slice(m[0].length) || "<p></p>"}`;
  if (/^<h[123]>/.test(html)) return html.replace(/^<h[123]>(.*?)<\/h[123]>/s, "<h1>$1</h1>");
  return `<h1></h1>${html}`;
}
