/**
 * List tools for bulleted, numbered and checklist lists (docs/ux-plan.md §6.3):
 *  - Flags: red / yellow / green on any item (data-priority on the <li>). Each note decides how its lists keep
 *    order (docs/settings-plan.md): flagged items to the top (red, then yellow, then green), checked items to
 *    the bottom, and an order within those groups; your defaults in Settings stand in for what it doesn't say.
 *    A sort moves only the items that have to move, and plays as an animation (listMotion.ts).
 *  - Commands that act on every item the selection touches (flag, move, delete), Turn Into, and Check All,
 *    Uncheck All and Delete Checked Items for a checklist. Their keys are in commands/editor.ts.
 *  - Typing "- ", "1. " or "[ ] " in a one-item list turns it into that kind; pasting lines into a list makes
 *    an item of each, and pasting Markdown elsewhere makes rich text; ⌘-click on a checkbox toggles them all.
 *  - The checked items at the bottom of a checklist can fold into one "7 completed" row (per device).
 *  - Sorting a list once (A–Z, recently edited, newest…) or keeping it sorted its own way, whatever its note
 *    does. Items carry when they were made and last edited (data-created / data-updated, ms since 1970); a
 *    list kept sorted its own way carries data-sort and data-sort-auto.
 *  - Select Multiple (multiSelect.ts): commands that act on several items wherever they are (flag, nest,
 *    move out, change kind, delete, move elsewhere), for the picked items or the items a selection touches.
 * The drag handle and the touch gestures are in listHandle.ts.
 */
import { Extension, InputRule } from "@tiptap/react";
import { Fragment, Slice, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { canJoin } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  PRIORITIES,
  PRIORITY_EMOJI,
  PRIORITY_RANK,
  isIsoDay,
  isListSort,
  itemGroup,
  markdownToHtml,
  rulesForList,
  sortedIndices,
  type ListRules,
  type ListSort,
  type Priority,
} from "@quill/shared";
import { ListMotion, HOLD, SLIDE } from "./listMotion";
import { HandleView } from "./listHandle";
import { MultiSelectPlugin, mapThrough, pickState, recordRemap, topItems } from "./multiSelect";
import { haptic } from "./haptics";
import { isMac } from "./platform";

export type { Priority };
export type MoveDir = "up" | "down" | "top" | "bottom";
export type ListKind = "bullets" | "numbered" | "checklist" | "plain";

export const ITEM_TYPES = new Set(["listItem", "taskItem"]);
export const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
export const RANK: Record<string, number> = PRIORITY_RANK;

/**
 * Ways to sort a list. "priority": flagged items on top (in this list, whatever its note says); the others
 * order the items within their groups (flagged and checked items, where the note keeps them apart).
 */
export type SortMode = ListSort;
/** The ways to sort a list once. Keep Sorted also offers "manual" (KEEP_SORTED_MODES). */
export const SORT_MODES: { mode: SortMode; label: string }[] = [
  { mode: "priority", label: "Priority" },
  { mode: "alpha", label: "A → Z" },
  { mode: "alpha-desc", label: "Z → A" },
  { mode: "edited", label: "Recently Edited" },
  { mode: "edited-old", label: "Least Recently Edited" },
  { mode: "newest", label: "Newest First" },
  { mode: "oldest", label: "Oldest First" },
];
/** What a list can keep to of its own: its own order, Manually among them (in a note that sorts its lists). */
export const KEEP_SORTED_MODES: { mode: SortMode; label: string }[] = [{ mode: "manual", label: "Manually" }, ...SORT_MODES];
const isSortMode = isListSort;
export const LIST_KINDS: ListKind[] = ["bullets", "numbered", "checklist", "plain"];
export const LIST_KIND_NAMES: Record<ListKind, string> = {
  bullets: "Bulleted List",
  numbered: "Numbered List",
  checklist: "Checklist",
  plain: "Plain Text",
};
const KIND_TYPES: Record<Exclude<ListKind, "plain">, string> = { bullets: "bulletList", numbered: "orderedList", checklist: "taskList" };

/** Marks a transaction that brings in someone else's version of the note: lists aren't re-sorted for it. */
export const REMOTE = "quill:remote";

export interface ListToolsOptions {
  /** How this note's lists keep their order: its own rules, then your defaults (read on every change). */
  rules: () => ListRules;
  /** The item handle was clicked/tapped: show the item menu for the item at `pos`. */
  onOpenMenu: (pos: number, anchor: DOMRect) => void;
  /** The note being edited: which checklists are folded is remembered per note, on this device. */
  noteId: string | null;
  /** Return in a flagged item gives the new item the same flag (Settings ▸ Lists ▸ New Items Keep the Flag). */
  carryFlags: () => boolean;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    listTools: {
      /** Flag (or with null, unflag) the item at `pos`, or every item the selection touches. */
      setItemPriority: (priority: Priority | null, pos?: number) => ReturnType;
      /** Same, but when they all have that flag already, it clears it. */
      toggleItemPriority: (priority: Priority, pos?: number) => ReturnType;
      /** Gives the checklist item at `pos` (or the selected ones) a due date, YYYY-MM-DD, or with null takes it away. */
      setItemDue: (due: string | null, pos?: number) => ReturnType;
      /** Moves the item at `pos`, or the selected items, within their group (flagged/unflagged/checked items stay grouped). */
      moveListItem: (dir: MoveDir, pos?: number) => ReturnType;
      /** Deletes the item at `pos`, or every selected item. */
      deleteListItem: (pos?: number) => ReturnType;
      /** Turns the list (the one holding `pos` or the cursor; with several items selected, just those) into another kind. */
      turnListInto: (kind: ListKind, pos?: number) => ReturnType;
      /** Checks (or unchecks) every item of the checklist holding `pos` or the cursor. */
      setChecklistChecked: (checked: boolean, pos?: number) => ReturnType;
      /** Deletes the checked items of the checklist holding `pos` or the cursor. */
      deleteCheckedItems: (pos?: number) => ReturnType;
      /** Folds the checked items at the bottom of the checklist into one row, or unfolds them. */
      toggleCompletedFold: (pos?: number) => ReturnType;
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
      /** Flags (or with null, unflags) every list item starting at `positions`. */
      setItemsPriority: (priority: Priority | null, positions: number[]) => ReturnType;
      /**
       * Tab / Shift-Tab for several items at once (sub-items of one of them go along with it):
       * all nest under the item above, or all move out a level. Nothing nests if the first can't.
       */
      shiftItems: (dir: "in" | "out", positions: number[]) => ReturnType;
      /** Deletes every list item starting at `positions`, with their sub-items. */
      deleteItems: (positions: number[]) => ReturnType;
      /** Makes every list item at `positions` a bullet or a checkbox. */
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
      /** Reverse the order of the list holding the item at `pos` (within its flagged and checked groups). */
      reverseList: (pos: number) => ReturnType;
      /**
       * Keep (or stop keeping) the list holding the item at `pos` sorted its own way, by `mode` (default: its
       * last one). Not kept: it follows its note.
       */
      setListAutoSort: (on: boolean, pos: number, mode?: SortMode) => ReturnType;
      /**
       * Puts back the order the note's lists had before its rules last changed (Undo of Flagged Items on
       * Top and the like). False if anything changed since.
       */
      undoListRulesSort: () => ReturnType;
    };
  }
}

// ---------- Finding items ---------------------------------------------------

