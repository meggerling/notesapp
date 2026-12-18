/**
 * Quick list tools for bullet lists and checklists:
 *  - Flag items red / yellow / green (stored as data-priority on the <li>).
 *  - Flagged items are kept at the top of their list (red, then yellow, then green),
 *    and optionally checked items sink to the bottom.
 *  - Keyboard commands to move an item up/down or to the top/bottom of its group.
 *  - A drag handle beside each item, and beside every other block (blockTools.ts): drag to
 *    move, click/tap for its menu.
 *  - Sorting a list once (A–Z, recently edited, newest…) or keeping it sorted. Items carry
 *    when they were made and last edited (data-created / data-updated, ms since 1970); a
 *    list kept sorted carries data-sort and data-sort-auto.
 */
import { Extension, InputRule } from "@tiptap/react";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { canJoin } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { PRIORITIES, type Priority } from "@quill/shared";
import { blockSpan, firstMovable, indexAtPos, moveSpan, posOfIndex } from "./blockTools";
import { MultiSelectPlugin, mapThrough, pickState, recordRemap, setPicks, togglePick, topItems } from "./multiSelect";

export type { Priority };
export type MoveDir = "up" | "down" | "top" | "bottom";

const ITEM_TYPES = new Set(["listItem", "taskItem"]);
const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
export const RANK: Record<string, number> = { red: 0, yellow: 1, green: 2 };

/** Ways to sort a list. Flagged (and, if set, checked) items always keep their place in the order. */
export type SortMode = "priority" | "alpha" | "alpha-desc" | "edited" | "edited-old" | "newest" | "oldest";
export const SORT_MODES: { mode: SortMode; label: string }[] = [
  { mode: "priority", label: "Priority" },
  { mode: "alpha", label: "A → Z" },
  { mode: "alpha-desc", label: "Z → A" },
  { mode: "edited", label: "Recently Edited" },
  { mode: "edited-old", label: "Least Recently Edited" },
  { mode: "newest", label: "Newest First" },
  { mode: "oldest", label: "Oldest First" },
];
const isSortMode = (v: unknown): v is SortMode => SORT_MODES.some((m) => m.mode === v);

export interface ListToolsOptions {
  /** Whether checked items should sink below unchecked ones (read on every change). */
  sinkChecked: () => boolean;
  /** The handle was clicked/tapped: show the menu for the list item or block at `pos`. */
  onOpenMenu: (pos: number, anchor: DOMRect) => void;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    listTools: {
      /** Flag (or with null, unflag) the list item at `pos`, or the one holding the cursor. */
      setItemPriority: (priority: Priority | null, pos?: number) => ReturnType;
      /** Same, but flagging an item with its current colour clears the flag. */
      toggleItemPriority: (priority: Priority, pos?: number) => ReturnType;
      /** Move the list item within its group (flagged/unflagged/checked items stay grouped). */
      moveListItem: (dir: MoveDir, pos?: number) => ReturnType;
      /** Flag (or with null, unflag) every list item starting at `positions`. */
      setItemsPriority: (priority: Priority | null, positions: number[]) => ReturnType;
      /** Delete the list item at `pos`. */
      deleteListItem: (pos: number) => ReturnType;
      /** Make the list item at `pos` (or holding the cursor) a bullet or a checkbox, sub-items and all. */
      setItemKind: (kind: "bullet" | "task", pos?: number) => ReturnType;
      /** Outdent the sub-item holding the cursor, taking the kind of the item it moves beside. */
      outdentItem: () => ReturnType;
      /** Make the plain line holding the cursor, right below a list, a sub-item of that list's last item. */
      nestUnderList: () => ReturnType;
      /**
       * Nest the first item of a list under the last item of the list right above it (a bullet
       * list typed under a checklist): it keeps its kind and takes its sub-items along.
       */
      nestUnderPreviousList: () => ReturnType;
      /** Tab: nest the list item at `pos` (or holding the cursor) under the item above it. */
      indentItem: (pos?: number) => ReturnType;
      /** Shift-Tab: move the list item at `pos` (or holding the cursor) out one level. */
      outdentListItem: (pos?: number) => ReturnType;
      /**
       * Tab / Shift-Tab for several items at once (sub-items of one of them go along with it):
       * all nest under the item above, or all move out a level. Nothing nests if the first can't.
       */
      shiftItems: (dir: "in" | "out", positions: number[]) => ReturnType;
      /** Delete every list item starting at `positions`, with their sub-items. */
      deleteItems: (positions: number[]) => ReturnType;
      /** Make every list item at `positions` a bullet or a checkbox. */
      setItemsKind: (kind: "bullet" | "task", positions: number[]) => ReturnType;
      /**
       * Backspace at the start of a list item: take away its bullet (or checkbox). The line
       * stays where it is, as a plain line, and the items around it stay as they were.
       */
      unbulletItem: () => ReturnType;
      /**
       * Backspace at the start of a plain line inside a list item (one `unbulletItem` made):
       * join it to the line above, or if it's empty, delete it. The items below move up a line
       * and keep their places in the outline.
       */
      joinLineBackward: () => ReturnType;
      /** Sort, once, the list holding the item at `pos` (its own level; sub-items go along). */
      sortList: (mode: SortMode, pos: number) => ReturnType;
      /** Reverse the order of the list holding the item at `pos` (flagged items stay on top). */
      reverseList: (pos: number) => ReturnType;
      /** Keep (or stop keeping) the list holding the item at `pos` sorted by `mode` (default: its last one). */
      setListAutoSort: (on: boolean, pos: number, mode?: SortMode) => ReturnType;
    };
  }
}

// ---------- Helpers ---------------------------------------------------------

interface ItemRef {
  pos: number;
  node: PMNode;
  listPos: number;
  list: PMNode;
  index: number;
}

/** The innermost list item holding the cursor, or the item starting at `pos`. */
export function findItem(doc: PMNode, selectionFrom: number, pos?: number): ItemRef | null {
  if (pos !== undefined) {
    const node = doc.nodeAt(pos);
    if (!node || !ITEM_TYPES.has(node.type.name)) return null;
    const $pos = doc.resolve(pos);
    return { pos, node, listPos: $pos.before(), list: $pos.parent, index: $pos.index() };
  }
  const $from = doc.resolve(selectionFrom);
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (ITEM_TYPES.has(node.type.name)) {
      return { pos: $from.before(d), node, listPos: $from.before(d - 1), list: $from.node(d - 1), index: $from.index(d - 1) };
    }
  }
  return null;
}

/** Start positions of the list items whose own text the range [from, to] reaches. */
export function selectedItems(doc: PMNode, from: number, to: number): number[] {
  if (from === to) return [];
  const out: number[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!ITEM_TYPES.has(node.type.name)) return true;
    const own = node.firstChild;
    const a = pos + 2;
    const b = own ? pos + 1 + own.nodeSize - 1 : pos + node.nodeSize - 1;
    if (from <= b && to >= a) out.push(pos);
    return true;
  });
  return out;
}

