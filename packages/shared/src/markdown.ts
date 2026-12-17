// Note HTML ⇄ Markdown, for the MCP tools (an assistant reads a note as Markdown, edits it and sends
// it back), Copy as Markdown, and Markdown pasted into a note. No DOM, so it runs on the server too.
//
// The round trip keeps everything the editor can hold: headings, paragraphs and blank lines, bold,
// italic, underline, strikethrough, highlight, inline code, links, line breaks, quotes, code blocks,
// dividers, bullet, numbered and checklist items (nested, checked, flagged), and tables.
//
//   **bold**  *italic*  <u>underline</u>  ~~strike~~  ==highlight==  `code`  [text](https://…)
//   > quote   ```lang fenced code```   ---   - [ ] 🔴 flagged item   1. numbered   line\⏎break
//   | Name | Qty |  (a table: the first row is its header; a cell's lines are joined by <br>)
//   | --- | --: |

import { escapeHtml, PRIORITIES, PRIORITY_EMOJI, type Priority } from "./priority";
import { DUE_EMOJI, isIsoDay } from "./dates";

// ---------------------------------------------------------------------------
// A small HTML reader: enough for the editor's own HTML and for what markdownToHtml writes.
// ---------------------------------------------------------------------------

interface El {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
}
type Node = El | string;

const VOID = new Set(["br", "hr", "input", "img", "wbr", "meta", "link", "col", "area", "source"]);

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

function parseHtml(html: string): El {
  const root: El = { tag: "#root", attrs: {}, children: [] };
  const stack: El[] = [root];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+|<)/g;
  for (let m; (m = re.exec(html)); ) {
    const [whole, close, rawTag, rawAttrs, selfClose, text] = m;
    const top = stack[stack.length - 1];
    if (text !== undefined) {
      top.children.push(decodeEntities(text));
      continue;
    }
    if (whole.startsWith("<!--")) continue;
    const tag = rawTag.toLowerCase();
    if (close) {
      // Close the nearest open element of this kind (and anything left open inside it).
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of (rawAttrs ?? "").matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
    }
    const el: El = { tag, attrs, children: [] };
    top.children.push(el);
    if (!VOID.has(tag) && !selfClose) stack.push(el);
  }
  return root;
}

// ---------------------------------------------------------------------------
// HTML → Markdown
// ---------------------------------------------------------------------------

type Mark = "link" | "bold" | "italic" | "strike" | "highlight" | "underline" | "code";
/** Outermost first: a link wraps bold, which wraps italic, and so on. Code can't hold other marks. */
const MARK_ORDER: Mark[] = ["link", "bold", "italic", "strike", "highlight", "underline", "code"];
const MARK_TAGS: Record<string, Mark> = {
  strong: "bold",
  b: "bold",
  em: "italic",
  i: "italic",
  s: "strike",
  del: "strike",
  strike: "strike",
  u: "underline",
  mark: "highlight",
  code: "code",
  a: "link",
};
const OPEN: Record<Exclude<Mark, "link">, string> = { bold: "**", italic: "*", strike: "~~", highlight: "==", underline: "<u>", code: "`" };
const CLOSE: Record<Exclude<Mark, "link">, string> = { bold: "**", italic: "*", strike: "~~", highlight: "==", underline: "</u>", code: "`" };

/** A stretch of text with the same marks. A line break is a run of its own. */
interface Run {
  text: string;
  marks: Set<Mark>;
  href?: string;
  br?: boolean;
}

const BLOCK_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "hr", "div", "table", "section"]);
const isBlockEl = (n: Node): n is El => typeof n !== "string" && BLOCK_TAGS.has(n.tag);

function collectRuns(nodes: Node[], marks: Set<Mark>, href: string | undefined, out: Run[]) {
  for (const n of nodes) {
    if (typeof n === "string") {
      out.push({ text: n, marks, href });
    } else if (n.tag === "br") {
      out.push({ text: "", marks, href, br: true });
    } else if (n.tag === "input" || n.tag === "label" || n.tag === "img" || n.tag === "script" || n.tag === "style") {
      continue;
    } else {
      const m = MARK_TAGS[n.tag];
      if (m === "link" && !n.attrs.href) {
        collectRuns(n.children, marks, href, out);
      } else if (m) {
        const next = new Set(marks);
        next.add(m);
        collectRuns(n.children, next, m === "link" ? n.attrs.href : href, out);
      } else collectRuns(n.children, marks, href, out);
    }
  }
}