export interface ItemRef {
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

/** The item at `pos`; otherwise every item whose own first line the selection touches (not their parents). */
export function selectedItems(state: EditorState, pos?: number): ItemRef[] {
  if (pos !== undefined) {
    const item = findItem(state.doc, 0, pos);
    return item ? [item] : [];
  }
  const { from, to, empty } = state.selection;
  const out: ItemRef[] = [];
  // The cursor in one of several picked items: all of them.
  const picked = empty ? pickedAtCursor(state) : null;
  if (picked) return picked.map((p) => findItem(state.doc, 0, p)!).filter(Boolean);
  if (!empty) {
    state.doc.nodesBetween(from, to, (node, p) => {
      if (!ITEM_TYPES.has(node.type.name) || !node.firstChild) return true;
      const start = p + 1;
      if (start + node.firstChild.nodeSize > from && start < to) out.push(findItem(state.doc, 0, p)!);
      return true;
    });
  }
  if (!out.length) {
    const item = findItem(state.doc, from);
    if (item) out.push(item);
  }
  return out;
}

/** The picked items, when there are several and the cursor is in one of them (multiSelect.ts). */
function pickedAtCursor(state: EditorState): number[] | null {
  const { active, picks } = pickState(state);
  if (!active || picks.length < 2) return null;
  const here = findItem(state.doc, state.selection.from);
  return here && picks.includes(here.pos) ? picks : null;
}

/**
 * The items a keyboard command acts on together, if more than one: those a text selection
 * reaches, or the picked items when the cursor is in one of them. Null otherwise.
 */
export function groupAtCursor(state: EditorState): number[] | null {
  const items = selectedItems(state).map((i) => i.pos);
  return items.length > 1 ? items : null;
}

/** A run of sibling items: `from` to `to` (inclusive) of the list at `listPos`. */
export interface Block {
  listPos: number;
  list: PMNode;
  from: number;
  to: number;
}

/** The item at `pos`; otherwise the run of items the selection covers, in the innermost list holding both its ends. */
export function selectedBlock(state: EditorState, pos?: number): Block | null {
  if (pos !== undefined) {
    const item = findItem(state.doc, 0, pos);
    return item && { listPos: item.listPos, list: item.list, from: item.index, to: item.index };
  }
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (n) => LIST_TYPES.has(n.type.name));
  if (!range) return null;
  return { listPos: range.$from.before(range.depth), list: range.parent, from: range.startIndex, to: range.endIndex - 1 };
}

/** The whole list holding `pos` or the cursor; with several items selected, just those. */
function turnIntoBlock(state: EditorState, pos?: number): Block | null {
  const b = selectedBlock(state, pos);
  if (!b) return null;
  return b.from === b.to ? { ...b, from: 0, to: b.list.childCount - 1 } : b;
}

export function listKindOf(list: PMNode): ListKind | undefined {
  return (Object.keys(KIND_TYPES) as (keyof typeof KIND_TYPES)[]).find((k) => KIND_TYPES[k] === list.type.name);
}

/** The outermost checklist holding `pos` (an item's position) or the cursor. */
export function checklistAt(state: EditorState, pos?: number): { pos: number; node: PMNode } | null {
  const $p = state.doc.resolve(pos !== undefined ? Math.min(pos + 1, state.doc.content.size) : state.selection.from);
  let found: { pos: number; node: PMNode } | null = null;
  for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === "taskList") found = { pos: $p.before(d), node: $p.node(d) };
  return found;
}

/** How many items the checklist has (at every level), and how many are checked. */
export function checklistCounts(list: PMNode): { done: number; total: number } {
  let done = 0;
  let total = 0;
  list.descendants((n) => {
    if (n.type.name === "taskItem") {
      total++;
      if (n.attrs.checked) done++;
    }
    return true;
  });
  return { done, total };
}

/** Exposed for the format bar: the flag of the item holding the cursor. */
export function currentItemPriority(state: EditorState): Priority | null | undefined {
  const item = findItem(state.doc, state.selection.from);
  return item ? ((item.node.attrs.priority as Priority | null) ?? null) : undefined;
}

// ---------- Sorting and moving ----------------------------------------------

/** Sort key: its group, by the list's rules (flagged first if they say so, checked last if they say so). */
export function sortKey(node: PMNode, rules: ListRules): number {
  return itemGroup({ priority: node.attrs.priority as string | null, checked: !!node.attrs.checked }, rules);
}

const ownText = (n: PMNode) => n.firstChild?.textContent.trim() ?? "";
/** An item's own line, as typed (not trimmed). */
const lineText = (n: PMNode) => n.firstChild?.textContent ?? "";
const sortable = (n: PMNode) => ({
  text: ownText(n),
  created: Number(n.attrs.created) || 0,
  updated: Number(n.attrs.updated) || 0,
  priority: n.attrs.priority as string | null,
  checked: !!n.attrs.checked,
});

/** The way a list is kept sorted of its own, or null if it follows its note. */
export function listAutoSort(list: PMNode): SortMode | null {
  return list.attrs.autoSort ? (isSortMode(list.attrs.sortBy) ? list.attrs.sortBy : "priority") : null;
}

/** The rules a list follows: its note's (`note`), unless it's kept sorted its own way. */
export function listRules(list: PMNode, note: ListRules): ListRules {
  return rulesForList(note, listAutoSort(list));
}

/** A list kept in an order (not just grouped): its items can't be put in place by hand. */
export const fixedOrder = (rules: ListRules) => rules.order !== "manual";

/** The order (old indices) the list's items should be in under `rules`. */
function sortedOrder(list: PMNode, rules: ListRules): number[] {
  return sortedIndices(children(list).map(sortable), rules);
}

const inOrder = (order: number[]) => order.every((v, i) => v === i);

/** The index of the item of the list at `pos` whose own line holds the cursor (`head`), if one does. */
function typingIn(list: PMNode, pos: number, head: number): number | null {
  let at: number | null = null;
  let p = pos + 1;
  list.forEach((item, _, i) => {
    const ownEnd = p + 1 + (item.firstChild?.nodeSize ?? 0);
    if (head > p && head < ownEnd) at = i;
    p += item.nodeSize;
  });
  return at;
}

function children(node: PMNode): PMNode[] {
  const out: PMNode[] = [];
  node.forEach((c) => out.push(c));
  return out;
}

/**
 * Joins lists of the same kind that touch (nothing between them: no line, heading or break), at any
 * depth, so they read, sort and number as the one list they look like. The joined list keeps the first
 * one's options, unless only the second keeps itself sorted. Returns whether anything was joined.
 */
export function joinTouchingLists(tr: Transaction): boolean {
  const joins: { pos: number; attrs: Record<string, unknown> | null; at: number }[] = [];
  const scan = (node: PMNode, start: number) => {
    let prev: PMNode | null = null;
    let prevPos = 0;
    node.forEach((child, offset) => {
      const pos = start + offset;
      if (prev && LIST_TYPES.has(child.type.name) && child.type === prev.type) {
        joins.push({ pos, attrs: !prev.attrs.autoSort && child.attrs.autoSort ? child.attrs : null, at: prevPos });
      }
      if (!child.isTextblock && !child.isLeaf) scan(child, pos + 1);
      prev = child;
      prevPos = pos;
    });
  };
  scan(tr.doc, 0);
  // From the end, so earlier positions still hold; a run of three joins one pair at a time.
  joins.sort((a, b) => b.pos - a.pos);
  for (const j of joins) {
    if (!canJoin(tr.doc, j.pos)) continue;
    if (j.attrs) tr.setNodeMarkup(j.at, undefined, j.attrs);
    tr.join(j.pos);
  }
  return joins.length > 0 && tr.docChanged;
}