/** Sort key: flagged before unflagged, and (if enabled) checked after unchecked. */
function sortKey(node: PMNode, sinkChecked: boolean): number {
  const p = RANK[node.attrs.priority as string] ?? 3;
  return (sinkChecked && node.attrs.checked ? 4 : 0) + p;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const ownText = (n: PMNode) => n.firstChild?.textContent.trim() ?? "";
const made = (n: PMNode) => Number(n.attrs.created) || 0;
const edited = (n: PMNode) => Number(n.attrs.updated) || made(n);

/** How two items compare under `mode` (0: no preference, so they keep their order). */
function compareBy(mode: SortMode | null): (a: PMNode, b: PMNode) => number {
  const alpha = (dir: 1 | -1) => (a: PMNode, b: PMNode) => {
    const x = ownText(a);
    const y = ownText(b);
    if (!x !== !y) return x ? -1 : 1; // empty items last either way
    return dir * collator.compare(x, y);
  };
  switch (mode) {
    case "alpha":
      return alpha(1);
    case "alpha-desc":
      return alpha(-1);
    case "edited":
      return (a, b) => edited(b) - edited(a);
    case "edited-old":
      return (a, b) => edited(a) - edited(b);
    case "newest":
      return (a, b) => made(b) - made(a);
    case "oldest":
      return (a, b) => made(a) - made(b);
    default:
      return () => 0;
  }
}

/** The mode a list is kept sorted by, or null if it isn't. */
export function listAutoSort(list: PMNode): SortMode | null {
  return list.attrs.autoSort ? (isSortMode(list.attrs.sortBy) ? list.attrs.sortBy : "priority") : null;
}

/** The order (old indices) the list's items should be in: by flag/check group, then `mode`. */
function sortedOrder(list: PMNode, sinkChecked: boolean, mode: SortMode | null): number[] {
  const items = children(list);
  const keys = items.map((c) => sortKey(c, sinkChecked));
  const cmp = compareBy(mode);
  return items.map((_, i) => i).sort((a, b) => keys[a] - keys[b] || cmp(items[a], items[b]) || a - b);
}

const inOrder = (order: number[]) => order.every((v, i) => v === i);

function children(node: PMNode): PMNode[] {
  const out: PMNode[] = [];
  node.forEach((c) => out.push(c));
  return out;
}

/** The run of siblings sharing the item's sort key: the range it may move within. */
function groupRange(list: PMNode, index: number, sinkChecked: boolean): [number, number] {
  const items = children(list);
  const key = sortKey(items[index], sinkChecked);
  let lo = index;
  let hi = index;
  while (lo > 0 && sortKey(items[lo - 1], sinkChecked) === key) lo--;
  while (hi < items.length - 1 && sortKey(items[hi + 1], sinkChecked) === key) hi++;
  return [lo, hi];
}

/**
 * Reorders the children of the list at `listPos` (order[i] = old index of the new
 * i-th child), keeping a text cursor/selection inside the item it was in.
 */
function reorderList(tr: Transaction, listPos: number, order: number[]) {
  const list = tr.doc.nodeAt(listPos)!;
  const items = children(list);
  const oldStarts: number[] = [];
  let p = listPos + 1;
  for (const c of items) {
    oldStarts.push(p);
    p += c.nodeSize;
  }
  const newStarts: number[] = new Array(items.length);
  p = listPos + 1;
  for (const i of order) {
    newStarts[i] = p;
    p += items[i].nodeSize;
  }
  const remap = (pos: number) => {
    for (let i = 0; i < items.length; i++) {
      if (pos >= oldStarts[i] && pos < oldStarts[i] + items[i].nodeSize) return newStarts[i] + (pos - oldStarts[i]);
    }
    return pos; // outside the list: unaffected, since the list keeps its size
  };
  const sel = tr.selection;
  const isText = sel instanceof TextSelection;
  const step = tr.steps.length;
  tr.replaceWith(listPos + 1, listPos + list.nodeSize - 1, Fragment.fromArray(order.map((i) => items[i])));
  recordRemap(tr, step, remap);
  if (isText) tr.setSelection(TextSelection.create(tr.doc, remap(sel.anchor), remap(sel.head)));
}

function moveTo(tr: Transaction, item: ItemRef, target: number) {
  if (target === item.index) return;
  const order = children(item.list).map((_, i) => i);
  order.splice(item.index, 1);
  order.splice(target, 0, item.index);
  reorderList(tr, item.listPos, order);
}

/**
 * Turns one list item into a bullet (`listItem`) or a checkbox (`taskItem`), keeping its
 * text, flag and sub-items. Its siblings stay as they were: the list splits around it
 * if needed. A text cursor inside the item stays where it was in the text.
 */
function convertItem(tr: Transaction, item: ItemRef, to: "listItem" | "taskItem"): boolean {
  if (item.node.type.name === to) return false;
  const { schema } = tr.doc.type;
  const itemType = schema.nodes[to];
  const listType = schema.nodes[to === "taskItem" ? "taskList" : "bulletList"];
  if (!itemType || !listType) return false;
  const attrs = { ...keptAttrs(item.node), ...(to === "taskItem" ? { checked: false } : {}) };
  const converted = itemType.createChecked(attrs, item.node.content);
  const items = children(item.list);
  const before = items.slice(0, item.index);
  const after = items.slice(item.index + 1);
  const lists: PMNode[] = [];
  if (before.length) lists.push(item.list.type.create(item.list.attrs, before));
  const newItemPos = item.listPos + (lists[0]?.nodeSize ?? 0) + 1;
  lists.push(listType.create(null, converted));
  if (after.length) lists.push(item.list.type.create(item.list.attrs, after));
  const sel = tr.selection;
  const end = item.pos + item.node.nodeSize;
  const inside = sel instanceof TextSelection && sel.from > item.pos && sel.to < end;
  const step = tr.steps.length;
  tr.replaceWith(item.listPos, item.listPos + item.list.nodeSize, lists);
  // The list's items are only regrouped: say where each lands (for picked items).
  const oldEnd = item.listPos + item.list.nodeSize;
  const grown = lists.reduce((s, l) => s + l.nodeSize, 0) - item.list.nodeSize;
  const afterNew = newItemPos + converted.nodeSize + 2;
  recordRemap(tr, step, (p) => {
    if (p < item.pos) return p;
    if (p >= oldEnd) return p + grown;
    if (p < end) return newItemPos + (p - item.pos);
    return afterNew + (p - end);
  });
  if (inside) tr.setSelection(TextSelection.create(tr.doc, newItemPos + (sel.anchor - item.pos), newItemPos + (sel.head - item.pos)));
  return true;
}

/** What an item keeps when it becomes the other kind: its flag and its times. */
function keptAttrs(n: PMNode) {
  return { priority: n.attrs.priority, created: n.attrs.created, updated: n.attrs.updated };
}

/** The list item holding `item`, when `item` is a sub-item; null for a top-level list. */
function parentItem(doc: PMNode, item: ItemRef): PMNode | null {
  const $list = doc.resolve(item.listPos);
  return $list.depth > 0 && ITEM_TYPES.has($list.parent.type.name) ? $list.parent : null;
}

/** The list right before the one holding `item`, if there is one. */
function listAbove(doc: PMNode, item: ItemRef): PMNode | null {
  const $list = doc.resolve(item.listPos);
  const index = $list.index();
  const prev = index > 0 ? $list.parent.child(index - 1) : null;
  return prev && LIST_TYPES.has(prev.type.name) ? prev : null;
}

/**
 * Puts the cursor in the item's own text (from the menu, it may be anywhere), so the list
 * commands, which act on the selection, act on this item. A cursor already there stays.
 */
function withCursorIn<C extends { setTextSelection: (p: number) => C }>(c: C, state: EditorState, item: ItemRef): C {
  const ownEnd = item.pos + 1 + (item.node.firstChild?.nodeSize ?? 0);
  const { from, to } = state.selection;
  return from > item.pos && to < ownEnd ? c : c.setTextSelection(item.pos + 2);
}

/**
 * Sorts every list in the document that is out of order: by flag (and check) group, and
 * lists kept sorted by their mode too. Lists `skip` says to leave alone are left as they are.
 */
function sortAllLists(tr: Transaction, sinkChecked: boolean, skip?: (list: PMNode, pos: number) => boolean) {
  for (let guard = 0; guard < 200; guard++) {
    let found: { pos: number; order: number[] } | null = null;
    tr.doc.descendants((node, pos) => {
      if (found) return false;
      if (!LIST_TYPES.has(node.type.name)) return true;
      const order = sortedOrder(node, sinkChecked, listAutoSort(node));
      if (inOrder(order) || skip?.(node, pos)) return true;
      found = { pos, order };
      return false;
    });
    if (!found) return;
    const { pos, order } = found as { pos: number; order: number[] };
    reorderList(tr, pos, order);
  }
}

/** Counts of each (priority, checked) combination: changes only when a flag/check changes. */
function flagSignature(doc: PMNode): string {
  const counts: Record<string, number> = {};
  doc.descendants((node) => {
    if (ITEM_TYPES.has(node.type.name)) {
      const k = `${node.attrs.priority ?? "-"}${node.attrs.checked ? "x" : ""}`;
      counts[k] = (counts[k] ?? 0) + 1;
    }
  });
  return Object.keys(counts)
    .sort()
    .map((k) => `${k}:${counts[k]}`)
    .join(",");
}

/**
 * The items a keyboard command acts on together, if more than one: those a text selection
 * reaches, or the picked items when the cursor is in one of them. Null otherwise.
 */
export function groupAtCursor(state: EditorState): number[] | null {
  const { from, to } = state.selection;
  const items = selectedItems(state.doc, from, to);
  if (items.length > 1) return items;
  const { active, picks } = pickState(state);
  if (!active || picks.length < 2) return null;
  const here = findItem(state.doc, from);
  return here && picks.includes(here.pos) ? picks : null;
}

/** Deletes the items at `top` (none inside another), and any list they leave empty. */
function removeItems(tr: Transaction, top: number[]) {
  for (const p of [...top].sort((a, b) => b - a)) {
    const $p = tr.doc.resolve(p);
    if ($p.parent.childCount === 1) tr.delete($p.before(), $p.after());
    else tr.delete(p, p + tr.doc.nodeAt(p)!.nodeSize);
  }
  if (tr.doc.childCount === 0) tr.insert(0, tr.doc.type.schema.nodes.paragraph.create());
}

/** A cursor (not a range) at the very start of a paragraph: that paragraph's depth, or -1. */
function cursorAtLineStart(sel: Selection): number {
  if (!(sel instanceof TextSelection) || !sel.empty) return -1;
  const { $from } = sel;
  return $from.parentOffset === 0 && $from.parent.type.name === "paragraph" ? $from.depth : -1;
}

/** If the lists either side of `pos` are of one kind, makes them one list. */
function joinListsAt(tr: Transaction, pos: number) {
  const $pos = tr.doc.resolve(pos);
  const a = $pos.nodeBefore;
  const b = $pos.nodeAfter;
  if (a && b && a.type === b.type && LIST_TYPES.has(a.type.name) && canJoin(tr.doc, pos)) tr.join(pos);
}

/**
 * Moves the items at `positions` (with their sub-items) so they sit one after another
 * before child `index` of the list at `listPos`, becoming that list's kind of item.
 * Returns where the picked items are afterwards, or null if nothing moved.
 */
function moveItemsTo(tr: Transaction, positions: number[], listPos: number, index: number, sinkChecked: boolean): number[] | null {
  const doc = tr.doc;
  const top = topItems(doc, positions);
  const list = doc.nodeAt(listPos);
  if (top.length === 0 || !list || !LIST_TYPES.has(list.type.name)) return null;
  let target = listPos + 1;
  for (let i = 0; i < index; i++) target += list.child(i).nodeSize;
  const itemType = doc.type.schema.nodes[list.type.name === "taskList" ? "taskItem" : "listItem"];
  let moved: PMNode[];
  try {
    moved = top.map((p) => {
      const n = doc.nodeAt(p)!;
      if (n.type === itemType) return n;
      const attrs = { ...keptAttrs(n), ...(itemType.name === "taskItem" ? { checked: false } : {}) };
      return itemType.createChecked(attrs, n.content);
    });
  } catch {
    return null;
  }
  // Picked sub-items stay picked: where they sit inside the item they move with.
  const inner = positions
    .map((q) => {
      const root = top.findIndex((p) => q > p && q < p + doc.nodeAt(p)!.nodeSize);
      return root < 0 ? null : { root, offset: q - top[root] };
    })
    .filter((x): x is { root: number; offset: number } => !!x);
  const start = tr.steps.length;
  removeItems(tr, top);
  tr.insert(tr.mapping.slice(start).map(target), Fragment.fromArray(moved));
  sortAllLists(tr, sinkChecked);
  const found = new Map<PMNode, number>();
  tr.doc.descendants((node, pos) => {
    if (moved.includes(node) && !found.has(node)) found.set(node, pos);
    return true;
  });
  const roots = moved.map((n) => found.get(n));
  return [
    ...roots.filter((p): p is number => p !== undefined),
    ...inner.flatMap(({ root, offset }) => (roots[root] === undefined ? [] : [roots[root]! + offset])),
  ];
}

// ---------- Extension -------------------------------------------------------

export const ListTools = Extension.create<ListToolsOptions>({
  name: "listTools",
  // Ahead of the list extensions, so Shift-Tab and "- " / "[ ] " reach us first.
  priority: 110,

  addOptions() {
    return { sinkChecked: () => true, onOpenMenu: () => {} };
  },

  addGlobalAttributes() {
    const time = (name: string) => ({
      default: null,
      keepOnSplit: false, // the new item from Enter is new
      parseHTML: (el: HTMLElement) => {
        const n = Number(el.getAttribute(`data-${name}`));
        return Number.isFinite(n) && n > 0 ? n : null;
      },
      renderHTML: (attrs: Record<string, unknown>) => (attrs[name] ? { [`data-${name}`]: String(attrs[name]) } : {}),
    });
    return [
      { types: [...ITEM_TYPES], attributes: { created: time("created"), updated: time("updated") } },
      {
        types: [...LIST_TYPES],
        attributes: {
          sortBy: {
            default: null,
            parseHTML: (el) => {
              const v = el.getAttribute("data-sort");
              return isSortMode(v) ? v : null;
            },
            renderHTML: (attrs) => (attrs.sortBy ? { "data-sort": attrs.sortBy } : {}),
          },
          autoSort: {
            default: false,
            parseHTML: (el) => el.hasAttribute("data-sort-auto"),
            renderHTML: (attrs) => (attrs.autoSort ? { "data-sort-auto": "" } : {}),
          },
        },
      },
      {
        types: [...ITEM_TYPES],
        attributes: {
          priority: {
            default: null,
            keepOnSplit: true, // Enter after a red item makes another red item
            parseHTML: (el) => {
              const v = el.getAttribute("data-priority");
              return (PRIORITIES as readonly string[]).includes(v ?? "") ? v : null;
            },
            renderHTML: (attrs) => (attrs.priority ? { "data-priority": attrs.priority } : {}),
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setItemPriority:
        (priority, pos) =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from, pos);
          if (!item) return false;
          if (dispatch) tr.setNodeAttribute(item.pos, "priority", priority);
          return true;
        },
      setItemsPriority:
        (priority, positions) =>
        ({ tr, dispatch }) => {
          const items = positions.filter((p) => ITEM_TYPES.has(tr.doc.nodeAt(p)?.type.name ?? ""));
          if (items.length === 0) return false;
          if (dispatch) for (const p of items) tr.setNodeAttribute(p, "priority", priority);
          return true;
        },
      toggleItemPriority:
        (priority, pos) =>
        ({ tr, commands }) => {
          // Several items selected: flag them all (or, if they all have this flag, clear it).
          if (pos === undefined) {
            const items = groupAtCursor(this.editor.state) ?? [];
            if (items.length > 1) {
              const all = items.every((p) => tr.doc.nodeAt(p)!.attrs.priority === priority);
              return commands.setItemsPriority(all ? null : priority, items);
            }
          }
          const item = findItem(tr.doc, tr.selection.from, pos);
          if (!item) return false;
          return commands.setItemPriority(item.node.attrs.priority === priority ? null : priority, item.pos);
        },
      moveListItem:
        (dir, pos) =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from, pos);
          if (!item) return false;
          const [lo, hi] = groupRange(item.list, item.index, this.options.sinkChecked());
          const target = { up: item.index - 1, down: item.index + 1, top: lo, bottom: hi }[dir];
          if (target < lo || target > hi || target === item.index) return false;
          if (dispatch) {
            moveTo(tr, item, target);
            tr.scrollIntoView();
          }
          return true;
        },
      deleteListItem:
        (pos) =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from, pos);
          if (!item) return false;
          if (dispatch) {
            // A list can't be empty, so deleting its only item removes the list.
            if (item.list.childCount === 1) tr.delete(item.listPos, item.listPos + item.list.nodeSize);
            else tr.delete(item.pos, item.pos + item.node.nodeSize);
          }
          return true;
        },
      setItemKind:
        (kind, pos) =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from, pos);
          if (!item) return false;
          const to = kind === "task" ? "taskItem" : "listItem";
          if (item.node.type.name === to) return false;
          if (dispatch) convertItem(tr, item, to);
          return true;
        },
      outdentItem:
        () =>
        ({ state, dispatch, chain }) => {
          // Only a sub-item under an item of the other kind (a bullet under a checkbox, or the
          // reverse): the list extensions' own Shift-Tab would turn it into a loose paragraph.
          const item = findItem(state.doc, state.selection.from);
          if (!item) return false;
          const parent = parentItem(state.doc, item);
          if (!parent || parent.type === item.node.type) return false;
          const to = parent.type.name as "listItem" | "taskItem";
          if (!dispatch) return true;
          return chain()
            .command(({ tr: t }) => convertItem(t, findItem(t.doc, t.selection.from)!, to))
            .liftListItem(to)
            .run();
        },
      nestUnderPreviousList:
        () =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from);
          if (!item || item.index !== 0) return false;
          const prev = listAbove(tr.doc, item);
          if (!prev) return false;
          if (dispatch) {
            const sel = tr.selection;
            const anchor = sel.anchor - item.pos;
            const head = sel.head - item.pos;
            const step = tr.steps.length;
            // Take the item out (or its whole list, if it was the only item)...
            if (item.list.childCount === 1) tr.delete(item.listPos, item.listPos + item.list.nodeSize);
            else tr.delete(item.pos, item.pos + item.node.nodeSize);
            // ...and put it at the end of the item above, in that item's sub-list of its kind if
            // it ends with one. (Everything here is before what was deleted, so it hasn't moved.)
            const lastContentEnd = item.listPos - 2;
            const nested = prev.lastChild!.lastChild;
            let newPos: number;
            if (nested && nested.type === item.list.type) {
              newPos = lastContentEnd - 1;
              tr.insert(newPos, item.node);
            } else {
              tr.insert(lastContentEnd, item.list.type.create(null, item.node));
              newPos = lastContentEnd + 1;
            }
            const moves = tr.mapping.slice(step);
            const end = item.pos + item.node.nodeSize;
            recordRemap(tr, step, (p) => (p >= item.pos && p < end ? newPos + (p - item.pos) : moves.map(p, 1)));
            if (sel instanceof TextSelection) tr.setSelection(TextSelection.create(tr.doc, newPos + anchor, newPos + head));
          }
          return true;
        },
      indentItem:
        (pos) =>
        ({ state, chain, dispatch }) => {
          const item = findItem(state.doc, state.selection.from, pos);
          // Possible under an earlier sibling, or (for a first item) under the list right above.
          if (!item || (item.index === 0 && !listAbove(state.doc, item))) return false;
          // The list commands act on the selection, which a dry run (the menu asking whether
          // this is possible) can't move: answer from the check above instead.
          if (!dispatch) return true;
          const type = item.node.type.name;
          return withCursorIn(chain(), state, item)
            .first(({ commands }) => [() => commands.sinkListItem(type), () => commands.nestUnderPreviousList()])
            .run();
        },
      outdentListItem:
        (pos) =>
        ({ state, chain, dispatch }) => {
          const item = findItem(state.doc, state.selection.from, pos);
          if (!item) return false;
          if (!dispatch) return true; // any item can move left: out of its list, at worst
          const type = item.node.type.name;
          return withCursorIn(chain(), state, item)
            .first(({ commands }) => [() => commands.outdentItem(), () => commands.liftListItem(type)])
            .run();
        },
      shiftItems:
        (dir, positions) =>
        ({ state, tr, dispatch, commands }) => {
          const top = topItems(state.doc, positions);
          if (top.length === 0) return false;
          if (dir === "in") {
            const first = findItem(state.doc, 0, top[0])!;
            if (first.index === 0 && !listAbove(state.doc, first)) return false;
          }
          if (!dispatch) return true;
          const start = tr.steps.length;
          const sel = tr.selection;
          // Outward from the last one, so an item moving out doesn't adopt the ones after it.
          for (const p of dir === "in" ? top : [...top].reverse()) {
            const pos = mapThrough(tr, start, p);
            const node = pos === null ? null : tr.doc.nodeAt(pos);
            if (pos === null || !node || !ITEM_TYPES.has(node.type.name)) continue;
            commands.setTextSelection(pos + 2);
            // The shared state only catches up with the edits so far when its `tr` is read;
            // the list commands below read its doc and selection directly.
            void state.tr;
            const type = node.type.name;
            if (dir === "in") commands.sinkListItem(type) || commands.nestUnderPreviousList();
            else commands.outdentItem() || commands.liftListItem(type);
          }
          // Put back the selection the items had.
          const moves = tr.mapping.slice(start);
          try {
            if (sel instanceof TextSelection) tr.setSelection(TextSelection.create(tr.doc, moves.map(sel.anchor), moves.map(sel.head)));
          } catch {
            /* keep the cursor where the last move left it */
          }
          return true;
        },
      deleteItems:
        (positions) =>
        ({ tr, dispatch }) => {
          const top = topItems(tr.doc, positions);
          if (top.length === 0) return false;
          if (dispatch) removeItems(tr, top);
          return true;
        },
      setItemsKind:
        (kind, positions) =>
        ({ tr, dispatch }) => {
          const to = kind === "task" ? "taskItem" : "listItem";
          const todo = positions.filter((p) => {
            const n = tr.doc.nodeAt(p);
            return !!n && ITEM_TYPES.has(n.type.name) && n.type.name !== to;
          });
          if (todo.length === 0) return false;
          if (dispatch) {
            const start = tr.steps.length;
            for (const p of todo) {
              const pos = mapThrough(tr, start, p);
              const item = pos === null ? null : findItem(tr.doc, 0, pos);
              if (item) convertItem(tr, item, to);
            }
          }
          return true;
        },
      unbulletItem:
        () =>
        ({ tr, dispatch }) => {
          // The cursor at the start of an item's own line (its first paragraph).
          const depth = cursorAtLineStart(tr.selection);
          if (depth < 2) return false;
          const { $from } = tr.selection;
          if (!ITEM_TYPES.has($from.node(depth - 1).type.name) || $from.index(depth - 1) !== 0) return false;
          const item = findItem(tr.doc, 0, $from.before(depth - 1));
          if (!item) return false;
          if (!dispatch) return true;
          // The item's line, and any sub-items under it, keep their place on the page; only the
          // bullet goes. (Lifting the item out a level instead, as the lists would, makes every
          // item below it a sub-item of it.)
          const content = item.node.content;
          const end = item.pos + item.node.nodeSize;
          const step = tr.steps.length;
          let at: number;
          if (item.index > 0) {
            // A plain line at the end of the item above.
            tr.delete(item.pos, end);
            at = item.pos - 1;
            tr.insert(at, content);
          } else {
            // The first item: a plain line just above its list. Its sub-items have no item to sit
            // under there, so they join the top of the list, one level out.
            const rest = item.list.childCount > 1;
            if (rest) tr.delete(item.pos, end);
            else tr.delete(item.listPos, item.listPos + item.list.nodeSize);
            at = item.listPos;
            tr.insert(at, content);
            if (rest) joinListsAt(tr, at + content.size);
          }
          const moves = tr.mapping.slice(step);
          recordRemap(tr, step, (p) => {
            if (p === item.pos) return -1; // no longer an item
            return p > item.pos && p < end ? at + (p - item.pos - 1) : moves.map(p, 1);
          });
          tr.setSelection(TextSelection.create(tr.doc, at + 1));
          tr.scrollIntoView();
          return true;
        },
      joinLineBackward:
        () =>
        ({ tr, dispatch }) => {
          // The cursor at the start of a plain line inside an item (not the item's own line).
          const depth = cursorAtLineStart(tr.selection);
          if (depth < 2) return false;
          const { $from } = tr.selection;
          if (!ITEM_TYPES.has($from.node(depth - 1).type.name) || $from.index(depth - 1) === 0) return false;
          const line = $from.parent;
          const linePos = $from.before(depth);
          // The line above on the page: the end of the last text before this one.
          const above = Selection.findFrom(tr.doc.resolve(linePos), -1, true);
          if (!above || (line.content.size > 0 && above.$from.parent.type.spec.code)) return false;
          if (!dispatch) return true;
          const step = tr.steps.length;
          tr.delete(linePos, linePos + line.nodeSize);
          // Sub-items that were under the line now follow the ones above it: one list again.
          joinListsAt(tr, linePos);
          const at = tr.mapping.slice(step).map(above.from, -1);
          if (line.content.size) tr.insert(at, line.content);
          tr.setSelection(TextSelection.create(tr.doc, at));
          tr.scrollIntoView();
          return true;
        },
      sortList:
        (mode, pos) =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from, pos);
          if (!item) return false;
          if (dispatch) {
            const order = sortedOrder(item.list, this.options.sinkChecked(), mode);
            if (!inOrder(order)) reorderList(tr, item.listPos, order);
            tr.setNodeAttribute(item.listPos, "sortBy", mode);
          }
          return true;
        },
      reverseList:
        (pos) =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from, pos);
          if (!item || item.list.childCount < 2 || listAutoSort(item.list)) return false;
          if (dispatch) {
            const sink = this.options.sinkChecked();
            const items = children(item.list);
            const keys = items.map((c) => sortKey(c, sink));
            reorderList(
              tr,
              item.listPos,
              items.map((_, i) => i).sort((a, b) => keys[a] - keys[b] || b - a),
            );
          }
          return true;
        },
      setListAutoSort:
        (on, pos, mode) =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from, pos);
          if (!item) return false;
          if (dispatch) {
            const by = mode ?? (isSortMode(item.list.attrs.sortBy) ? item.list.attrs.sortBy : "priority");
            tr.setNodeMarkup(item.listPos, undefined, { ...item.list.attrs, autoSort: on, sortBy: by });
            if (on) {
              const order = sortedOrder(tr.doc.nodeAt(item.listPos)!, this.options.sinkChecked(), by);
              if (!inOrder(order)) reorderList(tr, item.listPos, order);
            }
          }
          return true;
        },
      nestUnderList:
        () =>
        ({ tr, dispatch }) => {
          const $from = tr.selection.$from;
          if ($from.depth !== 1 || $from.parent.type.name !== "paragraph" || !tr.selection.empty) return false;
          const index = $from.index(0);
          const list = index > 0 ? tr.doc.child(index - 1) : null;
          if (!list || !LIST_TYPES.has(list.type.name)) return false;
          const last = list.lastChild!;
          const para = $from.parent;
          const itemAttrs = last.type.name === "taskItem" ? { checked: false } : null;
          const newItem = last.type.createAndFill(itemAttrs, para);
          if (!newItem) return false;
          if (dispatch) {
            const paraPos = $from.before(1);
            const offset = $from.parentOffset;
            const lastEnd = paraPos - 1; // the end of the list's last item
            const nested = last.lastChild;
            tr.delete(paraPos, paraPos + para.nodeSize);
            let textStart: number;
            if (nested && nested.type === list.type) {
              // The last item already has a sub-list of this kind: add to the end of it.
              const at = lastEnd - 2;
              tr.insert(at, newItem);
              textStart = at + 2;
            } else {
              const at = lastEnd - 1;
              tr.insert(at, list.type.create(null, newItem));
              textStart = at + 3;
            }
            tr.setSelection(TextSelection.create(tr.doc, textStart + offset));
          }
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    const inItem = () => !!findItem(this.editor.state.doc, this.editor.state.selection.from);
    // Inside a list, these keys always belong to us (don't fall through to "select to start").
    const move = (dir: MoveDir) => () => this.editor.commands.moveListItem(dir) || inItem();
    // At the start of a list item, Backspace takes away the bullet and leaves the line where it
    // is; again, it joins the line to the one above (deletes it, if empty). Typing "- " that
    // just made a list can still be undone with it, as before.
    const backspace = () => {
      const e = this.editor;
      if (!e.isEditable || (!e.can().unbulletItem() && !e.can().joinLineBackward())) return false;
      return e.commands.undoInputRule() || e.commands.unbulletItem() || e.commands.joinLineBackward();
    };
    return {
      Backspace: backspace,
      "Mod-Backspace": backspace,
      "Mod-Alt-1": () => this.editor.commands.toggleItemPriority("red"),
      "Mod-Alt-2": () => this.editor.commands.toggleItemPriority("yellow"),
      "Mod-Alt-3": () => this.editor.commands.toggleItemPriority("green"),
      "Mod-Alt-0": () => {
        const items = groupAtCursor(this.editor.state) ?? [];
        return items.length > 1 ? this.editor.commands.setItemsPriority(null, items) : this.editor.commands.setItemPriority(null);
      },
      "Mod-Shift-ArrowUp": move("up"),
      "Mod-Shift-ArrowDown": move("down"),
      "Mod-Shift-Alt-ArrowUp": move("top"),
      "Mod-Shift-Alt-ArrowDown": move("bottom"),
      // Tab and Shift-Tab never leave the note (the browser would move focus out of it):
      // they indent or outdent the line when they can, and otherwise do nothing.
      Tab: () => {
        const e = this.editor;
        if (!e.isEditable || e.isActive("codeBlock")) return false;
        const group = groupAtCursor(e.state);
        if (group) e.commands.shiftItems("in", group);
        else if (findItem(e.state.doc, e.state.selection.from)) e.commands.indentItem();
        else e.commands.nestUnderList();
        return true;
      },
      "Shift-Tab": () => {
        const e = this.editor;
        if (!e.isEditable || e.isActive("codeBlock")) return false;
        const group = groupAtCursor(e.state);
        if (group) e.commands.shiftItems("out", group);
        else if (findItem(e.state.doc, e.state.selection.from)) e.commands.outdentListItem();
        return true;
      },
    };
  },

  addInputRules() {
    // At the start of a list item: "!!! " = red, "!! " = yellow, "! " = green.
    return [
      new InputRule({
        find: /^(!{1,3})\s$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          const d = $from.depth - 1;
          if (d < 1 || !ITEM_TYPES.has($from.node(d).type.name) || $from.index(d) !== 0) return null;
          const priority: Priority = (["green", "yellow", "red"] as const)[match[1].length - 1];
          state.tr.delete(range.from, range.to).setNodeAttribute($from.before(d), "priority", priority);
        },
      }),
      // At the start of a checkbox item, "- " makes it a bullet; at the start of a bullet,
      // "[ ] " (or "[x] ") makes it a checkbox. This is how a sub-item under a checkbox
      // becomes a bullet (and back), which the lists' own rules can't do inside an item.
      new InputRule({
        find: /^\s*([-+*]|\[( |x|X)?\])\s$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          const d = $from.depth - 1;
          if (d < 1 || !ITEM_TYPES.has($from.node(d).type.name) || $from.index(d) !== 0) return null;
          const itemNode = $from.node(d);
          const toTask = match[1].startsWith("[");
          if (toTask ? itemNode.type.name === "taskItem" : itemNode.type.name !== "taskItem") return null;
          const tr = state.tr;
          tr.delete(range.from, range.to);
          const item = findItem(tr.doc, 0, $from.before(d));
          if (!item || !convertItem(tr, item, toTask ? "taskItem" : "listItem")) return null;
          if (toTask && /x/i.test(match[2] ?? "")) {
            const now = findItem(tr.doc, tr.selection.from);
            if (now) tr.setNodeAttribute(now.pos, "checked", true);
          }
        },
      }),
    ];
  },

  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      MultiSelectPlugin(),
      // Keep lists sorted whenever a flag or checkbox changes (not on ordinary typing,
      // and not when a synced version replaces the note).
      new Plugin({
        key: new PluginKey("listSort"),
        appendTransaction: (trs, oldState, newState) => {
          if (!trs.some((t) => t.docChanged && !t.getMeta("preventUpdate"))) return null;
          if (flagSignature(oldState.doc) === flagSignature(newState.doc)) return null;
          const tr = newState.tr;
          sortAllLists(tr, opts.sinkChecked());
          return tr.docChanged ? tr : null;
        },
      }),
      // Note when each item was made and last edited (its own text, or its checkbox).
      new Plugin({
        key: stampKey,
        appendTransaction: (trs, oldState, newState) => {
          if (!trs.some((t) => t.docChanged && !t.getMeta("preventUpdate") && !t.getMeta(stampKey))) return null;
          const before = new Map<PMNode, boolean>();
          oldState.doc.descendants((node) => {
            if (ITEM_TYPES.has(node.type.name) && node.firstChild) before.set(node.firstChild, !!node.attrs.checked);
            return true;
          });
          const now = Date.now();
          const tr = newState.tr;
          newState.doc.descendants((node, pos) => {
            if (!ITEM_TYPES.has(node.type.name)) return true;
            const own = node.firstChild;
            if (own && before.has(own) && before.get(own) === !!node.attrs.checked) return true;
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, created: node.attrs.created ?? now, updated: now });
            return true;
          });
          if (!tr.docChanged) return null;
          return tr.setMeta(stampKey, true);
        },
      }),
      // Lists kept sorted: re-sort after an edit, but not the one being typed in (an item
      // jumping away mid-word would be jarring); it falls into place once the cursor leaves it.
      new Plugin({
        key: new PluginKey("listAutoSort"),
        appendTransaction: (trs, _oldState, newState) => {
          if (!trs.some((t) => (t.docChanged || t.selectionSet) && !t.getMeta("preventUpdate"))) return null;
          const head = newState.selection.head;
          const tr = newState.tr;
          sortAllLists(tr, opts.sinkChecked(), (list, pos) => {
            if (!listAutoSort(list)) return true; // only flag changes sort the others
            let inside = false;
            let p = pos + 1;
            list.forEach((item) => {
              const ownEnd = p + 1 + (item.firstChild?.nodeSize ?? 0);
              if (head > p && head < ownEnd) inside = true;
              p += item.nodeSize;
            });
            return inside;
          });
          return tr.docChanged ? tr : null;
        },
      }),
      new Plugin<DragState | null>({
        key: handleKey,
        // What's being dragged (hidden while a lifted copy follows the pointer) and the
        // siblings sliding aside to make room, as decorations (changing the editor's DOM
        // directly would make ProseMirror redraw it).
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const meta = tr.getMeta(handleKey) as { drag: DragState | null } | undefined;
            if (meta) return meta.drag;
            if (!prev) return null;
            const map = (r: DragRange) => ({ from: tr.mapping.map(r.from), to: tr.mapping.map(r.to, -1) });
            return { ranges: prev.ranges.map(map), shift: prev.shift && { ...map(prev.shift), dy: prev.shift.dy } };
          },
        },
        props: {
          decorations(state) {
            const drag = handleKey.getState(state);
            if (!drag) return null;
            const decos: Decoration[] = [];
            const mark = (range: DragRange, attrs: Record<string, string>) =>
              state.doc.nodesBetween(range.from, range.to, (node, pos) => {
                if (pos >= range.from && pos + node.nodeSize <= range.to) {
                  decos.push(Decoration.node(pos, pos + node.nodeSize, attrs));
                  return false;
                }
                return true;
              });
            for (const r of drag.ranges) mark(r, { class: "li-dragging" });
            if (drag.shift) mark(drag.shift, { class: "li-shifted", style: `transform: translateY(${drag.shift.dy}px)` });
            return DecorationSet.create(state.doc, decos);
          },
        },
        view: (view) => new HandleView(view, opts),
      }),
    ];
  },
});

