/**
 * Tools for the note's top-level blocks (paragraphs, headings, lists, quotes):
 *  - A heading carries its section with it: everything below it up to the next
 *    heading of the same or a higher level.
 *  - Move a block or section up/down, to a slot (drag), duplicate it or delete it.
 *  - Highlight a block or list item (a <mark> over its own text), or every line a
 *    selection touches at once.
 *
 * The note's title (a first-line H1) stays put: nothing moves above it.
 */
import { Extension, Mark, mergeAttributes } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    blockTools: {
      /** Move the block (or section) starting at `pos` one place up or down. */
      moveBlock: (dir: "up" | "down", pos: number) => ReturnType;
      /** Put a copy of the block (or section) at `pos` right after it. */
      duplicateBlock: (pos: number) => ReturnType;
      /** Delete the block (or section) at `pos`. */
      deleteBlock: (pos: number) => ReturnType;
      /** Highlight the text of the block or list item at `pos`, or clear it if it's all highlighted. */
      toggleBlockHighlight: (pos: number) => ReturnType;
      /** Highlight every block or list item starting at `positions`, or clear them if all are highlighted. */
      toggleLinesHighlight: (positions: number[]) => ReturnType;
    };
  }
}

/** A yellow marker highlight, saved as <mark>. */
export const Highlight = Mark.create({
  name: "highlight",
  parseHTML: () => [{ tag: "mark" }],
  renderHTML: ({ HTMLAttributes }) => ["mark", mergeAttributes(HTMLAttributes), 0],
  addKeyboardShortcuts() {
    return { "Mod-Shift-e": () => this.editor.commands.toggleMark(this.name) };
  },
});

// ---------- Helpers ---------------------------------------------------------

/** The first index that may move: 1 when the note starts with its title. */
export function firstMovable(doc: PMNode): number {
  const first = doc.firstChild;
  return first?.type.name === "heading" && first.attrs.level === 1 ? 1 : 0;
}

/** Document position where top-level child `index` starts (index = childCount: the end). */
export function posOfIndex(doc: PMNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  return pos;
}

/** The top-level index of the block starting at `pos`, or -1. */
export function indexAtPos(doc: PMNode, pos: number): number {
  let p = 0;
  for (let i = 0; i < doc.childCount; i++) {
    if (p === pos) return i;
    p += doc.child(i).nodeSize;
  }
  return -1;
}

const levelOf = (n: PMNode) => (n.type.name === "heading" ? (n.attrs.level as number) : Infinity);

/** [start, end) top-level indices of the block at `index`: a heading takes its whole section. */
export function blockSpan(doc: PMNode, index: number): [number, number] {
  const level = levelOf(doc.child(index));
  let end = index + 1;
  if (level !== Infinity) while (end < doc.childCount && levelOf(doc.child(end)) > level) end++;
  return [index, end];
}

/**
 * Moves top-level children [start, end) so they sit before child `slot`
 * (indices as they are now; slot = childCount means the end). A text cursor
 * inside the moved blocks moves with them.
 */
export function moveSpan(tr: Transaction, start: number, end: number, slot: number) {
  if (slot >= start && slot <= end) return;
  const doc = tr.doc;
  const from = posOfIndex(doc, start);
  const to = posOfIndex(doc, end);
  const at = posOfIndex(doc, slot);
  const content = doc.slice(from, to).content;
  const sel = tr.selection;
  const inside = sel instanceof TextSelection && sel.from >= from && sel.to <= to;
  tr.delete(from, to);
  const dest = slot < start ? at : at - (to - from);
  tr.insert(dest, content);
  if (inside) tr.setSelection(TextSelection.create(tr.doc, sel.anchor - from + dest, sel.head - from + dest));
}

/** Text ranges of the block's own text: a list item's first paragraph, or the whole block. */
function ownTextRange(doc: PMNode, pos: number): [number, number] | null {
  const node = doc.nodeAt(pos);
  if (!node) return null;
  if (node.type.name === "listItem" || node.type.name === "taskItem") {
    // The item's own paragraph, not its nested sub-items.
    let found: [number, number] | null = null;
    node.forEach((child, offset) => {
      if (!found && child.isTextblock) found = [pos + 1 + offset + 1, pos + 1 + offset + child.nodeSize - 1];
    });
    return found;
  }
  return [pos + 1, pos + node.nodeSize - 1];
}

/** Whether all the text of the block/item at `pos` is highlighted. */
export function isHighlighted(doc: PMNode, pos: number): boolean {
  const range = ownTextRange(doc, pos);
  const type = doc.type.schema.marks.highlight;
  if (!range || !type) return false;
  let any = false;
  let all = true;
  doc.nodesBetween(range[0], range[1], (n) => {
    if (n.isText) {
      any = true;
      if (!type.isInSet(n.marks)) all = false;
    }
  });
  return any && all;
}