/** The run of siblings sharing the item's sort key: the range it may move within. */
export function groupRange(list: PMNode, index: number, rules: ListRules): [number, number] {
  const items = children(list);
  const key = sortKey(items[index], rules);
  let lo = index;
  let hi = index;
  while (lo > 0 && sortKey(items[lo - 1], rules) === key) lo--;
  while (hi < items.length - 1 && sortKey(items[hi + 1], rules) === key) hi++;
  return [lo, hi];
}

/** Old indices of the items that can stay put in `order`: a longest run of it that's already in order. */
function keepers(order: number[]): Set<number> {
  const tails: number[] = []; // tails[k]: where in `order` the best run of length k + 1 ends
  const prev: number[] = [];
  for (let i = 0; i < order.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[tails[mid]] < order[i]) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  }
  const keep = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(order[i]);
  return keep;
}

/**
 * Reorders the children of the list at `listPos` (order[i] = old index of the new i-th child) by moving
 * only the items that have to move. The rest keep their positions and their DOM, so anything that follows
 * positions (the history of other edits, another device's changes) isn't disturbed. A text cursor or
 * selection stays inside the item it was in. False if nothing had to move.
 */
export function reorderList(tr: Transaction, listPos: number, order: number[]): boolean {
  // listPos -1 is the document itself: its blocks are reordered the same way.
  const list = listPos < 0 ? tr.doc : tr.doc.nodeAt(listPos)!;
  const items = children(list);
  const keep = keepers(order);
  if (keep.size === items.length) return false;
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
  const step = tr.steps.length;
  // Take out the items that move (last first, so the earlier positions hold), then put each in its place.
  for (let i = items.length - 1; i >= 0; i--) if (!keep.has(i)) tr.delete(oldStarts[i], oldStarts[i] + items[i].nodeSize);
  p = listPos + 1;
  for (const i of order) {
    if (!keep.has(i)) tr.insert(p, items[i]);
    p += items[i].nodeSize;
  }
  // The items were only moved: say where each went (for picked items).
  recordRemap(tr, step, remap);
  if (sel instanceof TextSelection) tr.setSelection(TextSelection.create(tr.doc, remap(sel.anchor), remap(sel.head)));
  return true;
}

export function moveTo(tr: Transaction, item: ItemRef, target: number) {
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

/** Moves a run of items within their group. They must share one sort key; false if they can't move that way. */
function moveBlock(tr: Transaction | null, b: Block, dir: MoveDir, rules: ListRules): boolean {
  const items = children(b.list);
  const key = sortKey(items[b.from], rules);
  for (let i = b.from; i <= b.to; i++) if (sortKey(items[i], rules) !== key) return false;
  const [lo, hi] = groupRange(b.list, b.from, rules);
  const size = b.to - b.from + 1;
  const target = { up: b.from - 1, down: b.from + 1, top: lo, bottom: hi - size + 1 }[dir];
  if (target < lo || target + size - 1 > hi || target === b.from) return false;
  if (tr) {
    const order = items.map((_, i) => i);
    const run = order.splice(b.from, size);
    order.splice(target, 0, ...run);
    reorderList(tr, b.listPos, order);
  }
  return true;
}

/**
 * Sorts every list in the document that is out of order under its rules (`note`'s, or the list's own).
 * Lists `skip` says to leave alone are left as they are. True if anything moved; each move is added to
 * `applied`, if given, so it can be undone.
 */
function sortAllLists(
  tr: Transaction,
  note: ListRules,
  hold?: (list: PMNode, pos: number) => number | null,
  applied?: { pos: number; order: number[] }[],
): boolean {
  let moved = false;
  for (let guard = 0; guard < 200; guard++) {
    let found: { pos: number; order: number[] } | null = null;
    tr.doc.descendants((node, pos) => {
      if (found) return false;
      if (!LIST_TYPES.has(node.type.name)) return true;
      let order = sortedOrder(node, listRules(node, note));
      // An item held in place (being typed in) stays just above the item now below it (or last, if
      // none is); the others sort around it.
      const held = inOrder(order) ? null : hold?.(node, pos);
      if (held != null) {
        order = order.filter((i) => i !== held);
        const below = held + 1 < node.childCount ? order.indexOf(held + 1) : order.length;
        order.splice(below, 0, held);
      }
      if (inOrder(order)) return true;
      found = { pos, order };
      return false;
    });
    if (!found) return moved;
    const { pos, order } = found as { pos: number; order: number[] };
    if (reorderList(tr, pos, order)) {
      moved = true;
      applied?.push({ pos, order });
    }
  }
  return moved;
}

/** Marks a transaction made after a note's list rules changed: its lists sort to the new rules. */
export const LIST_RULES_CHANGED = "quill:listRules";
/** Marks the flag Return gave a new item (see carryFlag): it's still a line being typed, not a flag to sort by now. */
const CARRIED_FLAG = "quill:carriedFlag";
/** Marks a transaction whose order must stand as it is (an Undo of a re-sort): lists aren't sorted for it. */
const NO_SORT = "quill:noSort";
/** The last re-sort for a change of rules, per editor: what it moved, and the note it made (see undoListRulesSort). */
const rulesSorts = new WeakMap<object, { after: PMNode; applied: { pos: number; order: number[] }[] }>();

/** How many items have each flag, and how many are checked: changes when a flag or a check does. */
function marksOf(doc: PMNode): string {
  const n: Record<string, number> = { red: 0, yellow: 0, green: 0, checked: 0 };
  doc.descendants((node) => {
    if (!ITEM_TYPES.has(node.type.name)) return;
    const p = node.attrs.priority as string | null;
    if (p && p in n) n[p]++;
    if (node.attrs.checked) n.checked++;
  });
  return `${n.red}:${n.yellow}:${n.green}:${n.checked}`;
}

/** How many items are checked. */
function checkedCount(doc: PMNode): number {
  let n = 0;
  doc.descendants((node) => {
    if (ITEM_TYPES.has(node.type.name) && node.attrs.checked) n++;
  });
  return n;
}

/** After deleting what held the cursor (at `head` before), puts it at the end of the line before. */
function cursorBefore(tr: Transaction, head: number) {
  tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(head, -1)), -1));
}

// ---------- Turn Into -------------------------------------------------------

/** `list` (and lists of its type inside it) as `kind`: one list node, or for plain text, its paragraphs. */
function convert(list: PMNode, kind: ListKind, schema: Schema, start = 1): PMNode[] {
  if (kind === "plain") {
    const out: PMNode[] = [];
    list.forEach((item) =>
      item.forEach((child) => {
        if (LIST_TYPES.has(child.type.name)) out.push(...convert(child, "plain", schema));
        else out.push(child);
      }),
    );
    return out;
  }
  const listType = schema.nodes[KIND_TYPES[kind]];
  const itemType = kind === "checklist" ? schema.nodes.taskItem : schema.nodes.listItem;
  const items: PMNode[] = [];
  list.forEach((item) => {
    const content: PMNode[] = [];
    item.forEach((child) => content.push(...(child.type === list.type ? convert(child, kind, schema) : [child])));
    const attrs: Record<string, unknown> = { priority: item.attrs.priority ?? null };
    if (kind === "checklist") attrs.checked = item.type === itemType && !!item.attrs.checked;
    items.push(itemType.create(attrs, content));
  });
  return [listType.create(kind === "numbered" ? { start } : null, items)];
}

/** Positions of the textblocks in `nodes` (in order) if they started at `at`, with their sizes. */
function textblocks(nodes: PMNode[], at: number): [number, number][] {
  const out: [number, number][] = [];
  Fragment.fromArray(nodes).descendants((node, pos) => {
    if (!node.isTextblock) return true;
    out.push([at + pos, node.nodeSize]);
    return false;
  });
  return out;
}