/** Characters that mean something in Markdown text. */
const SPECIAL = /[\\`*_~=[\]<>]/g;

/** Whether Markdown text reads back as exactly `text`, with no formatting. */
const readsAs = (md: string, text: string) => {
  const back = parseInline(md);
  return (back.length === 0 && text === "") || (back.length === 1 && back[0] === text);
};

/**
 * Text as Markdown: as it is if it reads back the same, otherwise with only the characters that would
 * be misread escaped ("snake_case" and "5 * 3" stay as they are), or failing that, all of them.
 */
function escapeText(text: string): string {
  if (!/[\\`*_~=[\]<>]|https?:\/\/|www\./i.test(text) || readsAs(text, text)) return text;
  const light = text
    .replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\*/g, (m, i: number, s: string) => (isSpace(s[i - 1]) && isSpace(s[i + 1]) ? m : "\\*"))
    .replace(/_/g, (m, i: number, s: string) => (isWord(s[i - 1]) && isWord(s[i + 1]) ? m : "\\_"))
    .replace(/~~/g, "\\~~")
    .replace(/==/g, "\\==")
    .replace(/[[\]]/g, "\\$&")
    .replace(/<(?=[a-z/])/gi, "\\<")
    .replace(/\b(https?):\/\//gi, "$1\\://")
    .replace(/\bwww\./gi, "www\\.");
  if (readsAs(light, text)) return light;
  return text.replace(SPECIAL, "\\$&").replace(/(https?):\/\//gi, "$1\\://").replace(/\bwww\./gi, "www\\.");
}

/** Inline content as Markdown, with line breaks as a backslash at the end of the line. */
function inlineToMd(nodes: Node[]): string {
  const runs: Run[] = [];
  collectRuns(nodes, new Set(), undefined, runs);
  // Whitespace-only runs and line breaks carry no marks; code runs carry nothing else.
  for (const r of runs) {
    if (r.br || (!r.text.trim() && !r.marks.has("code"))) r.marks = new Set();
    else if (r.marks.has("code")) r.marks = new Set(r.marks.has("link") ? ["link", "code"] : ["code"]);
  }
  let out = "";
  const open: Mark[] = [];
  let openHref: string | undefined;
  const closeTo = (n: number) => {
    while (open.length > n) {
      const m = open.pop()!;
      out += m === "link" ? `](${linkTarget(openHref ?? "")})` : CLOSE[m];
    }
  };
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    const wanted = MARK_ORDER.filter((m) => r.marks.has(m));
    // Keep the open marks this run shares (from the outside in); close the rest.
    let keep = 0;
    while (keep < open.length && keep < wanted.length && open[keep] === wanted[keep] && (open[keep] !== "link" || openHref === r.href)) keep++;
    // Whitespace at the edges of a marked stretch goes outside its delimiters.
    let text = r.text;
    const lead = !r.marks.has("code") && (keep < wanted.length || keep < open.length) ? (/^\s+/.exec(text)?.[0] ?? "") : "";
    text = text.slice(lead.length);
    if (keep < open.length) {
      closeTo(keep);
    }
    out += lead;
    if (r.br) {
      closeTo(0);
      out += "\\\n";
      continue;
    }
    for (const m of wanted.slice(keep)) {
      if (m === "link") {
        out += "[";
        openHref = r.href;
      } else if (m === "code") {
        // The code text goes in as it is, between enough backticks; nothing else can be inside it.
        const ticks = "`".repeat(longestRun(text, "`") + 1);
        const pad = text.startsWith("`") || text.endsWith("`") || (text.startsWith(" ") && text.endsWith(" ") && text.trim()) ? " " : "";
        out += ticks + pad + text + pad + ticks;
        text = "";
        continue;
      } else out += OPEN[m];
      open.push(m);
    }
    if (!text) continue;
    const next = runs[i + 1];
    const closing = open.length > 0 && (!next || next.br || open.some((m) => !next.marks.has(m)) || (open.includes("link") && next.href !== openHref));
    const trail = closing ? (/\s+$/.exec(text)?.[0] ?? "") : "";
    text = text.slice(0, text.length - trail.length);
    out += escapeText(text);
    if (trail) {
      closeTo(0);
      out += trail;
    }
  }
  closeTo(0);
  return out;
}

const longestRun = (s: string, ch: string) => {
  let best = 0;
  let cur = 0;
  for (const c of s) {
    cur = c === ch ? cur + 1 : 0;
    best = Math.max(best, cur);
  }
  return best;
};