// ---------- Drag handle -----------------------------------------------------

interface DragRange {
  from: number;
  to: number;
}

interface DragState {
  /** What's being dragged (several separate items, when dragging picked ones). */
  ranges: DragRange[];
  /** Siblings moved by `dy` pixels to open a gap where the drop will land. */
  shift: (DragRange & { dy: number }) | null;
}

const handleKey = new PluginKey<DragState | null>("listHandle");
const stampKey = new PluginKey("listStamp");

/**
 * What a drag moves: siblings [start, end) of `els` (top-level blocks, or the items of
 * one list), which may land before any sibling in [lo, hi] (hi = els.length: the end).
 * Layout is measured once when the drag starts, in scroll-content coordinates, so the
 * sliding siblings don't disturb hit-testing.
 */
interface DragPlan {
  kind: "item" | "block" | "multi";
  els: HTMLElement[];
  start: number;
  end: number;
  lo: number;
  hi: number;
  /** tops[k]: where sibling k starts; tops[n]: where one past the last would start. */
  tops: number[];
  mids: number[];
  /** Document position where sibling k starts (k = n: the end). */
  posAt: (k: number) => number;
  /** For items: the list they're in. */
  listPos?: number;
  listEl?: HTMLElement;
  /** For picked items ("multi"): which ones (none inside another), and where they may land. */
  picks?: number[];
  drops?: Drop[];
}