/** Turns the items `b` covers into `kind`, splitting the list if they're only some of it. */
function turnInto(tr: Transaction, kind: ListKind, b: Block): boolean {
  const { list, listPos } = b;
  if (listKindOf(list) === kind) return false;
  const items = children(list);
  const part = (from: number, to: number) => list.copy(Fragment.fromArray(items.slice(from, to)));
  const nodes: PMNode[] = [];
  if (b.from > 0) nodes.push(part(0, b.from));
  nodes.push(...convert(part(b.from, b.to + 1), kind, tr.doc.type.schema));
  if (b.to < items.length - 1) {
    const rest = part(b.to + 1, items.length);
    const start = ((list.attrs.start as number | undefined) ?? 1) + b.to + 1;
    nodes.push(list.type.name === "orderedList" ? list.type.create({ ...list.attrs, start }, rest.content) : rest);
  }
  // The text stays the same, in the same order: keep the cursor in the same text.
  const before = textblocks([list], listPos);
  const after = textblocks(nodes, listPos);
  const grow = Fragment.fromArray(nodes).size - list.nodeSize;
  const map = (pos: number) => {
    if (pos < listPos) return pos;
    if (pos >= listPos + list.nodeSize) return pos + grow;
    const i = before.findIndex(([start, size]) => pos >= start && pos < start + size);
    return i >= 0 && after[i] ? after[i][0] + (pos - before[i][0]) : null;
  };
  const sel = tr.selection;
  tr.replaceWith(listPos, listPos + list.nodeSize, nodes);
  const anchor = map(sel.anchor);
  const head = map(sel.head);
  if (sel instanceof TextSelection && anchor !== null && head !== null) tr.setSelection(TextSelection.create(tr.doc, anchor, head));
  return true;
}

// ---------- Delete Checked Items --------------------------------------------

/** Whether the item and everything inside it is checked. */
function allChecked(item: PMNode): boolean {
  if (item.type.name !== "taskItem" || !item.attrs.checked) return false;
  let ok = true;
  item.descendants((n) => {
    if (n.type.name === "taskItem" && !n.attrs.checked) ok = false;
    return ok;
  });
  return ok;
}

/** What Delete Checked Items removes: checked items with nothing unchecked inside, or whole lists left empty. */
function checkedRanges(list: PMNode, listPos: number): [number, number][] {
  const out: [number, number][] = [];
  let all = true;
  list.forEach((item, off) => {
    const p = listPos + 1 + off;
    if (allChecked(item)) {
      out.push([p, p + item.nodeSize]);
      return;
    }
    all = false;
    item.forEach((child, coff) => {
      if (LIST_TYPES.has(child.type.name)) out.push(...checkedRanges(child, p + 1 + coff));
    });
  });
  return all ? [[listPos, listPos + list.nodeSize]] : out;
}

// ---------- Folding completed items -----------------------------------------

const foldKey = new PluginKey<FoldState>("listFold");
const FOLD_STORE = "quill.foldedLists";

interface FoldState {
  /** Which checklists are folded, by their place among the note's checklists. */
  folded: Set<number>;
  /** Items that just sank into a fold, shown until their move has played (by their first paragraph). */
  linger: Set<PMNode>;
  /** Whether checked items sink (the setting, as of the last change): without that there's nothing to fold. */
  sink: boolean;
}

type FoldMeta = { toggle: number } | { unfold: number } | { lingerDone: true };

function loadFolds(noteId: string | null): Set<number> {
  if (!noteId) return new Set();
  try {
    const all = JSON.parse(localStorage.getItem(FOLD_STORE) ?? "{}") as Record<string, number[]>;
    return new Set(all[noteId] ?? []);
  } catch {
    return new Set();
  }
}

function saveFolds(noteId: string | null, folded: Set<number>) {
  if (!noteId) return;
  try {
    const all = JSON.parse(localStorage.getItem(FOLD_STORE) ?? "{}") as Record<string, number[]>;
    if (folded.size) all[noteId] = [...folded];
    else delete all[noteId];
    localStorage.setItem(FOLD_STORE, JSON.stringify(all));
  } catch {
    /* private mode or full: folds just aren't remembered */
  }
}

interface Checklist {
  index: number;
  pos: number;
  node: PMNode;
  /** The checked items at its bottom, and where the first of them starts. */
  done: { pos: number; node: PMNode }[];
}

/** The note's checklists (not ones inside another checklist), each with the checked items at its bottom. */
function checklists(doc: PMNode): Checklist[] {
  const out: Checklist[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "taskList") return true;
    const items: { pos: number; node: PMNode }[] = [];
    node.forEach((item, off) => items.push({ pos: pos + 1 + off, node: item }));
    let i = items.length;
    while (i > 0 && items[i - 1].node.attrs.checked) i--;
    out.push({ index: out.length, pos, node, done: items.slice(i) });
    return false;
  });
  return out;
}

/** The folded checklist whose hidden items hold `pos`, if any. */
function foldedAt(state: EditorState, pos: number, sink: boolean): number | null {
  const fold = foldKey.getState(state);
  if (!fold?.folded.size || !sink) return null;
  for (const c of checklists(state.doc)) {
    if (!fold.folded.has(c.index)) continue;
    for (const d of c.done) {
      if (pos > d.pos && pos < d.pos + d.node.nodeSize && !(d.node.firstChild && fold.linger.has(d.node.firstChild))) return c.index;
    }
  }
  return null;
}

function foldRow(index: number, count: number, folded: boolean) {
  return (view: EditorView) => {
    const row = document.createElement("div");
    row.className = "li-fold-row" + (folded ? " folded" : "");
    row.contentEditable = "false";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.command = "list.foldCompleted";
    btn.setAttribute("aria-expanded", String(!folded));
    btn.title = folded ? "Show completed items" : "Hide completed items";
    btn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>' +
      `<span>${folded ? "✓ " : ""}${count} completed</span>`;
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", () => view.dispatch(view.state.tr.setMeta(foldKey, { toggle: index } satisfies FoldMeta)));
    row.append(btn);
    return row;
  };
}

// ---------- Pasting ---------------------------------------------------------

/** A line that starts like Markdown: a bullet, number, checkbox or heading. */
const MARKDOWN_LINE = /^\s*(?:[-*+•]\s+|\d+[.)]\s+|#{1,6}\s+|\[[ xX]?\]\s+|>\s?|```|~~~|---\s*$)/;
/** Bold, code, a link, highlight or strikethrough written as Markdown. */
const MARKDOWN_INLINE = /\*\*\S[^*]*\*\*|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:|mailto:)[^)\s]+\)|==\S[^=\n]*==|~~\S[^~\n]*~~/;
/** Clipboard HTML with structure of its own (a web page's list, a Word document): pasted as it is. */
const RICH_HTML = /<(?:li|ul|ol|h[1-6]|table|blockquote|pre)\b/i;

interface Line {
  text: string;
  checked: boolean | null;
  priority: Priority | null;
  /** It had a bullet, number, checkbox or flag in front. */
  marked: boolean;
}