/** A link target that survives Markdown: wrapped in <…> if it has spaces or brackets. */
function linkTarget(href: string): string {
  return /[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href;
}

/** A paragraph's text mustn't read back as a block of another kind: "1. not a list", "# not a heading". */
function guardLineStart(line: string): string {
  if (/^(#{1,6}(\s|$)|[-+*•]\s|>|```|~~~|\[[ xX]?\]\s)/.test(line)) return "\\" + line;
  if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return "\\" + line;
  const num = /^(\d+)([.)])(\s)/.exec(line);
  if (num) return num[1] + "\\" + line.slice(num[1].length);
  return line;
}

/**
 * A line of a paragraph that reads as a table's rule row ("--- | ---") would make the line above it a
 * table: its pipes are escaped.
 */
function guardTableRule(md: string): string {
  return md
    .split("\\\n")
    .map((line) => (hasPipe(line) && splitRow(line).every((c) => RULE_CELL.test(c)) ? line.replace(/(?<!\\)\|/g, "\\|") : line))
    .join("\\\n");
}

interface ListCtx {
  kind: "ul" | "ol" | "task";
  n: number;
}

/** Blocks as Markdown, one string per block (a block can span several lines). */
function blocksToMd(nodes: Node[], list?: ListCtx): string[] {
  const out: string[] = [];
  // Inline content sitting directly among blocks (loose text): gather it into a paragraph.
  let loose: Node[] = [];
  const flushLoose = () => {
    if (loose.some((n) => typeof n !== "string" || n.trim())) {
      const md = inlineToMd(loose).trim();
      if (md) out.push(guardLineStart(md));
    }
    loose = [];
  };
  for (const n of nodes) {
    if (!isBlockEl(n)) {
      loose.push(n);
      continue;
    }
    flushLoose();
    const el = n;
    switch (el.tag) {
      case "p": {
        const md = inlineToMd(el.children);
        // An empty paragraph is a deliberate blank line.
        out.push(md.trim() ? guardTableRule(guardLineStart(md)) : "");
        break;
      }
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const level = Math.min(3, Number(el.tag[1]));
        out.push("#".repeat(level) + " " + inlineToMd(el.children).replace(/\\\n/g, " "));
        break;
      }
      case "hr":
        out.push("---");
        break;
      case "pre": {
        const code = el.children.find((c): c is El => typeof c !== "string" && c.tag === "code");
        const lang = /language-([\w+-]+)/.exec(code?.attrs.class ?? "")?.[1] ?? "";
        const text = textOf(code ? code.children : el.children).replace(/\n$/, "");
        const fence = "`".repeat(Math.max(3, longestRun(text, "`") + 1));
        out.push(`${fence}${lang}\n${text}\n${fence}`);
        break;
      }
      case "blockquote": {
        const inner = joinBlocks(blocksToMd(el.children));
        out.push(
          inner
            .split("\n")
            .map((l) => (l ? "> " + l : ">"))
            .join("\n"),
        );
        break;
      }
      case "ul":
      case "ol": {
        const kind = el.tag === "ol" ? "ol" : el.attrs["data-type"] === "taskList" ? "task" : "ul";
        const ctx: ListCtx = { kind, n: el.tag === "ol" ? Number(el.attrs.start ?? "1") || 1 : 1 };
        const items = el.children.filter((c): c is El => typeof c !== "string" && c.tag === "li");
        out.push(items.map((li) => itemToMd(li, ctx)).join("\n"));
        break;
      }
      case "li":
        // An item outside a list: treat it as a bullet.
        out.push(itemToMd(el, list ?? { kind: "ul", n: 1 }));
        break;
      case "table": {
        const md = tableToMd(el);
        if (md) out.push(md);
        break;
      }
      default:
        // div, section…: their contents.
        out.push(...blocksToMd(el.children, list));
    }
  }
  flushLoose();
  return out;
}

type Align = "left" | "center" | "right" | null;
const alignOf = (cell: El | undefined): Align => {
  const m = /text-align:\s*(left|center|right)/i.exec(cell?.attrs.style ?? "") ?? /^(left|center|right)$/i.exec(cell?.attrs.align ?? "");
  return m ? (m[1].toLowerCase() as Align) : null;
};

/** A table's rows (in thead, tbody, tfoot or right in it), each a list of its cells. */
function tableRows(table: El): El[][] {
  const rows: El[][] = [];
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      if (typeof n === "string") continue;
      if (n.tag === "tr") rows.push(n.children.filter((c): c is El => typeof c !== "string" && (c.tag === "td" || c.tag === "th")));
      else if (n.tag === "thead" || n.tag === "tbody" || n.tag === "tfoot") walk(n.children);
    }
  };
  walk(table.children);
  return rows.filter((r) => r.length);
}

/** A cell as one line: its paragraphs (and line breaks) joined by <br>, with every pipe escaped. */
function cellToMd(cell: El): string {
  return joinBlocks(blocksToMd(cell.children))
    .replace(/\\\n/g, "<br>")
    .replace(/\n\n/g, "<br>")
    .replace(/\n/g, "<br>")
    .replace(/\|/g, "\\|");
}