/** A place picked items may land: before child `index` of the list at `listPos`. */
interface Drop {
  listPos: number;
  index: number;
  /** In scroll-content coordinates, like DragPlan.tops. */
  y: number;
  /** Relative to the handle's container. */
  left: number;
  width: number;
}

interface DragSession {
  pointerId: number;
  startY: number;
  lastY: number;
  active: boolean;
  settling: boolean;
  slot: number | null;
  /** For picked items: where they'd land. */
  drop: Drop | null;
  lastX: number;
  plan: DragPlan | null;
  ghost: HTMLElement | null;
  /** Pointer distance below the ghost's top, unzoomed. */
  grab: number;
  frame: number;
  /** The note when the drag began: the drop only lands if it's still the same. */
  doc: PMNode;
  /** The note changed under the drag; it's being cancelled. */
  stale: boolean;
  settleTimer: number;
}

/** Zoom applied to the note while dragging something tall: scale, and the note's top in content coordinates. */
interface Zoom {
  s: number;
  top: number;
  frame: number;
}

/** How far left of an item's list its picking checkbox sits (the grip is at 22). */
const BOX_OFFSET = 42;
const CHECK =
  '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2l2.3 2.3 4.7-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const EDGE = 72; // px from the pane's top/bottom where dragging scrolls
