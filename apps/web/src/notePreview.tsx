/**
 * A note's first lines as a gallery card shows them (docs/ux-plan.md §6.5, Phase 7c): the title, headings,
 * text, checklist items with their boxes, bullets and numbers, quotes, code and the first rows of a table.
 * The note's HTML is read in an inert document (nothing in it runs or loads) and drawn again from plain
 * text, so a preview never puts the note's own markup on the page.
 */
import type { ReactNode } from "react";

export interface PreviewLine {
  kind: "title" | "heading" | "text" | "blank" | "task" | "bullet" | "number" | "quote" | "code" | "rule" | "row";
  text: string;
  checked?: boolean;
  /** How deep a list item is nested (0 at the top). */
  depth?: number;
  /** A numbered item's number. */
  n?: number;
  /** A table row's cells, and whether it's the header row. */
  cells?: string[];
  header?: boolean;
}

const MAX = 14;
const cache = new Map<string, PreviewLine[]>();

const textOf = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

/** The lines a card shows for a note body (remembered for the bodies seen last). */
export function previewOf(body: string): PreviewLine[] {
  const hit = cache.get(body);
  if (hit) return hit;
  const lines: PreviewLine[] = [];
  const push = (l: PreviewLine) => {
    if (lines.length >= MAX) return;
    // The first line with words is the title, whatever it is.
    if (!lines.some((x) => x.kind === "title")) {
      if (!l.text && !l.cells) return;
      lines.push({ kind: "title", text: l.text || (l.cells ?? []).join(" ") });
      return;
    }
    // One blank line at a time.
    if (l.kind === "blank" && (lines[lines.length - 1]?.kind === "blank" || lines[lines.length - 1]?.kind === "title")) return;
    lines.push(l);
  };
  const list = (el: Element, depth: number) => {
    const task = el.getAttribute("data-type") === "taskList";
    let n = Number(el.getAttribute("start") ?? "1") || 1;
    for (const li of Array.from(el.children)) {
      if (li.tagName !== "LI" || lines.length >= MAX) continue;
      const own = li.querySelector(":scope > p, :scope > div > p");
      const kind = task ? "task" : el.tagName === "OL" ? "number" : "bullet";
      push({ kind, text: own ? textOf(own) : "", checked: li.getAttribute("data-checked") === "true", depth, n: n++ });
      for (const sub of Array.from(li.querySelectorAll(":scope > ul, :scope > ol, :scope > div > ul, :scope > div > ol"))) list(sub, depth + 1);
    }
  };
  const walk = (nodes: Element[]) => {
    for (const el of nodes) {
      if (lines.length >= MAX) return;
      const tag = el.tagName;
      if (/^H[1-6]$/.test(tag)) push({ kind: "heading", text: textOf(el) });
      else if (tag === "P") push(textOf(el) ? { kind: "text", text: textOf(el) } : { kind: "blank", text: "" });
      else if (tag === "UL" || tag === "OL") list(el, 0);
      else if (tag === "BLOCKQUOTE") push({ kind: "quote", text: textOf(el) });
      else if (tag === "PRE") for (const l of (el.textContent ?? "").split("\n").slice(0, 4)) push({ kind: "code", text: l });
      else if (tag === "HR") push({ kind: "rule", text: "" });
      else if (tag === "TABLE")
        Array.from(el.querySelectorAll("tr"))
          .slice(0, 5)
          .forEach((tr) => {
            const cells = Array.from(tr.children).map(textOf);
            push({ kind: "row", text: cells.join(" "), cells, header: Array.from(tr.children).every((c) => c.tagName === "TH") });
          });
      else walk(Array.from(el.children));
    }
  };
  const doc = new DOMParser().parseFromString(body, "text/html");
  walk(Array.from(doc.body.children));
  while (lines[lines.length - 1]?.kind === "blank") lines.pop();
  if (cache.size > 500) cache.clear();
  cache.set(body, lines);
  return lines;
}

/** The card's page: its lines, each drawn by `mark` (which marks searched-for words). */
export function NotePreview({ body, mark }: { body: string; mark: (text: string) => ReactNode }) {
  const lines = previewOf(body);
  if (lines.length <= 1) return <span className="pv pv-empty">Just a title, so far</span>;
  return (
    <>
      {lines.map((l, i) => {
        const text = mark(l.text);
        let lead: ReactNode = null;
        if (l.kind === "task") lead = <i className={"pv-box" + (l.checked ? " on" : "")} />;
        else if (l.kind === "bullet") lead = <i className="pv-dot" />;
        else if (l.kind === "number") lead = <i className="pv-num">{l.n}.</i>;
        if (l.kind === "row")
          return (
            <span key={i} className={"pv pv-row" + (l.header ? " pv-th" : "")} style={{ gridTemplateColumns: `repeat(${l.cells!.length}, minmax(0, 1fr))` }}>
              {l.cells!.map((c, j) => (
                <i key={j}>{c}</i>
              ))}
            </span>
          );
        return (
          <span
            key={i}
            className={"pv pv-" + l.kind + (l.checked ? " done" : "")}
            style={l.depth ? { paddingLeft: `${l.depth * 10}px` } : undefined}
          >
            {lead}
            {l.kind === "blank" || l.kind === "rule" ? null : <span className="pv-text">{text}</span>}
          </span>
        );
      })}
    </>
  );
}