/**
 * A table as a pipe table. Its first row is the header when it's a header row; otherwise the header is
 * left empty, which reads back as a table without one. Column alignment comes from the first row.
 */
function tableToMd(table: El): string {
  const rows = tableRows(table);
  if (!rows.length) return "";
  const cols = Math.max(...rows.map((r) => r.length));
  const line = (cells: string[]) => "| " + Array.from({ length: cols }, (_, i) => cells[i] ?? "").join(" | ") + " |";
  const headed = rows[0].every((c) => c.tag === "th");
  const header = headed ? rows[0].map(cellToMd) : [];
  const body = (headed ? rows.slice(1) : rows).map((r) => line(r.map(cellToMd)));
  const rule = Array.from({ length: cols }, (_, i) => {
    const a = alignOf(rows[0][i]);
    return a === "center" ? ":---:" : a === "right" ? "---:" : a === "left" ? ":---" : "---";
  });
  return [line(header), "| " + rule.join(" | ") + " |", ...body].join("\n");
}

function itemToMd(li: El, list: ListCtx): string {
  const checked = li.attrs["data-checked"];
  const priority = li.attrs["data-priority"] as Priority | undefined;
  let marker = list.kind === "ol" ? `${list.n++}. ` : "- ";
  const indent = " ".repeat(marker.length);
  if (list.kind === "task" || checked !== undefined) marker += checked === "true" ? "[x] " : "[ ] ";
  if (priority && PRIORITIES.includes(priority)) marker += PRIORITY_EMOJI[priority] + " ";
  const blocks = blocksToMd(li.children);
  // The first paragraph goes on the marker's line; the rest (more paragraphs, sub-lists) under it.
  let first = "";
  if (blocks.length && !/^(- |\d+\. )/.test(blocks[0]) && !/^(```|> |>$|---$)/.test(blocks[0])) first = blocks.shift()!;
  else if (blocks.length && blocks[0] === "") blocks.shift();
  // An item's text mustn't look like a checkbox or a flag it doesn't have.
  if (list.kind !== "task" && checked === undefined && /^\\?\[[ xX]?\]\s/.test(first)) first = first.startsWith("\\") ? first : "\\" + first;
  if (!priority && PRIORITIES.some((p) => first.startsWith(PRIORITY_EMOJI[p]))) first = "\\" + first;
  let head = (marker + first.replace(/\n/g, "\n" + indent)).replace(/\s+$/, "");
  // A checklist item's due date goes at the end of its line: "- [ ] Call Sam 📅 2026-12-20".
  const due = li.attrs["data-due"];
  if (checked !== undefined && isIsoDay(due)) head += ` ${DUE_EMOJI} ${due}`;
  const rest = blocks.map((b, i) => {
    const isList = /^(- |\d+\. )/.test(b);
    const body = b
      .split("\n")
      .map((l) => (l ? indent + l : l))
      .join("\n");
    // Sub-lists sit right under their item; other blocks after a blank line.
    return (isList && (i === 0 || /^(- |\d+\. )/.test(blocks[i - 1])) ? "\n" : "\n\n") + body;
  });
  return head + rest.join("");
}

function textOf(nodes: Node[]): string {
  return nodes.map((n) => (typeof n === "string" ? n : n.tag === "br" ? "\n" : textOf(n.children))).join("");
}

/** A blank line between blocks, but none between the items of one list. Empty paragraphs keep theirs. */
function joinBlocks(blocks: string[]): string {
  // Leading and trailing blank lines say nothing.
  let a = 0;
  let b = blocks.length;
  while (a < b && blocks[a] === "") a++;
  while (b > a && blocks[b - 1] === "") b--;
  return blocks.slice(a, b).join("\n\n");
}

/**
 * "[[Note title]]" in Markdown from an assistant, as a link to the note with that title, when there is
 * one; a title with no note stays as it was typed. Code (fenced or `inline`) is left alone.
 */
export function linkNoteTitles(md: string, hrefFor: (title: string) => string | null): string {
  if (!md.includes("[[")) return md;
  let fence = false;
  return md
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fence = !fence;
        return line;
      }
      if (fence) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part, i) =>
          i % 2
            ? part
            : part.replace(/\[\[([^[\]\n]+?)\]\]/g, (whole, title: string) => {
                const t = title.trim();
                const href = hrefFor(t);
                return href ? `[${t.replace(/([\\*_~`=<>])/g, "\\$1")}](${href})` : whole;
              }),
        )
        .join("");
    })
    .join("\n");
}

/** Note HTML as Markdown. */
export function htmlToMarkdown(html: string): string {
  return joinBlocks(blocksToMd(parseHtml(html).children));
}

// ---------------------------------------------------------------------------
// Markdown → HTML
// ---------------------------------------------------------------------------

type Inline = string | { tag: string; attrs?: Record<string, string>; children: Inline[] };

/** Link targets the editor will keep: web, mail and phone links (not javascript: and the like). */
export function safeHref(href: string): string | null {
  const h = href.trim();
  if (/^(https?:|mailto:|tel:)/i.test(h)) return h;
  if (/^www\./i.test(h)) return "https://" + h;
  return null;
}

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);

/** Where a code span starting at `i` (a run of backticks) ends, or -1. */
function codeSpanEnd(s: string, i: number): { end: number; ticks: number } | null {
  let n = 0;
  while (s[i + n] === "`") n++;
  for (let j = i + n; j < s.length; ) {
    if (s[j] !== "`") {
      j++;
      continue;
    }
    let k = 0;
    while (s[j + k] === "`") k++;
    if (k === n) return { end: j, ticks: n };
    j += k;
  }
  return null;
}

/** Where `delim` closes an emphasis opened before `from`, or -1. Skips code spans and escapes. */
function findClose(s: string, from: number, delim: string): number {
  const ch = delim[0];
  for (let j = from; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") {
      j++;
      continue;
    }
    if (c === "`") {
      const span = codeSpanEnd(s, j);
      if (span) {
        j = span.end + span.ticks - 1;
        continue;
      }
    }
    if (c !== ch) continue;
    let run = 0;
    while (s[j + run] === ch) run++;
    const at = delim.length === 1 && ch === "*" ? (run === 2 ? -1 : j + run - 1) : run >= delim.length ? j + run - delim.length : -1;
    if (at >= 0 && at > from && !isSpace(s[at - 1])) {
      if (ch === "_" && isWord(s[at + delim.length])) {
        j += run - 1;
        continue;
      }
      return at;
    }
    j += run - 1;
  }
  return -1;
}