const LINE_ITEMS = new Set(["listItem", "taskItem"]);
const LISTS = new Set(["bulletList", "orderedList", "taskList"]);

/**
 * The "lines" a selection touches: list items (each one's own text, not its sub-items)
 * and other blocks, as their start positions. Empty for a cursor or a selection
 * within one line.
 */
export function selectedLines(state: EditorState): number[] {
  const { from, to, empty } = state.selection;
  if (empty) return [];
  const out: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (LINE_ITEMS.has(node.type.name)) {
      // Counts only if the selection reaches its own text (not just a sub-item).
      const own = ownTextRange(state.doc, pos);
      if (own && from <= own[1] && to >= own[0]) out.push(pos);
      return true;
    }
    if (LISTS.has(node.type.name)) return true;
    if (node.isBlock && state.doc.resolve(pos).depth === 0) {
      // A selection that only reaches the very start of a block doesn't take it.
      if (pos + 1 < to || node.isAtom) out.push(pos);
      return false;
    }
    return false;
  });
  return out.length > 1 ? out : [];
}

/** Whether every one of the lines at `positions` is fully highlighted. */
export function allHighlighted(doc: PMNode, positions: number[]): boolean {
  const lines = positions.filter((p) => ownTextRange(doc, p));
  return lines.length > 0 && lines.every((p) => isHighlighted(doc, p));
}

// ---------- Extension -------------------------------------------------------

export const BlockTools = Extension.create({
  name: "blockTools",

  addCommands() {
    return {
      moveBlock:
        (dir, pos) =>
        ({ tr, dispatch }) => {
          const doc = tr.doc;
          const i = indexAtPos(doc, pos);
          const first = firstMovable(doc);
          if (i < first) return false;
          const [start, end] = blockSpan(doc, i);
          const level = levelOf(doc.child(i));
          let slot: number;
          if (dir === "up") {
            if (start <= first) return false;
            // Above the previous block, or for a section, above the previous section of its level.
            slot = start - 1;
            if (level !== Infinity) while (slot > first && levelOf(doc.child(slot)) > level) slot--;
          } else {
            if (end >= doc.childCount) return false;
            // Below the next block, or for a section, below the next section of its level.
            slot = end + 1;
            if (level !== Infinity) while (slot < doc.childCount && levelOf(doc.child(slot)) > level) slot++;
          }
          if (dispatch) {
            moveSpan(tr, start, end, slot);
            tr.scrollIntoView();
          }
          return true;
        },
      duplicateBlock:
        (pos) =>
        ({ tr, dispatch }) => {
          const i = indexAtPos(tr.doc, pos);
          if (i < firstMovable(tr.doc)) return false;
          const [start, end] = blockSpan(tr.doc, i);
          if (dispatch) {
            const from = posOfIndex(tr.doc, start);
            const to = posOfIndex(tr.doc, end);
            tr.insert(to, tr.doc.slice(from, to).content);
          }
          return true;
        },
      deleteBlock:
        (pos) =>
        ({ tr, dispatch }) => {
          const i = indexAtPos(tr.doc, pos);
          if (i < firstMovable(tr.doc)) return false;
          const [start, end] = blockSpan(tr.doc, i);
          if (dispatch) {
            tr.delete(posOfIndex(tr.doc, start), posOfIndex(tr.doc, end));
            // A document can't be empty: leave an empty line behind.
            if (tr.doc.childCount === 0) tr.insert(0, tr.doc.type.schema.nodes.paragraph.create());
          }
          return true;
        },
      toggleBlockHighlight:
        (pos) =>
        ({ tr, dispatch }) => {
          const type = tr.doc.type.schema.marks.highlight;
          const range = ownTextRange(tr.doc, pos);
          if (!type || !range || range[0] >= range[1]) return false;
          if (dispatch) {
            if (isHighlighted(tr.doc, pos)) tr.removeMark(range[0], range[1], type);
            else tr.addMark(range[0], range[1], type.create());
          }
          return true;
        },
      toggleLinesHighlight:
        (positions) =>
        ({ tr, dispatch }) => {
          const type = tr.doc.type.schema.marks.highlight;
          const ranges = positions.map((p) => ownTextRange(tr.doc, p)).filter((r): r is [number, number] => !!r && r[0] < r[1]);
          if (!type || ranges.length === 0) return false;
          if (dispatch) {
            const on = allHighlighted(tr.doc, positions);
            // Marks don't change positions, so the ranges stay valid.
            for (const [a, b] of ranges) on ? tr.removeMark(a, b, type) : tr.addMark(a, b, type.create());
          }
          return true;
        },
    };
  },
});
