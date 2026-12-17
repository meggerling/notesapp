/**
 * Blocks: the paragraphs, headings, quotes, code blocks and dividers a note is made of (docs/ux-plan.md
 * §6.4). The block handle, the slash menu and the Aa panel turn them into one another, duplicate, move
 * and delete them. List items have their own tools (listTools.ts); a block here is a top-level one.
 */
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { findItem, reorderList } from "./listTools";

export type BlockKind = "title" | "heading" | "subheading" | "body" | "mono" | "quote" | "bullets" | "numbered" | "checklist";

export const BLOCK_KINDS: BlockKind[] = ["title", "heading", "subheading", "body", "mono", "quote", "bullets", "numbered", "checklist"];
export const BLOCK_KIND_NAMES: Record<BlockKind, string> = {
  title: "Title",
  heading: "Heading",
  subheading: "Subheading",
  body: "Body",
  mono: "Monostyled",
  quote: "Quote",
  bullets: "Bulleted List",
  numbered: "Numbered List",
  checklist: "Checklist",
};

export interface BlockRef {
  pos: number;
  node: PMNode;
  index: number;
}

/** The top-level block holding a position (or right after it, between blocks). */
export function topBlockAt(doc: PMNode, pos: number): BlockRef | null {
  const $p = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  const index = $p.index(0);
  if (index >= doc.childCount) return null;
  let start = 0;
  for (let i = 0; i < index; i++) start += doc.child(i).nodeSize;
  return { pos: start, node: doc.child(index), index };
}

/** The top-level block at a position, if one starts exactly there. */
export function blockAtPos(doc: PMNode, pos: number): BlockRef | null {
  const b = topBlockAt(doc, pos);
  return b && b.pos === pos ? b : null;
}

/** The top-level block the selection is in. */
export function cursorBlock(state: EditorState): BlockRef | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection && sel.$from.depth === 0) return blockAtPos(state.doc, sel.from);
  return topBlockAt(state.doc, sel.from);
}

/** What kind of block a node is, as "Turn Into" names it. Dividers and other atoms have none. */
export function kindOf(node: PMNode): BlockKind | null {
  switch (node.type.name) {
    case "heading":
      return (["title", "heading", "subheading"] as const)[Math.min(3, node.attrs.level as number) - 1];
    case "paragraph":
      return "body";
    case "codeBlock":
      return "mono";
    case "blockquote":
      return "quote";
    case "bulletList":
      return "bullets";
    case "orderedList":
      return "numbered";
    case "taskList":
      return "checklist";
    default:
      return null;
  }
}

/** The kind of the block holding the cursor: the innermost list's kind inside a list. */
export function cursorKind(state: EditorState): BlockKind | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type.name === "codeBlock") return "mono";
    if (n.type.name === "blockquote") return "quote";
    if (["bulletList", "orderedList", "taskList"].includes(n.type.name)) return kindOf(n);
  }
  return kindOf($from.parent);
}

/** The text inside a block, as a range to select: from its first text position to its last. */
function innerRange(node: PMNode, pos: number): { from: number; to: number } {
  if (node.isTextblock) return { from: pos + 1, to: pos + 1 + node.content.size };
  // A quote or list: from its first textblock's start to its last one's end.
  let from = -1;
  let to = pos + 1;
  node.descendants((n, p) => {
    if (!n.isTextblock) return true;
    if (from < 0) from = pos + 1 + p + 1;
    to = pos + 1 + p + 1 + n.content.size;
    return false;
  });
  return { from: from < 0 ? pos + 1 : from, to };
}

/**
 * Turns the block at `pos` (or the one holding the cursor) into another kind. A quote's paragraphs come
 * out of the quote first; a list's items become paragraphs before they become something else.
 */
export function turnBlockInto(editor: Editor, kind: BlockKind, pos?: number): boolean {
  const state = editor.state;
  const block = pos === undefined ? null : blockAtPos(state.doc, pos);
  let c = editor.chain().focus();
  if (block) {
    if (!block.node.isTextblock && !block.node.childCount) return false; // a divider
    const r = innerRange(block.node, block.pos);
    c = c.setTextSelection(r);
  }
  const current = block ? kindOf(block.node) : cursorKind(state);
  if (current === kind) return false;
  // Out of a quote, or a list, first.
  if (current === "quote") c = c.lift("blockquote");
  if (current === "bullets" || current === "numbered" || current === "checklist") {
    if (kind === "bullets" || kind === "numbered" || kind === "checklist") return c.turnListInto(kind).run();
    c = c.turnListInto("plain");
  }
  switch (kind) {
    case "title":
      return c.setHeading({ level: 1 }).run();
    case "heading":
      return c.setHeading({ level: 2 }).run();
    case "subheading":
      return c.setHeading({ level: 3 }).run();
    case "body":
      return c.setParagraph().run();
    case "mono":
      return c.setCodeBlock().run();
    case "quote":
      return c.setParagraph().wrapIn("blockquote").run();
    case "bullets":
      return c.setParagraph().toggleBulletList().run();
    case "numbered":
      return c.setParagraph().toggleOrderedList().run();
    case "checklist":
      return c.setParagraph().toggleTaskList().run();
  }
}