/** Where the `]` matching the `[` at `i` is, or -1. */
function closingBracket(s: string, i: number): number {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "\\") j++;
    else if (s[j] === "[") depth++;
    else if (s[j] === "]" && --depth === 0) return j;
  }
  return -1;
}

const BARE_URL = /^(https?:\/\/|www\.)[^\s<]*[^\s<.,:;"')\]!?]/i;

function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const push = (node: Inline) => {
    if (text) out.push(text);
    text = "";
    out.push(node);
  };
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    // A backslash escapes punctuation; at the end of a line it's a line break (handled by the caller).
    if (c === "\\" && i + 1 < s.length && /[!-/:-@[-`{-~]/.test(s[i + 1])) {
      text += s[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const span = codeSpanEnd(s, i);
      if (span) {
        let code = s.slice(i + span.ticks, span.end);
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
        push({ tag: "code", children: [code] });
        i = span.end + span.ticks;
        continue;
      }
      let n = 0;
      while (s[i + n] === "`") n++;
      text += s.slice(i, i + n);
      i += n;
      continue;
    }
    if (s.startsWith("<u>", i)) {
      const end = s.indexOf("</u>", i + 3);
      if (end > i + 3) {
        push({ tag: "u", children: parseInline(s.slice(i + 3, end)) });
        i = end + 4;
        continue;
      }
    }
    if (c === "<") {
      const auto = /^<((?:https?:|mailto:)[^\s<>]+)>/i.exec(s.slice(i));
      if (auto) {
        push({ tag: "a", attrs: { href: auto[1] }, children: [auto[1]] });
        i += auto[0].length;
        continue;
      }
    }
    if (c === "[") {
      const close = closingBracket(s, i);
      if (close > i && s[close + 1] === "(") {
        const rest = s.slice(close + 2);
        const target = /^\s*(?:<([^<>]*)>|((?:[^\s()\\]|\\.|\([^\s()]*\))*))(?:\s+"[^"]*")?\s*\)/.exec(rest);
        if (target) {
          const raw = (target[1] ?? target[2] ?? "").replace(/\\(.)/g, "$1");
          const href = safeHref(raw.replace(/%3C/gi, "<").replace(/%3E/gi, ">"));
          const label = parseInline(s.slice(i + 1, close));
          if (href) push({ tag: "a", attrs: { href }, children: label });
          else for (const l of label) push(l);
          i = close + 2 + target[0].length;
          continue;
        }
      }
    }
    if ((c === "h" || c === "w" || c === "H" || c === "W") && !isWord(s[i - 1])) {
      const url = BARE_URL.exec(s.slice(i));
      if (url) {
        // A closing parenthesis belongs to the link only if it opened one.
        let u = url[0];
        while (u.endsWith(")") && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
        const href = safeHref(u);
        if (href) {
          push({ tag: "a", attrs: { href }, children: [u] });
          i += u.length;
          continue;
        }
      }
    }
    // Emphasis: ***both***, **bold**, __bold__, *italic*, _italic_, ~~strike~~, ==highlight==.
    const delims: [string, string[]][] = [
      ["***", ["strong", "em"]],
      ["**", ["strong"]],
      ["__", ["strong"]],
      ["~~", ["s"]],
      ["==", ["mark"]],
      ["*", ["em"]],
      ["_", ["em"]],
    ];
    let matched = false;
    for (const [d, tags] of delims) {
      if (!s.startsWith(d, i) || isSpace(s[i + d.length])) continue;
      if (d[0] === "_" && isWord(s[i - 1])) continue;
      // A longer run of the same character isn't this delimiter (e.g. **** or ~~~).
      if (s[i + d.length] === d[0] && d !== "***" && d.length < 3 && !(d === "*" && s[i + 1] === "*")) {
        if (d.length === 2 || d === "_") continue;
      }
      const end = findClose(s, i + d.length, d);
      if (end <= i + d.length) continue;
      let node: Inline = { tag: tags[tags.length - 1], children: parseInline(s.slice(i + d.length, end)) };
      for (let t = tags.length - 2; t >= 0; t--) node = { tag: tags[t], children: [node] };
      push(node);
      i = end + d.length;
      matched = true;
      break;
    }
    if (matched) continue;
    text += c;
    i++;
  }
  if (text) out.push(text);
  return out;
}

function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      if (typeof n === "string") return escapeHtml(n);
      const attrs = Object.entries(n.attrs ?? {})
        .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
        .join("");
      return `<${n.tag}${attrs}>${inlineHtml(n.children)}</${n.tag}>`;
    })
    .join("");
}