export function parseLine(raw: string): Line {
  let s = raw.trim();
  let checked: boolean | null = null;
  let priority: Priority | null = null;
  let marked = false;
  let m: RegExpExecArray | null;
  if ((m = /^(?:[-*+•]\s*)?\[([ xX✓✔]?)\]\s*/u.exec(s))) {
    checked = /\S/.test(m[1]);
    s = s.slice(m[0].length);
    marked = true;
  } else if ((m = /^([☐☑✅✔✓])️?\s*/u.exec(s))) {
    checked = m[1] !== "☐";
    s = s.slice(m[0].length);
    marked = true;
  } else if ((m = /^(?:[-*+•◦▪‣]|\d+[.)])\s+/u.exec(s))) {
    s = s.slice(m[0].length);
    marked = true;
  }
  for (const p of PRIORITIES) {
    if (s.startsWith(PRIORITY_EMOJI[p])) {
      priority = p;
      s = s.slice(PRIORITY_EMOJI[p].length).trimStart();
      marked = true;
      break;
    }
  }
  return { text: s, checked, priority, marked };
}

/** Pastes lines into a list as items, and Markdown elsewhere as rich text. False: paste as usual. */
function paste(view: EditorView, event: ClipboardEvent): boolean {
  const data = event.clipboardData;
  if (!data) return false;
  const html = data.getData("text/html");
  if (/data-pm-slice/.test(html) || RICH_HTML.test(html)) return false;
  const text = data.getData("text/plain");
  if (!text.trim()) return false;
  const { state } = view;
  const { $from, from, to } = state.selection;
  if ($from.parent.type.spec.code) return false;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const item = findItem(state.doc, from);

  if (item && findItem(state.doc, to)?.pos === item.pos) {
    const parsed = lines.filter((l) => l.trim()).map(parseLine);
    if (parsed.length < 2 && !parsed[0]?.marked) return false;
    const { schema } = state;
    const type = item.node.type;
    const nodes = parsed.map((l) =>
      type.create(
        { ...(type.name === "taskItem" ? { checked: !!l.checked } : {}), priority: l.priority },
        schema.nodes.paragraph.create(null, l.text ? schema.text(l.text) : null),
      ),
    );
    // The first line goes into this item and the last takes the text after the cursor, as when pasting copied items.
    const tr = state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 2, 2));
    if (item.node.childCount === 1 && !item.node.textContent) {
      const first = parsed[0];
      tr.setNodeMarkup(item.pos, null, {
        ...item.node.attrs,
        priority: first.priority,
        ...(type.name === "taskItem" ? { checked: !!first.checked } : {}),
      });
    }
    view.dispatch(tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
    return true;
  }

  if (!item && lines.some((l) => MARKDOWN_LINE.test(l) || MARKDOWN_INLINE.test(l))) {
    view.pasteHTML(markdownToHtml(text));
    return true;
  }
  return false;
}

// ---------- Extension -------------------------------------------------------