const MAX_SPEED = 22; // px per frame at the very edge
const SETTLE_MS = 200;
const ZOOM_MS = 220;
/** Zoom out when what's dragged is taller than this share of the visible note. */
const ZOOM_WHEN = 0.5;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** What the grip is beside: a list item, or a top-level block (a heading brings its section). */
interface Target {
  kind: "item" | "block";
  el: HTMLElement;
  pos: number;
}

/**
 * One floating grip, placed beside the hovered list item or block (or the one holding
 * the cursor, which is how it shows up on touch screens). Hovering anywhere on a line,
 * including the margin to its left, brings it up. Dragging it moves the item within its
 * group, or the block (with its section) anywhere in the note; a click or tap opens the
 * menu for it.
 */
class HandleView {
  private handle = document.createElement("button");
  private line = document.createElement("div");
  /** The hover checkbox left of the grip, which starts picking several items. */
  private pick = document.createElement("button");
  /** While picking: a checkbox beside every list item, and which item each is for. */
  private boxes: HTMLButtonElement[] = [];
  private boxPos: number[] = [];
  private resize = new ResizeObserver(() => this.placeBoxes());
  private container: HTMLElement;
  /** Where pointer movement is watched: the scrolling pane, so the margin counts as hovering. */
  private area: HTMLElement;
  private hover: Target | null = null;
  private current: Target | null = null;
  private drag: DragSession | null = null;

  constructor(
    private view: EditorView,
    private opts: ListToolsOptions,
  ) {
    // Positioned against the editor's wrapper, which CSS makes `position: relative`
    // (React owns that element's class list, so it can't be set from here).
    this.container = view.dom.parentElement!;
    this.area = (view.dom.closest(".editor-scroll") as HTMLElement | null) ?? this.container;
    this.handle.type = "button";
    this.handle.className = "li-handle";
    this.handle.setAttribute("aria-label", "Drag to move, or click for options");
    this.handle.title = "Drag to move · Click for options";
    this.handle.tabIndex = -1;
    this.handle.innerHTML =
      '<svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">' +
      [3, 8, 13].map((y) => `<circle cx="2.5" cy="${y}" r="1.4"/><circle cx="7.5" cy="${y}" r="1.4"/>`).join("") +
      "</svg>";
    this.line.className = "li-drop-line";
    this.pick.type = "button";
    this.pick.className = "ms-box ms-hover";
    this.pick.tabIndex = -1;
    this.pick.setAttribute("aria-label", "Select multiple items");
    this.pick.title = "Select · then pick more items to change or drag together";
    this.pick.addEventListener("mousedown", (e) => e.preventDefault());
    this.pick.addEventListener("click", () => {
      const t = this.current;
      if (t?.kind === "item") this.view.dispatch(togglePick(this.view.state, t.pos));
    });
    this.container.append(this.handle, this.line, this.pick);
    this.resize.observe(view.dom);

    this.area.addEventListener("mousemove", this.onHover);
    this.area.addEventListener("mouseleave", this.onLeave);
    view.dom.addEventListener("contextmenu", this.onContextMenu);
    this.handle.addEventListener("mousedown", (e) => e.preventDefault()); // keep editor focus
    this.handle.addEventListener("pointerdown", this.onDown);
    this.place();
  }

  update(_view: EditorView, prev: EditorState) {
    const d = this.drag;
    if (!d) return this.place();
    // The note changed under a drag (a synced edit): the measured layout is stale, so let the
    // drag go. Not from inside this update: ProseMirror is mid-update, so dispatch afterwards.
    if (!d.active || d.settling || d.stale || prev.doc === this.view.state.doc) return;
    if (!prev.doc.eq(this.view.state.doc)) {
      d.stale = true;
      setTimeout(() => this.drag === d && this.settle(false));
    } else {
      // Replaced with identical content (a sync echo): positions still hold, but the
      // decorations hiding the original were mapped away. Put them back.
      setTimeout(() => {
        if (this.drag !== d || d.settling || !d.plan) return;
        d.doc = this.view.state.doc;
        d.slot = null;
        this.follow();
      });
    }
  }

  destroy() {
    this.cleanup(false);
    this.setZoom(1);
    this.area.removeEventListener("mousemove", this.onHover);
    this.area.removeEventListener("mouseleave", this.onLeave);
    this.view.dom.removeEventListener("contextmenu", this.onContextMenu);
    this.handle.remove();
    this.line.remove();
    this.pick.remove();
    for (const b of this.boxes) b.remove();
    this.resize.disconnect();
  }

  /** A checkbox for the picking column (reused as the list changes). */
  private newBox(): HTMLButtonElement {
    const box = document.createElement("button");
    box.type = "button";
    box.className = "ms-box";
    box.tabIndex = -1;
    box.innerHTML = CHECK;
    box.addEventListener("mousedown", (e) => e.preventDefault()); // keep the editor's cursor
    box.addEventListener("click", () => {
      const pos = this.boxPos[this.boxes.indexOf(box)];
      if (pos !== undefined) this.view.dispatch(togglePick(this.view.state, pos));
    });
    this.container.append(box);
    this.boxes.push(box);
    return box;
  }