/** Inline Markdown as HTML; a line ending in a backslash (or two spaces) breaks the line. */
function inlineMd(s: string): string {
  return s
    .split(/(?:\\| {2,})\n/)
    .map((part) => inlineHtml(parseInline(part)))
    .join("<br>");
}

/** Splits a leading flag emoji off a list item's text. */
function takePriority(text: string): { priority: Priority | null; text: string } {
  for (const p of PRIORITIES) {
    const e = PRIORITY_EMOJI[p];
    if (text.startsWith(e)) return { priority: p, text: text.slice(e.length).trimStart() };
  }
  return { priority: null, text };
}
const priorityAttr = (p: Priority | null) => (p ? ` data-priority="${p}"` : "");

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0].replace(/\t/g, "    ").length;
const ITEM = /^([ \t]*)(?:([-*+•])|(\d+)[.)])(?:[ \t]+(.*))?$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*([\w+-]*)[^`]*$/;
const RULE = /^[ \t]*(?:-[ \t]*){3,}$|^[ \t]*(?:\*[ \t]*){3,}$|^[ \t]*(?:_[ \t]*){3,}$/;

/** Markdown blocks as HTML. `lines` have had any enclosing indentation or "> " removed. */
function blocksHtml(lines: string[]): string {
  const out: string[] = [];
  // Blank lines between blocks: one is a separator, each further pair an empty paragraph.
  let blanks = 0;
  const spacer = () => {
    if (out.length) for (let k = 0; k < Math.floor((blanks - 1) / 2); k++) out.push("<p></p>");
    blanks = 0;
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) {
      blanks++;
      i++;
      continue;
    }
    spacer();
    let m: RegExpExecArray | null;
    if ((m = FENCE.exec(line))) {
      const fence = m[1];
      const body: string[] = [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(lines[j]);
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length) break;
        body.push(lines[j]);
      }
      const lang = m[2] ? ` class="language-${escapeHtml(m[2])}"` : "";
      out.push(`<pre><code${lang}>${escapeHtml(body.join("\n"))}</code></pre>`);
      i = j + 1;
    } else if ((m = /^[ \t]{0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line)) || /^[ \t]{0,3}#{1,6}$/.test(line)) {
      const hashes = m ? m[1] : line.trim();
      const level = Math.min(3, hashes.length);
      out.push(`<h${level}>${inlineMd(m ? m[2] : "")}</h${level}>`);
      i++;
    } else if (RULE.test(line)) {
      out.push("<hr>");
      i++;
    } else if (/^[ \t]{0,3}>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^[ \t]{0,3}>/.test(lines[i])) quoted.push(lines[i++].replace(/^[ \t]{0,3}> ?/, ""));
      out.push(`<blockquote>${blocksHtml(quoted) || "<p></p>"}</blockquote>`);
    } else if (ITEM.test(line) && !RULE.test(line)) {
      i = listHtml(lines, i, out);
    } else if (tableStarts(lines, i)) {
      i = tableHtml(lines, i, out);
    } else {
      // A paragraph is one line; a line ending in a backslash or two spaces continues it after a break.
      let text = line.trim();
      while (/(\\| {2,})$/.test(line.replace(/\t/g, "  ")) && i + 1 < lines.length && lines[i + 1].trim() && !startsBlock(lines[i + 1])) {
        text = text.replace(/\\$/, "") + "\\\n" + lines[++i].trim();
      }
      if (/ {2,}$/.test(line) && !text.endsWith("\n")) text = text.trimEnd();
      out.push(`<p>${inlineMd(text)}</p>`);
      i++;
    }
  }
  return out.join("");
}

/**
 * A table row's cells: split at the pipes that aren't escaped (an escaped one is a pipe in the cell, even in
 * `code`), without the pipes at either end.
 */
function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  const cells: string[] = [];
  let cell = "";
  let endsWithPipe = false;
  for (let i = 0; i < s.length; i++) {
    endsWithPipe = false;
    if (s[i] === "\\" && i + 1 < s.length) {
      cell += s[i + 1] === "|" ? "|" : s[i] + s[i + 1];
      i++;
    } else if (s[i] === "|") {
      cells.push(cell.trim());
      cell = "";
      endsWithPipe = true;
    } else cell += s[i];
  }
  if (!endsWithPipe) cells.push(cell.trim());
  return cells;
}
const RULE_CELL = /^:?-+:?$/;
const hasPipe = (line: string) => /(^|[^\\])\|/.test(line);

/** A table starts here: a row of cells, then a rule row (| --- | :-: |) with as many. */
function tableStarts(lines: string[], i: number): boolean {
  const rule = lines[i + 1];
  if (rule === undefined || !hasPipe(lines[i]) || !hasPipe(rule)) return false;
  const cells = splitRow(rule);
  return cells.length > 0 && cells.every((c) => RULE_CELL.test(c)) && cells.length === splitRow(lines[i]).length;
}

/** The table starting at lines[i], as HTML. Returns the line after it. */
function tableHtml(lines: string[], i: number, out: string[]): number {
  const header = splitRow(lines[i]);
  const aligns = splitRow(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
  const rows: string[][] = [];
  let j = i + 2;
  for (; j < lines.length && lines[j].trim() && hasPipe(lines[j]) && !startsBlock(lines[j]); j++) rows.push(splitRow(lines[j]));
  const cell = (tag: string, text: string, col: number) => {
    const style = aligns[col] ? ` style="text-align: ${aligns[col]}"` : "";
    const paras = text.split(/(?<!\\)<br\s*\/?>/i).map((p) => `<p>${inlineMd(p.trim())}</p>`);
    return `<${tag}${style}>${paras.join("")}</${tag}>`;
  };
  const row = (cells: string[], tag: string) => "<tr>" + header.map((_, c) => cell(tag, cells[c] ?? "", c)).join("") + "</tr>";
  // An empty header is a table without one.
  const headed = header.some((c) => c !== "");
  out.push("<table><tbody>" + (headed ? row(header, "th") : "") + rows.map((r) => row(r, "td")).join("") + "</tbody></table>");
  return j;
}

const startsBlock = (line: string) => FENCE.test(line) || /^[ \t]{0,3}(#{1,6}[ \t]|>)/.test(line) || RULE.test(line) || ITEM.test(line);

type Kind = "ul" | "ol" | "task";
const kindOf = (m: RegExpExecArray): Kind => (m[3] !== undefined ? "ol" : /^\[[ xX]?\]([ \t]|$)/.test(m[4] ?? "") ? "task" : "ul");

/** A run of list items of one kind starting at lines[i] (with their sub-blocks). Returns the next line. */
function listHtml(lines: string[], i: number, out: string[]): number {
  const first = ITEM.exec(lines[i])!;
  const kind = kindOf(first);
  const base = indentOf(lines[i]);
  const start = kind === "ol" ? Number(first[3]) : 1;
  const items: string[] = [];
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || indentOf(lines[i]) !== base || kindOf(m) !== kind || RULE.test(lines[i])) break;
    let text = m[4] ?? "";
    let checked: boolean | null = null;
    if (kind === "task") {
      const box = /^\[([ xX]?)\](?:[ \t]+|$)/.exec(text)!;
      checked = box[1].toLowerCase() === "x";
      text = text.slice(box[0].length);
    }
    // "\🔴" is an item that starts with the emoji, not a flagged one.
    const flag = PRIORITIES.some((p) => text.startsWith("\\" + PRIORITY_EMOJI[p])) ? { priority: null, text: text.slice(1) } : takePriority(text);
    // The item's own lines: everything indented deeper than its marker, until a line that isn't.
    const body: string[] = [flag.text];
    let j = i + 1;
    let lastBlank = 0;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim()) {
        lastBlank++;
        body.push("");
        continue;
      }
      if (indentOf(l) <= base) break;
      lastBlank = 0;
      body.push(l);
    }
    // Blank lines at the end belong to whatever follows the list.
    j -= lastBlank;
    body.length -= lastBlank;
    // Dedent the item's lines to the shallowest one.
    const rest = body.slice(1);
    const dedent = Math.min(...rest.filter((l) => l.trim()).map(indentOf), Infinity);
    const inner = rest.map((l) => (l.trim() ? l.replace(/\t/g, "    ").slice(dedent === Infinity ? 0 : dedent) : ""));
    // The first line is the item's paragraph, carried on by any line that ends in a break.
    let para = flag.text;
    let k = 0;
    while (/(\\| {2,})$/.test(para) && k < inner.length && inner[k].trim() && !startsBlock(inner[k])) para = para.replace(/\\$/, "").trimEnd() + "\\\n" + inner[k++];
    // "📅 2026-12-20" at the end of a checklist item is its due date.
    let due = "";
    const dated = kind === "task" ? /\s*\u{1F4C5}\uFE0F?\s*(\d{4}-\d{2}-\d{2})\s*$/u.exec(para) : null;
    if (dated && isIsoDay(dated[1])) {
      para = para.slice(0, dated.index);
      due = ` data-due="${dated[1]}"`;
    }
    const html = `<p>${inlineMd(para.trim())}</p>` + blocksHtml(inner.slice(k));
    const attrs = kind === "task" ? ` data-type="taskItem" data-checked="${checked}"${priorityAttr(flag.priority)}${due}` : priorityAttr(flag.priority);
    items.push(`<li${attrs}>${html}</li>`);
    i = j;
    // A blank line between items of the same list doesn't end it.
    let k2 = i;
    while (k2 < lines.length && !lines[k2].trim()) k2++;
    const next = k2 < lines.length ? ITEM.exec(lines[k2]) : null;
    if (k2 > i && next && indentOf(lines[k2]) === base && kindOf(next) === kind && k2 - i === 1) i = k2;
  }
  const open = kind === "ol" ? (start !== 1 ? `<ol start="${start}">` : "<ol>") : kind === "task" ? '<ul data-type="taskList">' : "<ul>";
  out.push(open + items.join("") + (kind === "ol" ? "</ol>" : "</ul>"));
  return i;
}

/** Markdown (as assistants write it, or as htmlToMarkdown wrote it) as note HTML. */
export function markdownToHtml(md: string): string {
  return blocksHtml(md.replace(/\r\n?/g, "\n").split("\n"));
}

/** The opening tag of the last top-level element in some HTML, and where it starts. */
function lastBlock(html: string): { tag: string; attrs: Record<string, string> } | null {
  const root = parseHtml(html);
  for (let i = root.children.length - 1; i >= 0; i--) {
    const n = root.children[i];
    if (typeof n === "string") {
      if (n.trim()) return null;
      continue;
    }
    return { tag: n.tag, attrs: n.attrs };
  }
  return null;
}

/**
 * A note body with Markdown added at the end. Items added after a list of the same kind join that
 * list rather than starting a second one right under it.
 */
export function appendMarkdown(body: string, md: string): string {
  const added = markdownToHtml(md);
  const last = lastBlock(body);
  const kind = (b: { tag: string; attrs: Record<string, string> } | null) =>
    !b ? null : b.tag === "ol" ? "ol" : b.tag === "ul" ? (b.attrs["data-type"] === "taskList" ? "task" : "ul") : null;
  const before = kind(last);
  const first = /^<(ul|ol)(\s[^>]*)?>/.exec(added);
  const after = first ? (first[1] === "ol" ? "ol" : /data-type="taskList"/.test(first[2] ?? "") ? "task" : "ul") : null;
  const close = before === "ol" ? "</ol>" : "</ul>";
  if (before && before === after && body.trimEnd().endsWith(close)) {
    const trimmed = body.trimEnd();
    return trimmed.slice(0, trimmed.length - close.length) + added.slice(first![0].length);
  }
  return body + added;
}