// ---------- Several items at once (Select Multiple) --------------------------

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
export function moveItemsTo(tr: Transaction, positions: number[], listPos: number, index: number, rules: ListRules): number[] | null {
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
  sortAllLists(tr, rules);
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

export const ListTools = Extension.create<ListToolsOptions>({
  name: "listTools",
  // Ahead of the list extensions, so its input rules and paste handling come first.
  priority: 900,

  addOptions() {
    return { rules: () => ({ flagsFirst: false, checkedLast: true, order: "manual" }), onOpenMenu: () => {}, noteId: null, carryFlags: () => true };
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
            keepOnSplit: false, // a new item from Enter starts unflagged (unless flagged items stay on top: see carryFlag)
            parseHTML: (el) => {
              const v = el.getAttribute("data-priority");
              return (PRIORITIES as readonly string[]).includes(v ?? "") ? v : null;
            },
            renderHTML: (attrs) => (attrs.priority ? { "data-priority": attrs.priority } : {}),
          },
        },
      },
      {
        // Checklist items can be due on a day (dueDates.ts shows it; docs/ux-plan.md §10).
        types: ["taskItem"],
        attributes: {
          due: {
            default: null,
            keepOnSplit: false, // the next item isn't due then too
            parseHTML: (el) => {
              const v = el.getAttribute("data-due");
              return isIsoDay(v) ? v : null;
            },
            renderHTML: (attrs) => (attrs.due ? { "data-due": attrs.due } : {}),
          },
        },
      },
    ];
  },

  addCommands() {
    const rules = () => this.options.rules();
    return {
      setItemPriority:
        (priority, pos) =>
        ({ tr, state, dispatch }) => {
          const items = selectedItems(state, pos);
          if (!items.length) return false;
          if (dispatch) for (const i of items) tr.setNodeAttribute(i.pos, "priority", priority);
          return true;
        },
      setItemDue:
        (due, pos) =>
        ({ tr, state, dispatch }) => {
          const items = selectedItems(state, pos).filter((i) => i.node.type.name === "taskItem");
          if (!items.length) return false;
          if (dispatch) for (const i of items) tr.setNodeAttribute(i.pos, "due", due);
          return true;
        },
      toggleItemPriority:
        (priority, pos) =>
        ({ state, commands }) => {
          const items = selectedItems(state, pos);
          if (!items.length) return false;
          const all = items.every((i) => i.node.attrs.priority === priority);
          return commands.setItemPriority(all ? null : priority, pos);
        },
      moveListItem:
        (dir, pos) =>
        ({ tr, state, dispatch }) => {
          const b = selectedBlock(state, pos);
          // A list kept in an order (not just grouped by flag or check) can't be rearranged by hand.
          const r = b && listRules(b.list, rules());
          if (!b || !r || fixedOrder(r) || !moveBlock(dispatch ? tr : null, b, dir, r)) return false;
          if (dispatch) tr.scrollIntoView();
          return true;
        },
      deleteListItem:
        (pos) =>
        ({ tr, state, dispatch }) => {
          const b = selectedBlock(state, pos);
          if (!b) return false;
          if (dispatch) {
            // A list can't be empty, so deleting all its items removes the list.
            const items = children(b.list);
            const start = b.listPos + 1 + items.slice(0, b.from).reduce((s, n) => s + n.nodeSize, 0);
            const end = start + items.slice(b.from, b.to + 1).reduce((s, n) => s + n.nodeSize, 0);
            const head = tr.selection.head;
            if (b.from === 0 && b.to === items.length - 1) tr.delete(b.listPos, b.listPos + b.list.nodeSize);
            else tr.delete(start, end);
            if (head > start && head < end) cursorBefore(tr, head);
          }
          return true;
        },
      turnListInto:
        (kind, pos) =>
        ({ tr, state, dispatch }) => {
          const b = turnIntoBlock(state, pos);
          if (!b || listKindOf(b.list) === kind) return false;
          if (dispatch) turnInto(tr, kind, b);
          return true;
        },
      setChecklistChecked:
        (checked, pos) =>
        ({ tr, state, dispatch }) => {
          const list = checklistAt(state, pos);
          if (!list) return false;
          let changed = false;
          list.node.descendants((n, p) => {
            if (n.type.name === "taskItem" && !!n.attrs.checked !== checked) {
              changed = true;
              if (dispatch) tr.setNodeAttribute(list.pos + 1 + p, "checked", checked);
            }
            return true;
          });
          return changed;
        },
      deleteCheckedItems:
        (pos) =>
        ({ tr, state, dispatch }) => {
          const list = checklistAt(state, pos);
          if (!list) return false;
          const ranges = checkedRanges(list.node, list.pos);
          if (!ranges.length) return false;
          if (dispatch) {
            const head = tr.selection.head;
            const gone = ranges.some(([from, to]) => head > from && head < to);
            for (const [from, to] of [...ranges].reverse()) tr.delete(from, to);
            if (gone) cursorBefore(tr, head);
          }
          return true;
        },
      toggleCompletedFold:
        (pos) =>
        ({ tr, state, dispatch }) => {
          const list = checklistAt(state, pos);
          if (!list || !rules().checkedLast) return false;
          const c = checklists(state.doc).find((x) => x.pos === list.pos);
          if (!c || (!c.done.length && !foldKey.getState(state)?.folded.has(c.index))) return false;
          if (dispatch) tr.setMeta(foldKey, { toggle: c.index } satisfies FoldMeta);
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
      setItemsPriority:
        (priority, positions) =>
        ({ tr, dispatch }) => {
          const items = positions.filter((p) => ITEM_TYPES.has(tr.doc.nodeAt(p)?.type.name ?? ""));
          if (!items.length) return false;
          if (dispatch) for (const p of items) tr.setNodeAttribute(p, "priority", priority);
          return true;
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
          if (dispatch) {
            const head = tr.selection.head;
            removeItems(tr, top);
            cursorBefore(tr, head);
          }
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
            const order = sortedOrder(item.list, rulesForList(listRules(item.list, rules()), mode));
            if (!inOrder(order)) reorderList(tr, item.listPos, order);
            tr.setNodeAttribute(item.listPos, "sortBy", mode);
          }
          return true;
        },
      reverseList:
        (pos) =>
        ({ tr, dispatch }) => {
          const item = findItem(tr.doc, tr.selection.from, pos);
          const r = item && listRules(item.list, rules());
          if (!item || !r || item.list.childCount < 2 || fixedOrder(r)) return false;
          if (dispatch) {
            const items = children(item.list);
            const keys = items.map((c) => sortKey(c, r));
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
            // Into its own order, or (no longer kept its own way) its note's.
            const list = tr.doc.nodeAt(item.listPos)!;
            const order = sortedOrder(list, listRules(list, rules()));
            if (!inOrder(order)) reorderList(tr, item.listPos, order);
          }
          return true;
        },
      undoListRulesSort:
        () =>
        ({ tr, state, dispatch }) => {
          const last = rulesSorts.get(this.editor);
          if (!last || last.after !== state.doc || !last.applied.length) return false;
          if (dispatch) {
            // Each move undone, last first: the item now at i came from last.order[i].
            for (const { pos, order } of [...last.applied].reverse()) {
              const back: number[] = [];
              order.forEach((from, i) => (back[from] = i));
              reorderList(tr, pos, back);
            }
            tr.setMeta(NO_SORT, true).setMeta("addToHistory", false);
            rulesSorts.delete(this.editor);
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
      // Tab and Shift-Tab never leave the note (the browser would move the focus out of it): they nest or
      // unnest the line when they can, and otherwise do nothing. (The slash, link and tag menus take Tab
      // first; in a table, the table does.)
      Tab: () => {
        const e = this.editor;
        // In a table, Tab goes to the next cell (tables.ts).
        if (!e.isEditable || e.isActive("codeBlock") || e.isActive("table")) return false;
        // Several items selected or picked: they all nest.
        const group = groupAtCursor(e.state);
        if (group) e.commands.shiftItems("in", group);
        else if (findItem(e.state.doc, e.state.selection.from)) e.commands.indentItem();
        else e.commands.nestUnderList();
        return true;
      },
      "Shift-Tab": () => {
        const e = this.editor;
        if (!e.isEditable || e.isActive("codeBlock") || e.isActive("table")) return false;
        const group = groupAtCursor(e.state);
        if (group) e.commands.shiftItems("out", group);
        else if (findItem(e.state.doc, e.state.selection.from)) e.commands.outdentListItem();
        return true;
      },
    };
  },

  addInputRules() {
    return [
      // At the start of a list item: "!!! " = red, "!! " = yellow, "! " = green.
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
      // "- ", "1. " or "[ ] " at the start of a list's only item turns the list into that kind ("- [ ] "
      // makes a checklist). In a longer list they start a list inside the item, as usual.
      new InputRule({
        find: /^\s*(?:([-+*])|(\d+)\.|\[([ xX]?)\])\s$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          const d = $from.depth - 1;
          if (d < 2 || !ITEM_TYPES.has($from.node(d).type.name) || $from.index(d) !== 0) return null;
          const list = $from.node(d - 1);
          const kind: ListKind = match[1] ? "bullets" : match[2] ? "numbered" : "checklist";
          if (list.childCount !== 1 || listKindOf(list) === kind) return null;
          const tr = state.tr;
          const listPos = $from.before(d - 1);
          tr.delete(range.from, range.to);
          turnInto(tr, kind, { listPos, list: tr.doc.nodeAt(listPos)!, from: 0, to: 0 });
          if (kind === "checklist" && match[3]?.toLowerCase() === "x") tr.setNodeAttribute(listPos + 1, "checked", true);
          if (kind === "numbered" && match[2] !== "1") tr.setNodeAttribute(listPos, "start", Number(match[2]));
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
    const editor = this.editor;
    let motion: ListMotion | null = null;
    let foldView: { lingerTimer?: ReturnType<typeof setTimeout> } = {};
    return [
      MultiSelectPlugin(),
      // Lists of the same kind with nothing between them are one list: joined when a note opens and
      // after any change that leaves two touching (a line between them deleted, an item turned into the
      // other kind next to a list of that kind, a paste).
      new Plugin({
        key: new PluginKey("joinLists"),
        appendTransaction: (trs, _oldState, newState) => {
          if (!trs.some((t) => t.docChanged)) return null;
          const tr = newState.tr;
          return joinTouchingLists(tr) ? tr : null;
        },
        view: (view) => {
          // After the editor has set itself up (it may change the state first): build it from the state then.
          queueMicrotask(() => {
            if (view.isDestroyed) return;
            const tr = view.state.tr;
            if (joinTouchingLists(tr)) view.dispatch(tr.setMeta("addToHistory", false));
          });
          return {};
        },
      }),
      // Return in a flagged item: the new item gets the same flag, if you keep that setting on (Settings ▸
      // Lists), and always in a list that keeps flagged items on top, so the new line shows up next instead
      // of dropping below the flagged ones. Recognised by its shape: one more item in the list, right after
      // the one the cursor was in, the two lines together holding that line's text.
      // And Tab on that new, still-empty line makes a sub-item, which starts plain: a sub-item never takes
      // its parent's flag.
      new Plugin({
        key: new PluginKey("carryFlag"),
        appendTransaction: (trs, oldState, newState) => {
          if (!trs.some((t) => t.docChanged) || trs.some((t) => t.getMeta(REMOTE) || t.getMeta("preventUpdate"))) return null;
          if (!oldState.selection.empty || !newState.selection.empty) return null;
          const was = findItem(oldState.doc, oldState.selection.from);
          const flag = was?.node.attrs.priority as Priority | null | undefined;
          if (!was || !flag) return null;
          const now = findItem(newState.doc, newState.selection.from);
          if (!lineText(was.node).trim()) {
            // Tab: the empty item is now the first sub-item of the one above, which has the same flag.
            if (!now || now.node.attrs.priority !== flag || lineText(now.node) || now.index !== 0) return null;
            const $item = newState.doc.resolve(now.pos);
            if ($item.depth <= oldState.doc.resolve(was.pos).depth || $item.depth < 2) return null;
            const parent = $item.node($item.depth - 1);
            if (!ITEM_TYPES.has(parent.type.name) || parent.attrs.priority !== flag) return null;
            return newState.tr.setNodeAttribute(now.pos, "priority", null).setMeta(CARRIED_FLAG, true);
          }
          if (!opts.carryFlags() && !listRules(was.list, opts.rules()).flagsFirst) return null;
          if (!now || now.index === 0 || now.node.attrs.priority || now.node.type !== was.node.type) return null;
          const listPos = trs.reduce((p, t) => t.mapping.map(p), was.listPos);
          if (now.listPos !== listPos || now.list.childCount !== was.list.childCount + 1) return null;
          const above = now.list.child(now.index - 1);
          if (above.attrs.priority !== flag || lineText(above) + lineText(now.node) !== lineText(was.node)) return null;
          return newState.tr.setNodeAttribute(now.pos, "priority", flag).setMeta(CARRIED_FLAG, true);
        },
      }),
      // Keep lists sorted after every change made here: a flag or a check, and also an indent, an
      // outdent or a paste that puts an item among others of another kind. (Not when another device's
      // version replaces the note.) A list already in order costs one pass. Plays the move.
      new Plugin({
        key: new PluginKey("listSort"),
        appendTransaction: (trs, oldState, newState) => {
          // An Undo of a re-sort puts items back where they were: leave them there.
          if (trs.some((t) => t.getMeta(NO_SORT))) return null;
          const rulesChanged = trs.some((t) => t.getMeta(LIST_RULES_CHANGED));
          const changed = trs.some((t) => t.docChanged);
          // A list waits while an item of it is typed in (an item jumping away mid-word would be jarring):
          // it falls into place once the cursor leaves the item, by Return, a click or an arrow key. A flag
          // or a check moves its item at once, even while the cursor is in it.
          const moved = trs.some((t) => t.selectionSet && !t.getMeta("preventUpdate"));
          if (!changed && !moved && !rulesChanged) return null;
          const local =
            rulesChanged || trs.some((t) => (t.docChanged || t.selectionSet) && !t.getMeta("preventUpdate") && !t.getMeta(REMOTE));
          let tr: Transaction | null = null;
          if (local) {
            const sorting = newState.tr;
            const note = opts.rules();
            // Typing: the line holding the cursor changed, or is a new, empty one (Return). A change that
            // leaves that line as it was (an indent, an outdent) sorts at once, like a flag or a check.
            // (Each change on its own: the flag Return carries to a new line comes along with the Return.)
            const marked = trs.some((t) => t.docChanged && !t.getMeta(CARRIED_FLAG) && marksOf(t.before) !== marksOf(t.doc));
            const line = (s: EditorState) => {
              const item = findItem(s.doc, s.selection.head);
              return item ? lineText(item.node) : null;
            };
            const typing = !changed || line(newState) === "" || line(oldState) !== line(newState);
            // (Read from `sorting`, whose cursor stays in its item as lists before it are sorted.)
            const hold = (list: PMNode, pos: number) => (!marked && typing ? typingIn(list, pos, sorting.selection.head) : null);
            if (rulesChanged) {
              // The note's rules changed (from its menu, or Settings): every list sorts now, as one step
              // that the app's Undo takes back (see undoListRulesSort), not the editor's.
              const applied: { pos: number; order: number[] }[] = [];
              if (sortAllLists(sorting, note, undefined, applied)) tr = sorting.setMeta("listSort", true).setMeta("addToHistory", false);
              rulesSorts.set(editor, { after: sorting.doc, applied });
            } else if (sortAllLists(sorting, note, hold)) tr = sorting.setMeta("listSort", true);
            // Undo and redo put items back where they were, which needs no animation.
            const undoing = trs.some((t) => t.getMeta("history$"));
            if (!undoing && checkedCount(newState.doc) > checkedCount(oldState.doc)) haptic.success();
            if (tr && !undoing) motion?.capture(trs, oldState, newState, true);
          }
          // Something else changed while items are moving: they carry on from where they are.
          if (!tr && motion?.active) motion.capture(trs, oldState, newState, false);
          return tr;
        },
        view: (view) => {
          motion = new ListMotion(view);
          return {
            update: () => motion?.play(),
            destroy: () => motion?.cancel(),
          };
        },
      }),

      // Fold the checked items at the bottom of a checklist into one row.
      new Plugin<FoldState>({
        key: foldKey,
        state: {
          init: () => ({ folded: loadFolds(opts.noteId), linger: new Set(), sink: opts.rules().checkedLast }),
          apply: (tr, prev, oldState, newState) => {
            const meta = tr.getMeta(foldKey) as FoldMeta | undefined;
            let { folded, linger } = prev;
            if (meta && "toggle" in meta) {
              folded = new Set(folded);
              if (folded.has(meta.toggle)) folded.delete(meta.toggle);
              else folded.add(meta.toggle);
              saveFolds(opts.noteId, folded);
            } else if (meta && "unfold" in meta) {
              folded = new Set(folded);
              folded.delete(meta.unfold);
              saveFolds(opts.noteId, folded);
            } else if (meta && "lingerDone" in meta) {
              linger = new Set();
            }
            if (tr.docChanged && folded.size && opts.rules().checkedLast) {
              // Items that just joined a folded run stay visible while they move there.
              const was = new Set<PMNode>();
              for (const c of checklists(oldState.doc)) if (folded.has(c.index)) for (const d of c.done) if (d.node.firstChild) was.add(d.node.firstChild);
              for (const c of checklists(newState.doc)) {
                if (!folded.has(c.index)) continue;
                for (const d of c.done) {
                  const p = d.node.firstChild;
                  if (p && !was.has(p) && !linger.has(p)) linger = new Set(linger).add(p);
                }
              }
            }
            const sink = opts.rules().checkedLast;
            return folded === prev.folded && linger === prev.linger && sink === prev.sink ? prev : { folded, linger, sink };
          },
        },
        appendTransaction: (trs, _old, state) => {
          const index = foldedAt(state, state.selection.head, opts.rules().checkedLast);
          if (index === null) return null;
          // The item holding the cursor was checked and folded away: the cursor goes to the last item
          // still showing. Otherwise the cursor was put there (by Undo, say): show the items.
          const lingered = (t: Transaction) => {
            const meta = t.getMeta(foldKey) as FoldMeta | undefined;
            return !!meta && "lingerDone" in meta;
          };
          if (trs.some((t) => t.docChanged || lingered(t))) {
            const c = checklists(state.doc)[index];
            const first = c.done.find((d) => !(d.node.firstChild && foldKey.getState(state)?.linger.has(d.node.firstChild)));
            if (first) return state.tr.setSelection(Selection.near(state.doc.resolve(first.pos), -1));
          }
          return state.tr.setMeta(foldKey, { unfold: index } satisfies FoldMeta);
        },
        props: {
          decorations(state) {
            const fold = foldKey.getState(state);
            if (!fold || !opts.rules().checkedLast) return null;
            const decos: Decoration[] = [];
            for (const c of checklists(state.doc)) {
              if (!c.done.length) continue;
              const folded = fold.folded.has(c.index);
              decos.push(
                Decoration.widget(c.done[0].pos, foldRow(c.index, c.done.length, folded), {
                  key: `fold-${c.index}-${c.done.length}-${folded}`,
                  side: -1,
                  ignoreSelection: true,
                  stopEvent: () => true,
                }),
              );
              if (!folded) continue;
              for (const d of c.done) {
                if (d.node.firstChild && fold.linger.has(d.node.firstChild)) continue;
                decos.push(Decoration.node(d.pos, d.pos + d.node.nodeSize, { class: "li-folded" }));
              }
            }
            return decos.length ? DecorationSet.create(state.doc, decos) : null;
          },
        },
        view: () => ({
          update: (view) => {
            // Hide the lingering items once their move has played.
            const fold = foldKey.getState(view.state);
            if (fold?.linger.size && !foldView.lingerTimer) {
              foldView.lingerTimer = setTimeout(() => {
                foldView.lingerTimer = undefined;
                if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(foldKey, { lingerDone: true } satisfies FoldMeta));
              }, HOLD + SLIDE + 60);
            }
          },
          destroy: () => {
            clearTimeout(foldView.lingerTimer);
            foldView = {};
          },
        }),
      }),

      // Paste lines as items; ⌘-click a checkbox to check or uncheck the whole checklist.
      new Plugin({
        key: new PluginKey("listInput"),
        props: {
          handlePaste: (view, event) => paste(view, event),
          handleDOMEvents: {
            click: (view, event) => {
              if (!(isMac ? event.metaKey : event.ctrlKey) || !view.editable) return false;
              const label = (event.target as HTMLElement).closest?.('ul[data-type="taskList"] > li > label');
              const li = label?.parentElement;
              if (!li || !view.dom.contains(li)) return false;
              const pos = itemPosOf(view, li);
              const node = pos === null ? null : view.state.doc.nodeAt(pos);
              if (pos === null || !node) return false;
              event.preventDefault();
              editor.chain().focus(undefined, { scrollIntoView: false }).setChecklistChecked(!node.attrs.checked, pos).run();
              return true;
            },
          },
        },
      }),

      // Note when each item was made and last edited (its own text, or its checkbox). The item being typed
      // in is stamped once the cursor leaves it: changing its attributes redraws it, and redrawing it under
      // every keystroke would stop typed shortcuts ("- ", "[ ] ") from working in it. (Lists kept sorted
      // wait for the cursor to leave too, so they see the time in time.)
      new Plugin<number | null>({
        key: stampKey,
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const meta = tr.getMeta(stampKey) as { pending: number | null } | undefined;
            if (meta) return meta.pending;
            if (prev === null) return null;
            const m = tr.mapping.mapResult(prev, 1);
            return m.deletedAfter ? null : m.pos;
          },
        },
        appendTransaction: (trs, oldState, newState) => {
          const edited = trs.some((t) => t.docChanged && !t.getMeta("preventUpdate") && !t.getMeta(REMOTE) && !t.getMeta(stampKey));
          if (!edited && !trs.some((t) => t.selectionSet)) return null;
          const head = newState.selection.head;
          const typingAt = (node: PMNode, pos: number) => head > pos + 1 && head < pos + 1 + (node.firstChild?.nodeSize ?? 0);
          const now = Date.now();
          const tr = newState.tr;
          const prevPending = stampKey.getState(newState) as number | null;
          let pending = prevPending;
          const stamp = (pos: number, node: PMNode) =>
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, created: node.attrs.created ?? now, updated: now });
          if (edited) {
            const before = new Map<PMNode, boolean>();
            oldState.doc.descendants((node) => {
              if (ITEM_TYPES.has(node.type.name) && node.firstChild) before.set(node.firstChild, !!node.attrs.checked);
              return true;
            });
            newState.doc.descendants((node, pos) => {
              if (!ITEM_TYPES.has(node.type.name)) return true;
              const own = node.firstChild;
              if (own && before.has(own) && before.get(own) === !!node.attrs.checked) return true;
              // Its text changed while being typed in: later. (A new item, or a check, at once.)
              if (node.attrs.created && own && !before.has(own) && typingAt(node, pos)) pending = pos;
              else stamp(pos, node);
              return true;
            });
          }
          // The item typed in earlier, now that the cursor has left it (or another item is being typed in).
          if (prevPending !== null) {
            const node = newState.doc.nodeAt(prevPending);
            if (!node || !ITEM_TYPES.has(node.type.name)) {
              if (pending === prevPending) pending = null;
            } else if (pending !== prevPending || !typingAt(node, prevPending)) {
              stamp(prevPending, node);
              if (pending === prevPending) pending = null;
            }
          }
          if (!tr.docChanged && pending === prevPending) return null;
          tr.setMeta(stampKey, { pending });
          return tr.docChanged ? tr : tr.setMeta("addToHistory", false);
        },
      }),

      new Plugin<DragState | null>({
        key: handleKey,
        // What's being moved (hidden while a lifted copy follows the pointer, or faded while the keyboard
        // moves it), and the lines sliding aside to make room, as decorations: changing the editor's DOM
        // directly would make ProseMirror redraw it.
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const meta = tr.getMeta(handleKey) as { drag: DragState | null } | undefined;
            if (meta) return meta.drag;
            if (!prev) return null;
            const map = (r: DragRange) => ({ from: tr.mapping.map(r.from), to: tr.mapping.map(r.to, -1) });
            return {
              ...prev,
              ...map(prev),
              more: prev.more?.map(map),
              shift: prev.shift && { ...map(prev.shift), dy: prev.shift.dy },
            };
          },
        },
        props: {
          decorations(state) {
            const decos: Decoration[] = [];
            const drag = handleKey.getState(state);
            const mark = (range: DragRange, attrs: Record<string, string>) =>
              state.doc.nodesBetween(range.from, range.to, (node, pos) => {
                if (pos >= range.from && pos + node.nodeSize <= range.to) {
                  decos.push(Decoration.node(pos, pos + node.nodeSize, attrs));
                  return false;
                }
                return true;
              });
            if (drag) {
              mark(drag, { class: drag.lifted ? "li-lifted" : "li-dragging" });
              for (const r of drag.more ?? []) mark(r, { class: drag.lifted ? "li-lifted" : "li-dragging" });
              if (drag.shift) mark(drag.shift, { class: "li-shifted", style: `transform: translateY(${drag.shift.dy}px)` });
            }
            // On touch screens the handle covers the bullet of the item being edited (see listHandle.ts),
            // so that bullet is hidden while it does.
            const item = findItem(state.doc, state.selection.from);
            if (item) decos.push(Decoration.node(item.pos, item.pos + item.node.nodeSize, { class: "li-cursor" }));
            return decos.length ? DecorationSet.create(state.doc, decos) : null;
          },
        },
        view: (view) => new HandleView(view, opts),
      }),
    ];
  },
});