  /** While picking, a checkbox beside every list item (left of where the grip goes). */
  private placeBoxes() {
    const { active, picks } = pickState(this.view.state);
    let n = 0;
    if (active && this.view.editable) {
      const c = this.container.getBoundingClientRect();
      this.view.state.doc.descendants((node, pos) => {
        if (!ITEM_TYPES.has(node.type.name)) return true;
        const li = this.view.nodeDOM(pos) as HTMLElement | null;
        if (!li?.parentElement) return true;
        const box = this.boxes[n] ?? this.newBox();
        this.boxPos[n++] = pos;
        const on = picks.includes(pos);
        box.style.left = `${li.parentElement.getBoundingClientRect().left - c.left - BOX_OFFSET}px`;
        box.style.top = `${li.getBoundingClientRect().top - c.top + 4}px`;
        box.style.display = "";
        box.classList.toggle("on", on);
        box.setAttribute("aria-pressed", String(on));
        box.setAttribute("aria-label", on ? "Unselect item" : "Select item");
        return true;
      });
    }
    for (let i = n; i < this.boxes.length; i++) this.boxes[i].style.display = "none";
    this.boxPos.length = n;
  }

  /** The editor's top-level block elements, from the first one that may move. */
  private blocks(): { els: HTMLElement[]; first: number } {
    return { els: Array.from(this.view.dom.children) as HTMLElement[], first: firstMovable(this.view.state.doc) };
  }

  /** The list item or block on the line at height `y` (only the height matters). */
  private targetAt(y: number): Target | null {
    const { els, first } = this.blocks();
    let block: HTMLElement | null = null;
    let index = -1;
    for (let i = first; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      if (r.top > y) break;
      if (i === els.length - 1 && y > r.bottom + 12) break;
      block = els[i];
      index = i;
    }
    if (!block) return null;
    if (block.tagName === "UL" || block.tagName === "OL") {
      // The innermost item on that line (nested items come after their parent).
      let li: HTMLElement | null = null;
      for (const el of Array.from(block.querySelectorAll("li")) as HTMLElement[]) {
        const r = el.getBoundingClientRect();
        if (r.top <= y && y < r.bottom) li = el;
      }
      if (li) {
        const pos = this.posOf(li);
        if (pos !== null) return { kind: "item", el: li, pos };
      }
      return null;
    }
    return { kind: "block", el: block, pos: posOfIndex(this.view.state.doc, index) };
  }

  private onHover = (e: MouseEvent) => {
    if (this.drag || (e.target as HTMLElement).closest?.(".li-handle, .ms-box")) return;
    const next = this.view.editable ? this.targetAt(e.clientY) : null;
    if (next?.el !== this.hover?.el) {
      this.hover = next;
      this.place();
    }
  };

  private onLeave = () => {
    this.hover = null;
    if (!this.drag) this.place();
  };

  /**
   * Right-click (or Control-click) a list item: the item menu, at the pointer.
   * Right-clicking inside selected text keeps the system menu, so Copy and
   * spelling suggestions stay one click away.
   */
  private onContextMenu = (e: MouseEvent) => {
    if (!this.view.editable) return;
    const li = (e.target as HTMLElement).closest?.("li");
    if (!li || !this.view.dom.contains(li)) return;
    const { selection } = this.view.state;
    if (!selection.empty) {
      const at = this.view.posAtCoords({ left: e.clientX, top: e.clientY });
      if (at && at.pos >= selection.from && at.pos <= selection.to) return;
    }
    const pos = this.posOf(li as HTMLElement);
    if (pos === null) return;
    e.preventDefault();
    this.opts.onOpenMenu(pos, new DOMRect(e.clientX, e.clientY, 0, 0));
  };

  /** Finds the document position of the list item rendered as `li`. */
  private posOf(li: HTMLElement): number | null {
    let found: number | null = null;
    this.view.state.doc.descendants((node, pos) => {
      if (found !== null) return false;
      if (ITEM_TYPES.has(node.type.name) && this.view.nodeDOM(pos) === li) found = pos;
      return true;
    });
    return found;
  }

  /** The item or block holding the cursor (for touch screens, where nothing hovers). */
  private cursorTarget(): Target | null {
    const { state } = this.view;
    const item = findItem(state.doc, state.selection.from);
    if (item) {
      const li = this.view.nodeDOM(item.pos) as HTMLElement | null;
      return li ? { kind: "item", el: li, pos: item.pos } : null;
    }
    const $from = state.selection.$from;
    if ($from.depth < 1 || $from.index(0) < firstMovable(state.doc)) return null;
    const pos = $from.before(1);
    const el = this.view.nodeDOM(pos) as HTMLElement | null;
    return el ? { kind: "block", el, pos } : null;
  }

  private place() {
    let target: Target | null = null;
    if (this.view.editable) {
      if (this.hover && this.hover.el.isConnected) {
        // Positions shift as the note changes: look the hovered element up again.
        const t = this.hover;
        const pos = t.kind === "item" ? this.posOf(t.el) : this.blockPos(t.el);
        if (pos !== null) target = { ...t, pos };
      }
      if (!target && this.view.hasFocus() && this.hover === null) target = this.cursorTarget();
    }
    this.current = target;
    this.placeBoxes();
    const picking = pickState(this.view.state).active;
    if (!target) {
      this.handle.classList.remove("visible");
      this.pick.classList.remove("visible");
      return;
    }
    const c = this.container.getBoundingClientRect();
    const r = target.el.getBoundingClientRect();
    // Items line up with their list's edge; blocks with the text. Centered on the first line.
    const left = target.kind === "item" ? target.el.parentElement!.getBoundingClientRect().left : r.left;
    const lineHeight = parseFloat(getComputedStyle(target.el).lineHeight) || 24;
    const top = target.kind === "item" ? r.top + 1 : r.top + Math.max(0, (Math.min(lineHeight, r.height) - 24) / 2);
    this.handle.style.left = `${left - c.left - 22}px`;
    this.handle.style.top = `${top - c.top}px`;
    this.handle.classList.add("visible");
    // Left of the grip, a checkbox to start picking (once picking, every item has one).
    const hoverPick = target.kind === "item" && !picking && this.hover !== null;
    this.pick.classList.toggle("visible", hoverPick);
    if (hoverPick) {
      this.pick.style.left = `${left - c.left - BOX_OFFSET}px`;
      this.pick.style.top = `${r.top - c.top + 4}px`;
    }
  }

  /** The position of a top-level block element, or null if it's gone. */
  private blockPos(el: HTMLElement): number | null {
    const i = Array.prototype.indexOf.call(this.view.dom.children, el) as number;
    if (i < firstMovable(this.view.state.doc) || i >= this.view.state.doc.childCount) return null;
    return posOfIndex(this.view.state.doc, i);
  }

  private onDown = (e: PointerEvent) => {
    if (!this.current || e.button !== 0) return;
    e.preventDefault();
    // Still gliding into place from the last drop: land it now, so this press isn't lost.
    if (this.drag?.settling) {
      window.clearTimeout(this.drag.settleTimer);
      const d = this.drag;
      this.finish(d.plan?.kind === "multi" ? (d.drop ? 0 : null) : d.slot !== d.plan?.start ? d.slot : null, false);
    } else if (this.drag) {
      this.cleanup();
    }
    if (!this.current) return;
    this.stopZoom();
    try {
      this.handle.setPointerCapture(e.pointerId);
    } catch {
      // Not essential: the window listeners below see the pointer wherever it goes.
    }
    this.drag = {
      pointerId: e.pointerId,
      startY: e.clientY,
      lastY: e.clientY,
      lastX: e.clientX,
      active: false,
      settling: false,
      slot: null,
      drop: null,
      plan: null,
      ghost: null,
      grab: 0,
      frame: 0,
      doc: this.view.state.doc,
      stale: false,
      settleTimer: 0,
    };
    // On the window, not the handle: a release anywhere (even if pointer capture is lost,
    // or outside the window) must end the drag.
    window.addEventListener("pointermove", this.onMove, true);
    window.addEventListener("pointerup", this.onUp, true);
    window.addEventListener("pointercancel", this.onCancel, true);
    window.addEventListener("blur", this.onCancel);
    window.addEventListener("keydown", this.onKey, true);
  };

  /** Vertical position in the scroll pane's content, which doesn't change as it scrolls. */
  private contentY(clientY: number) {
    return clientY - this.area.getBoundingClientRect().top + this.area.scrollTop;
  }

  /** Measures siblings and the range being dragged. */
  private measure(
    kind: DragPlan["kind"],
    els: HTMLElement[],
    start: number,
    end: number,
    lo: number,
    hi: number,
    posAt: (k: number) => number,
    extra: Partial<DragPlan> = {},
  ): DragPlan {
    const rects = els.map((el) => el.getBoundingClientRect());
    const tops = rects.map((r) => this.contentY(r.top));
    const bottoms = rects.map((r) => this.contentY(r.bottom));
    const n = els.length;
    // One past the last: its bottom plus the usual gap between blocks.
    const gap = end < n ? tops[end] - bottoms[end - 1] : 0;
    tops.push(bottoms[n - 1] + Math.max(0, gap));
    const mids = rects.map((_, k) => (tops[k] + bottoms[k]) / 2);
    return { kind, els, start, end, lo, hi, tops, mids, posAt, ...extra };
  }