/** Puts a copy of the block (or list item) at `pos` right after it, with the cursor in the copy. */
export function duplicateAt(tr: Transaction, pos: number): boolean {
  const node = tr.doc.nodeAt(pos);
  if (!node) return false;
  const at = pos + node.nodeSize;
  tr.insert(at, node.copy(node.content));
  // The cursor goes to the end of the copy's text.
  if (!node.isAtom) tr.setSelection(TextSelection.near(tr.doc.resolve(at + node.nodeSize - 1), -1));
  return true;
}

/** The thing a block command acts on: the list item holding the cursor, or else its top-level block. */
export function cursorUnit(state: EditorState): number | null {
  const item = findItem(state.doc, state.selection.from);
  if (item) return item.pos;
  return cursorBlock(state)?.pos ?? null;
}

/** Deletes the block at `pos`, putting the cursor at the end of the block before it (or the start of the next). */
export function deleteBlockAt(tr: Transaction, pos: number): boolean {
  const node = tr.doc.nodeAt(pos);
  if (!node) return false;
  if (tr.doc.childCount === 1 && pos === 0) {
    // The note's only block: empty it instead.
    tr.replaceWith(0, tr.doc.content.size, tr.doc.type.schema.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, 1));
    return true;
  }
  tr.delete(pos, pos + node.nodeSize);
  const $at = tr.doc.resolve(Math.min(pos, tr.doc.content.size));
  tr.setSelection(TextSelection.near($at, pos > 0 ? -1 : 1));
  return true;
}

/** Moves a top-level block one place up or down. False if it can't go that way. */
export function moveBlockAt(tr: Transaction | null, state: EditorState, pos: number, dir: "up" | "down" | "top" | "bottom"): boolean {
  const block = blockAtPos(state.doc, pos);
  if (!block) return false;
  const n = state.doc.childCount;
  const target = { up: block.index - 1, down: block.index + 1, top: 0, bottom: n - 1 }[dir];
  if (target < 0 || target >= n || target === block.index) return false;
  if (tr) {
    const order = Array.from({ length: n }, (_, i) => i);
    order.splice(block.index, 1);
    order.splice(target, 0, block.index);
    reorderList(tr, -1, order);
  }
  return true;
}

/** Today's date as it reads in a note, e.g. "16 December 2026". */
export function todayText(date = new Date()): string {
  return date.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}

// ---------- Lines: what a selection across several blocks or items acts on ----------

const LINE_ITEMS = new Set(["listItem", "taskItem"]);
const LINE_LISTS = new Set(["bulletList", "orderedList", "taskList"]);

/** The range of a line's own text: a list item's first paragraph (not its sub-items), or a block's content. */
export function lineText(doc: PMNode, pos: number): [number, number] | null {
  const node = doc.nodeAt(pos);
  if (!node || node.isAtom) return null;
  if (LINE_ITEMS.has(node.type.name)) {
    const own = node.firstChild;
    return own?.isTextblock ? [pos + 2, pos + 1 + own.nodeSize - 1] : null;
  }
  return node.isTextblock || node.type.name === "blockquote" ? [pos + 1, pos + node.nodeSize - 1] : null;
}

/**
 * The lines a selection touches, as their start positions: list items (when it reaches their own text)
 * and the other top-level blocks. Empty unless there are two or more.
 */
export function selectedLines(state: EditorState): number[] {
  const { from, to, empty } = state.selection;
  if (empty) return [];
  const out: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (LINE_ITEMS.has(node.type.name)) {
      const own = lineText(state.doc, pos);
      if (own && from <= own[1] && to >= own[0]) out.push(pos);
      return true;
    }
    if (LINE_LISTS.has(node.type.name)) return true;
    // A selection that only reaches the very start of a block doesn't take it.
    if (state.doc.resolve(pos).depth === 0 && (pos + 1 < to || node.isAtom)) out.push(pos);
    return false;
  });
  return out.length > 1 ? out : [];
}

/** Whether every line at `positions` that has text is highlighted all through. */
export function linesHighlighted(doc: PMNode, positions: number[]): boolean {
  const type = doc.type.schema.marks.highlight;
  let any = false;
  for (const p of positions) {
    const r = lineText(doc, p);
    if (!r || !type) continue;
    let all = true;
    doc.nodesBetween(r[0], r[1], (n) => {
      if (n.isText) {
        any = true;
        if (!type.isInSet(n.marks)) all = false;
      }
    });
    if (!all) return false;
  }
  return any;
}

/** Highlights the text of every line at `positions`, or clears it if they're all highlighted already. */
export function toggleLinesHighlight(tr: Transaction, positions: number[]): boolean {
  const type = tr.doc.type.schema.marks.highlight;
  const ranges = positions.map((p) => lineText(tr.doc, p)).filter((r): r is [number, number] => !!r && r[0] < r[1]);
  if (!type || !ranges.length) return false;
  const on = linesHighlighted(tr.doc, positions);
  // Marks don't change positions, so the ranges stay valid.
  for (const [a, b] of ranges) (on ? tr.removeMark(a, b, type) : tr.addMark(a, b, type.create()));
  return true;
}