export interface DragRange {
  from: number;
  to: number;
}

/** A move in progress: the lines from `from` to `to`, and the lines `shift` slid by `dy` pixels to open a gap. */
export interface DragState extends DragRange {
  /** Dragged with a pointer (hidden while a lifted copy follows it), rather than picked up with the keyboard (faded). */
  lifted: boolean;
  /** Picked items dragged together, which aren't next to each other: the rest of them. */
  more?: DragRange[];
  shift: (DragRange & { dy: number }) | null;
}

export const handleKey = new PluginKey<DragState | null>("listHandle");
const stampKey = new PluginKey<number | null>("listStamp");

/** The document position of the list item rendered as `li`. */
export function itemPosOf(view: EditorView, li: Element): number | null {
  let found: number | null = null;
  view.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (ITEM_TYPES.has(node.type.name) && view.nodeDOM(pos) === li) found = pos;
    return true;
  });
  return found;
}

/**
 * The checked items at the bottom of the checklist holding the cursor: how many, and whether they're
 * folded away. Null outside a checklist, with none, or when checked items don't sink.
 */
export function completedFold(state: EditorState): { count: number; folded: boolean } | null {
  const list = checklistAt(state);
  if (!list || !foldKey.getState(state)?.sink) return null;
  const c = checklists(state.doc).find((x) => x.pos === list.pos);
  const folded = !!c && !!foldKey.getState(state)?.folded.has(c.index);
  return c && (c.done.length || folded) ? { count: c.done.length, folded } : null;
}