  /**
   * What the grip's drag will move. If the selection covers several lines and the grip
   * is on one of them, all of them move together.
   */
  private makePlan(): DragPlan | null {
    const cur = this.current;
    if (!cur) return null;
    const { state } = this.view;
    const doc = state.doc;
    const sel = state.selection;
    const first = firstMovable(doc);
    const els = Array.from(this.view.dom.children) as HTMLElement[];
    if (els.length !== doc.childCount) return null;
    const blockPos = (k: number) => posOfIndex(doc, k);

    // Grabbing one of several picked items: they all go, and land together.
    const picked = pickState(state);
    if (cur.kind === "item" && picked.active && picked.picks.includes(cur.pos)) {
      const top = topItems(doc, picked.picks);
      if (top.length > 1) return this.multiPlan(top);
    }

    // A selection across top-level blocks: move those blocks (headings bring their sections).
    if (!sel.empty) {
      const fi = Math.max(sel.$from.index(0), first);
      // A selection ending right at the start of a block doesn't include it.
      const toIdx = sel.$to.depth > 0 && sel.$to.pos === sel.$to.start(1) ? sel.$to.index(0) - 1 : sel.$to.index(0);
      const ti = Math.min(toIdx, doc.childCount - 1);
      const cursorIdx = cur.kind === "block" ? indexAtPos(doc, cur.pos) : doc.resolve(cur.pos).index(0);
      if (ti > fi && cursorIdx >= fi && cursorIdx <= ti) {
        let end = ti + 1;
        for (let k = fi; k <= ti; k++) end = Math.max(end, blockSpan(doc, k)[1]);
        return this.measure("block", els, fi, end, first, els.length, blockPos);
      }
    }

    if (cur.kind === "item") {
      const item = findItem(doc, 0, cur.pos);
      if (!item) return null;
      const listEl = this.view.nodeDOM(item.listPos) as HTMLElement | null;
      if (!listEl) return null;
      const lis = Array.from(listEl.children).filter((n) => n.tagName === "LI") as HTMLElement[];
      if (lis.length !== item.list.childCount) return null;
      const [lo, hi] = groupRange(item.list, item.index, this.opts.sinkChecked());
      const itemPos = (k: number) => {
        let p = item.listPos + 1;
        for (let i = 0; i < k; i++) p += item.list.child(i).nodeSize;
        return p;
      };
      let start = item.index;
      let end = item.index + 1;
      // Several items of this list selected (all in the grabbed one's flag group): move them all.
      const listEnd = item.listPos + item.list.nodeSize;
      if (!sel.empty && sel.from > item.listPos && sel.to < listEnd) {
        let fi = -1;
        let ti = -1;
        for (let k = 0; k < item.list.childCount; k++) {
          const a = itemPos(k);
          const b = a + item.list.child(k).nodeSize;
          if (sel.from < b && sel.to > a) {
            if (fi < 0) fi = k;
            ti = k;
          }
        }
        if (ti > fi && fi >= lo && ti <= hi && item.index >= fi && item.index <= ti) {
          start = fi;
          end = ti + 1;
        }
      }
      return this.measure("item", lis, start, end, lo, hi + 1, itemPos, { listPos: item.listPos, listEl });
    }

    const index = indexAtPos(doc, cur.pos);
    if (index < 0) return null;
    const [start, end] = blockSpan(doc, index);
    return this.measure("block", els, start, end, first, els.length, blockPos);
  }

  private zoom: Zoom = { s: 1, top: 0, frame: 0 };

  /** Scroll-content y → the note's own (unzoomed) layout y, and back. */
  private toLayout(y: number) {
    const z = this.zoom;
    return z.top + (y - z.top) / z.s;
  }
  private toVisual(y: number) {
    const z = this.zoom;
    return z.top + (y - z.top) * z.s;
  }

  /** Shrinks the note from its top center; a negative margin shrinks the scroll range to match. */
  private setZoom(s: number) {
    this.zoom.s = s;
    const st = this.container.style;
    if (s === 1) {
      st.transform = st.transformOrigin = st.marginBottom = "";
    } else {
      st.transform = `scale(${s})`;
      st.transformOrigin = "50% 0";
      st.marginBottom = `${-(1 - s) * this.container.offsetHeight}px`;
    }
    this.drag?.ghost?.style.setProperty("--z", String(s));
  }

  private stopZoom() {
    cancelAnimationFrame(this.zoom.frame);
    this.zoom.frame = 0;
  }

  /**
   * Animates the zoom to `target`, keeping the note's layout point `anchorY` at `clientY`
   * on screen, so what's under the pointer (or the block just dropped) stays put.
   */
  private animateZoom(target: number, anchorY: number, clientY: number) {
    this.stopZoom();
    const from = this.zoom.s;
    if (from === target) return;
    const start = performance.now();
    const duration = reducedMotion() ? 0 : ZOOM_MS;
    const step = (now: number) => {
      const t = duration ? Math.min(1, (now - start) / duration) : 1;
      const eased = 1 - Math.pow(1 - t, 3);
      this.setZoom(t === 1 ? target : from + (target - from) * eased);
      const areaTop = this.area.getBoundingClientRect().top;
      this.area.scrollTop = this.toVisual(anchorY) - (clientY - areaTop);
      this.follow();
      this.zoom.frame = t < 1 ? requestAnimationFrame(step) : 0;
    };
    this.zoom.frame = requestAnimationFrame(step);
  }

  /** Dragging picked items: they may land in any gap between list items not inside one of them. */
  private multiPlan(top: number[]): DragPlan | null {
    const { doc } = this.view.state;
    const els = top.map((p) => this.view.nodeDOM(p) as HTMLElement | null);
    if (els.some((el) => !el)) return null;
    const set = new Set(top);
    const c = this.container.getBoundingClientRect();
    const drops: Drop[] = [];
    doc.descendants((node, pos) => {
      if (set.has(pos)) return false;
      if (!LIST_TYPES.has(node.type.name)) return true;
      const listEl = this.view.nodeDOM(pos) as HTMLElement | null;
      if (!listEl) return true;
      const lis = Array.from(listEl.children).filter((n) => n.tagName === "LI") as HTMLElement[];
      if (lis.length !== node.childCount) return true;
      // A list whose items are all picked goes away: nothing can land in it.
      let p = pos + 1;
      let staying = false;
      node.forEach((child) => {
        if (!set.has(p)) staying = true;
        p += child.nodeSize;
      });
      if (!staying) return true;
      const lr = listEl.getBoundingClientRect();
      for (let j = 0; j <= lis.length; j++) {
        const y = j < lis.length ? lis[j].getBoundingClientRect().top : lis[lis.length - 1].getBoundingClientRect().bottom;
        drops.push({ listPos: pos, index: j, y: this.contentY(y), left: lr.left - c.left, width: lr.width });
      }
      return true;
    });
    if (drops.length === 0) return null;
    const tops = els.map((el) => this.contentY(el!.getBoundingClientRect().top));
    return {
      kind: "multi",
      els: els as HTMLElement[],
      start: 0,
      end: els.length,
      lo: 0,
      hi: 0,
      tops,
      mids: [],
      posAt: () => 0,
      picks: top,
      drops,
    };
  }

  /** A lifted copy of what's being dragged, which follows the pointer. */
  private makeGhost(plan: DragPlan, clientY: number) {
    // Outside the note (which may be zoomed), in a host carrying the note's classes so the
    // copy is styled like the original.
    const host = document.createElement("div");
    host.className = this.container.className + " drag-ghost-host";
    host.classList.remove("live"); // no check-off animations replaying in the copy
    const ghost = document.createElement("div");
    ghost.className = "drag-ghost";
    const inner = document.createElement("div");
    inner.className = this.view.dom.className + " drag-ghost-inner";
    let holder: HTMLElement = inner;
    const listEl = plan.kind === "multi" ? plan.els[0].parentElement! : plan.listEl;
    if (plan.kind !== "block" && listEl) {
      holder = listEl.cloneNode(false) as HTMLElement;
      holder.classList.remove("li-shifted", "li-dragging");
      holder.removeAttribute("style");
      inner.append(holder);
    }
    for (let k = plan.start; k < plan.end; k++) {
      const clone = plan.els[k].cloneNode(true) as HTMLElement;
      clone.classList.remove("li-dragging", "li-shifted", "ms-picked");
      clone.style.transform = "";
      holder.append(clone);
    }
    ghost.append(inner);
    host.append(ghost);

    const firstRect = plan.els[plan.start].getBoundingClientRect();
    const box = (plan.kind === "block" ? this.view.dom : listEl!).getBoundingClientRect();
    const note = this.container.getBoundingClientRect();
    const PAD_X = 12;
    const left = box.left - PAD_X;
    ghost.style.left = `${left}px`;
    ghost.style.width = `${box.width + PAD_X * 2}px`;
    ghost.style.padding = `${this.padY}px ${PAD_X}px`;
    // Zoom shrinks the note toward its center line, so the copy shrinks about the same line.
    ghost.style.transformOrigin = `${note.left + note.width / 2 - left}px 0`;
    // Picked items come from all over: the copy starts at the pointer.
    const top = (plan.kind === "multi" ? clientY - 14 : firstRect.top) - this.padY;
    ghost.style.top = `${top}px`;
    document.body.append(host);
    // Lift on the next frame, so the scale-up and shadow animate.
    requestAnimationFrame(() => ghost.classList.add("lifted"));
    return { ghost, grab: clientY - top };
  }

  private padY = 6;

  private onMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId || d.settling || d.stale) return;
    d.lastY = e.clientY;
    d.lastX = e.clientX;
    if (!d.active) {
      if (Math.abs(e.clientY - d.startY) < 4) return;
      const plan = this.makePlan();
      if (!plan) return;
      d.active = true;
      d.plan = plan;
      this.zoom.top = this.contentY(this.container.getBoundingClientRect().top);
      const { ghost, grab } = this.makeGhost(plan, d.startY);
      d.ghost = ghost;
      d.grab = grab;
      document.body.classList.add("list-dragging");
      this.handle.classList.add("dragging");
      this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: { ranges: this.ranges(plan), shift: null } }));
      // Something taller than half the visible note: zoom out to see where it can go.
      const r = this.area.getBoundingClientRect();
      const visible = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
      const height =
        plan.kind === "multi"
          ? plan.els.reduce((h, el) => h + el.getBoundingClientRect().height, 0)
          : plan.tops[plan.end] - plan.tops[plan.start];
      if (height > visible * ZOOM_WHEN) {
        const target = Math.max(0.5, Math.min(0.85, (visible * 0.5) / height));
        ghost.style.maxHeight = `${(window.innerHeight * 0.6) / target}px`;
        this.animateZoom(target, this.toLayout(this.contentY(e.clientY)), e.clientY);
      } else if (height > window.innerHeight * 0.45) {
        ghost.classList.add("tall");
      }
      d.frame = requestAnimationFrame(this.tick);
    }
    this.follow();
  };

  /** Moves the lifted copy to the pointer and works out where it would land. */
  private follow() {
    const d = this.drag;
    if (!d?.active || !d.plan || !d.ghost || d.settling || d.stale) return;
    d.ghost.style.top = `${d.lastY - d.grab * this.zoom.s}px`;
    const p = d.plan;
    const y = this.toLayout(this.contentY(d.lastY));
    if (p.kind === "multi") return this.followMulti(d, y);
    let slot = p.els.length;
    for (let k = 0; k < p.els.length; k++) {
      if (y < p.mids[k]) {
        slot = k;
        break;
      }
    }
    slot = Math.max(p.lo, Math.min(p.hi, slot));
    // Anywhere within the dragged range itself means "stay put".
    if (slot >= p.start && slot <= p.end) slot = p.start;
    if (slot === d.slot) return;
    d.slot = slot;
    const height = p.tops[p.end] - p.tops[p.start];
    let shift: DragState["shift"] = null;
    if (slot > p.end) shift = { from: p.posAt(p.end), to: p.posAt(slot), dy: -height };
    else if (slot < p.start) shift = { from: p.posAt(slot), to: p.posAt(p.start), dy: height };
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: { ranges: this.ranges(p), shift } }));
  }

  /** What the drag hides in place: the dragged range, or each picked item. */
  private ranges(p: DragPlan): DragRange[] {
    if (p.kind !== "multi") return [{ from: p.posAt(p.start), to: p.posAt(p.end) }];
    const doc = this.view.state.doc;
    return p.picks!.map((q) => ({ from: q, to: q + doc.nodeAt(q)!.nodeSize }));
  }

  /**
   * Picked items land in the closest gap between list items, at any level; where gaps
   * at different levels meet (the end of a sub-list), the pointer's left-right position
   * picks the level. A line shows where they'll go.
   */
  private followMulti(d: DragSession, y: number) {
    const p = d.plan!;
    const drops = p.drops!;
    if (drops.length === 0) return;
    if (d.slot === null) {
      // Starting, or the picked items' hiding was mapped away (see update): hide them again.
      d.slot = -1;
      this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: { ranges: this.ranges(p), shift: null } }));
    }
    // In the note's own (unzoomed) layout, like the measured drops.
    const x = (d.lastX - this.container.getBoundingClientRect().left) / this.zoom.s;
    const min = Math.min(...drops.map((b) => Math.abs(b.y - y)));
    let best = drops[0];
    let bestX = Infinity;
    for (const b of drops) {
      if (Math.abs(b.y - y) > min + 8) continue;
      const dx = Math.abs(x - (b.left + 8));
      if (dx < bestX) {
        best = b;
        bestX = dx;
      }
    }
    d.drop = best;
    this.line.style.top = `${best.y - this.zoom.top - 1}px`;
    this.line.style.left = `${best.left}px`;
    this.line.style.width = `${best.width}px`;
    this.line.classList.add("visible");
  }

  /** Every frame while dragging: scroll when the pointer is near the pane's top or bottom. */
  private tick = () => {
    const d = this.drag;
    if (!d?.active || d.settling) return;
    const r = this.area.getBoundingClientRect();
    const top = Math.max(r.top, 0);
    const bottom = Math.min(r.bottom, window.innerHeight);
    let v = 0;
    if (d.lastY < top + EDGE) v = -Math.min(1, (top + EDGE - d.lastY) / EDGE);
    else if (d.lastY > bottom - EDGE) v = Math.min(1, (d.lastY - (bottom - EDGE)) / EDGE);
    if (v && !this.zoom.frame) {
      const before = this.area.scrollTop;
      // Ease in, so it starts gently and speeds up toward the edge.
      this.area.scrollTop += Math.sign(v) * Math.max(1, v * v * MAX_SPEED);
      if (this.area.scrollTop !== before) this.follow();
    }
    d.frame = requestAnimationFrame(this.tick);
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.drag?.active || this.drag.settling) return;
    e.preventDefault();
    e.stopPropagation();
    this.settle(false);
  };

  private onCancel = (e: Event) => {
    const d = this.drag;
    if (!d || (e instanceof PointerEvent && e.pointerId !== d.pointerId)) return;
    if (d.active) {
      if (!d.settling) this.settle(false);
    } else {
      this.cleanup();
    }
  };

  private onUp = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId || d.settling) return;
    if (d.active) {
      d.lastY = e.clientY;
      d.lastX = e.clientX;
      this.follow();
      const moved = d.plan?.kind === "multi" ? d.drop !== null : d.slot !== null && d.slot !== d.plan?.start;
      this.settle(!d.stale && moved);
    } else {
      const current = this.current;
      this.cleanup();
      if (current) this.opts.onOpenMenu(current.pos, this.handle.getBoundingClientRect());
    }
  };

  /** Glides the lifted copy into its gap (or back home), then makes the move. */
  private settle(commit: boolean) {
    const d = this.drag;
    if (!d?.active || !d.plan || !d.ghost || d.settling) return this.cleanup();
    d.settling = true;
    cancelAnimationFrame(d.frame);
    const p = d.plan;
    if (p.kind === "multi") {
      // Into the gap the line marks, or back to where the first of them was.
      this.line.classList.remove("visible");
      if (!commit) d.drop = null;
      const landing = d.drop ? d.drop.y : p.tops[0];
      const clientTop = this.toVisual(landing) - this.area.scrollTop + this.area.getBoundingClientRect().top;
      d.ghost.classList.remove("lifted");
      d.ghost.classList.add("settling");
      d.ghost.style.top = `${clientTop - this.padY * this.zoom.s}px`;
      d.settleTimer = window.setTimeout(() => this.finish(d.drop ? 0 : null), reducedMotion() ? 0 : SETTLE_MS);
      return;
    }
    const slot = commit ? d.slot! : p.start;
    if (!commit && d.slot !== p.start && !d.stale) {
      // Siblings slide back as the copy returns.
      this.view.dispatch(
        this.view.state.tr.setMeta(handleKey, { drag: { ranges: this.ranges(p), shift: null } }),
      );
    }
    const landing = slot > p.end ? p.tops[p.start] + p.tops[slot] - p.tops[p.end] : slot < p.start ? p.tops[slot] : p.tops[p.start];
    const areaTop = this.area.getBoundingClientRect().top;
    const clientTop = this.toVisual(landing) - this.area.scrollTop + areaTop;
    d.ghost.classList.remove("lifted");
    d.ghost.classList.add("settling");
    d.ghost.style.top = `${clientTop - this.padY * this.zoom.s}px`;
    d.settleTimer = window.setTimeout(() => this.finish(commit ? slot : null), reducedMotion() ? 0 : SETTLE_MS);
  }

  /** Makes the move (if the note is still as it was when the drag began) and ends the drag. */
  private finish(slot: number | null, unzoom = true) {
    const d = this.drag;
    if (!d) return;
    const p = d.plan;
    // Where the dropped block will sit, to keep it in place on screen while zooming back in.
    let anchor: { y: number; clientY: number } | null = null;
    try {
      // Drop the slide animation first, so the gap doesn't animate shut once the move lands.
      document.body.classList.remove("list-dragging");
      const tr = this.view.state.tr.setMeta(handleKey, { drag: null });
      if (p && slot !== null && !d.stale && this.view.state.doc.eq(d.doc)) {
        if (p.kind === "multi") {
          const picks = moveItemsTo(tr, pickState(this.view.state).picks, d.drop!.listPos, d.drop!.index, this.opts.sinkChecked());
          if (picks) setPicks(tr, true, picks);
        } else if (p.kind === "item") {
          const list = tr.doc.nodeAt(p.listPos!);
          if (list) {
            const order = children(list).map((_, i) => i);
            const moving = order.splice(p.start, p.end - p.start);
            order.splice(slot > p.end ? slot - moving.length : slot, 0, ...moving);
            reorderList(tr, p.listPos!, order);
          }
        } else {
          moveSpan(tr, p.start, p.end, slot);
        }
      }
      if (p && this.zoom.s !== 1) {
        const s = slot ?? p.start;
        const y =
          p.kind === "multi"
            ? slot !== null && d.drop
              ? d.drop.y
              : p.tops[0]
            : s > p.end
              ? p.tops[p.start] + p.tops[s] - p.tops[p.end]
              : s < p.start
                ? p.tops[s]
                : p.tops[p.start];
        anchor = { y, clientY: this.toVisual(y) - this.area.scrollTop + this.area.getBoundingClientRect().top };
      }
      this.view.dispatch(tr);
    } catch (err) {
      console.error("Drag drop failed", err);
    } finally {
      // Whatever happened, never leave the lifted copy (or hidden blocks) behind.
      this.cleanup();
      if (this.zoom.s !== 1) {
        if (anchor && unzoom) this.animateZoom(1, anchor.y, anchor.clientY);
        else this.setZoom(1);
      }
    }
  }

  /** Ends any drag at once, without animating. */
  private cleanup = (dispatch = true) => {
    const d = this.drag;
    this.drag = null;
    if (d) {
      cancelAnimationFrame(d.frame);
      window.clearTimeout(d.settleTimer);
      d.ghost?.parentElement?.remove();
      try {
        this.handle.releasePointerCapture(d.pointerId);
      } catch {
        // Already released.
      }
    }
    // Any copy left by an earlier failure goes too.
    document.querySelectorAll(".drag-ghost-host").forEach((el) => el.remove());
    window.removeEventListener("pointermove", this.onMove, true);
    window.removeEventListener("pointerup", this.onUp, true);
    window.removeEventListener("pointercancel", this.onCancel, true);
    window.removeEventListener("blur", this.onCancel);
    window.removeEventListener("keydown", this.onKey, true);
    this.line.classList.remove("visible");
    this.handle.classList.remove("dragging");
    document.body.classList.remove("list-dragging");
    if (dispatch && handleKey.getState(this.view.state) != null) {
      this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: null }));
    }
    if (dispatch) this.place();
  };
}

/** Exposed for the format bar: the flag of the item holding the cursor. */
export function currentItemPriority(state: EditorState): Priority | null | undefined {
  const item = findItem(state.doc, state.selection.from);
  return item ? ((item.node.attrs.priority as Priority | null) ?? null) : undefined;
}
