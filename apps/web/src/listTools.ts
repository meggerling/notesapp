/**
 * Quick list tools for bullet lists and checklists:
 *  - Flag items red / yellow / green (stored as data-priority on the <li>).
 *  - Flagged items are kept at the top of their list (red, then yellow, then green),
 *    and optionally checked items sink to the bottom.
 *  - Commands to move an item up/down or to the top/bottom of its group (keys: commands/editor.ts).
 *  - A drag handle beside each item: drag to reorder, click/tap for the item menu.
 */
import { Extension, InputRule } from "@tiptap/react";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { PRIORITIES, type Priority } from "@quill/shared";

export type { Priority };
export type MoveDir = "up" | "down" | "top" | "bottom";

const ITEM_TYPES = new Set(["listItem", "taskItem"]);
const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
export const RANK: Record<string, number> = { red: 0, yellow: 1, green: 2 };

export interface ListToolsOptions {
  /** Whether checked items should sink below unchecked ones (read on every change). */
  sinkChecked: () => boolean;
  /** The item handle was clicked/tapped: show the item menu for the item at `pos`. */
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
      /** Delete the list item at `pos`, or the one holding the cursor. */
      deleteListItem: (pos?: number) => ReturnType;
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

/** Sort key: flagged before unflagged, and (if enabled) checked after unchecked. */
function sortKey(node: PMNode, sinkChecked: boolean): number {
  const p = RANK[node.attrs.priority as string] ?? 3;
  return (sinkChecked && node.attrs.checked ? 4 : 0) + p;
}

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
  tr.replaceWith(listPos + 1, listPos + list.nodeSize - 1, Fragment.fromArray(order.map((i) => items[i])));
  if (isText) tr.setSelection(TextSelection.create(tr.doc, remap(sel.anchor), remap(sel.head)));
}

function moveTo(tr: Transaction, item: ItemRef, target: number) {
  if (target === item.index) return;
  const order = children(item.list).map((_, i) => i);
  order.splice(item.index, 1);
  order.splice(target, 0, item.index);
  reorderList(tr, item.listPos, order);
}

/** Sorts every list in the document that is out of order. */
function sortAllLists(tr: Transaction, sinkChecked: boolean) {
  for (let guard = 0; guard < 200; guard++) {
    let found: { pos: number; order: number[] } | null = null;
    tr.doc.descendants((node, pos) => {
      if (found) return false;
      if (!LIST_TYPES.has(node.type.name)) return true;
      const keys = children(node).map((c) => sortKey(c, sinkChecked));
      if (keys.every((k, i) => i === 0 || keys[i - 1] <= k)) return true;
      const order = keys.map((_, i) => i).sort((a, b) => keys[a] - keys[b] || a - b);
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

// ---------- Extension -------------------------------------------------------

export const ListTools = Extension.create<ListToolsOptions>({
  name: "listTools",

  addOptions() {
    return { sinkChecked: () => true, onOpenMenu: () => {} };
  },

  addGlobalAttributes() {
    return [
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
      toggleItemPriority:
        (priority, pos) =>
        ({ tr, commands }) => {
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
    ];
  },

  addProseMirrorPlugins() {
    const opts = this.options;
    return [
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
      new Plugin<number | null>({
        key: handleKey,
        // The position of the item being dragged, so it can be faded via a decoration
        // (changing the editor's DOM directly would make ProseMirror redraw it).
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const meta = tr.getMeta(handleKey) as { dragPos: number | null } | undefined;
            if (meta) return meta.dragPos;
            return prev === null ? null : tr.mapping.map(prev);
          },
        },
        props: {
          decorations(state) {
            const decos: Decoration[] = [];
            const pos = handleKey.getState(state);
            const node = pos == null ? null : state.doc.nodeAt(pos);
            if (pos != null && node) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: "li-dragging" }));
            // On touch screens the handle covers the bullet of the item being edited (see place()),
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

// ---------- Drag handle -----------------------------------------------------

const handleKey = new PluginKey<number | null>("listHandle");
const touchScreen = window.matchMedia("(pointer: coarse)");
/** Distance from an item's top to the middle of its first line of text. */
const FIRST_LINE_MIDDLE = 13;

/**
 * One floating grip, placed beside the hovered list item (or the item holding the
 * cursor, which is how it shows up on touch screens). Dragging it reorders the item
 * within its group; a click or tap opens the item menu.
 */
class HandleView {
  private handle = document.createElement("button");
  private line = document.createElement("div");
  private container: HTMLElement;
  private hoverLi: HTMLElement | null = null;
  private current: { li: HTMLElement; pos: number } | null = null;
  private drag: { pointerId: number; startY: number; active: boolean; slot: number | null } | null = null;

  constructor(
    private view: EditorView,
    private opts: ListToolsOptions,
  ) {
    this.container = view.dom.parentElement!;
    // The handle and drop line are placed relative to the container. (Not via a class: React owns the
    // container's className and would drop one added here.)
    if (getComputedStyle(this.container).position === "static") this.container.style.position = "relative";
    this.handle.type = "button";
    this.handle.className = "li-handle";
    this.handle.setAttribute("aria-label", "Drag to reorder, or click for options");
    this.handle.tabIndex = -1;
    this.handle.innerHTML =
      '<svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">' +
      [3, 8, 13].map((y) => `<circle cx="2.5" cy="${y}" r="1.4"/><circle cx="7.5" cy="${y}" r="1.4"/>`).join("") +
      "</svg>";
    this.line.className = "li-drop-line";
    this.container.append(this.handle, this.line);

    view.dom.addEventListener("mousemove", this.onHover);
    this.container.addEventListener("mouseleave", this.onLeave);
    this.handle.addEventListener("mousedown", (e) => e.preventDefault()); // keep editor focus
    this.handle.addEventListener("pointerdown", this.onDown);
    this.handle.addEventListener("pointermove", this.onMove);
    this.handle.addEventListener("pointerup", this.onUp);
    this.handle.addEventListener("pointercancel", this.endDrag);
    this.place();
  }

  update() {
    if (!this.drag) this.place();
  }

  destroy() {
    this.view.dom.removeEventListener("mousemove", this.onHover);
    this.container.removeEventListener("mouseleave", this.onLeave);
    this.handle.remove();
    this.line.remove();
  }

  private onHover = (e: MouseEvent) => {
    const li = (e.target as HTMLElement).closest?.("li");
    const next = li && this.view.dom.contains(li) ? (li as HTMLElement) : null;
    if (next !== this.hoverLi) {
      this.hoverLi = next;
      if (!this.drag) this.place();
    }
  };

  private onLeave = () => {
    this.hoverLi = null;
    if (!this.drag) this.place();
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

  private place() {
    const { state } = this.view;
    let target: { li: HTMLElement; pos: number } | null = null;
    if (this.view.editable) {
      if (this.hoverLi && this.hoverLi.isConnected) {
        const pos = this.posOf(this.hoverLi);
        if (pos !== null) target = { li: this.hoverLi, pos };
      }
      if (!target && this.view.hasFocus()) {
        const item = findItem(state.doc, state.selection.from);
        const li = item && (this.view.nodeDOM(item.pos) as HTMLElement | null);
        if (item && li) target = { li, pos: item.pos };
      }
    }
    this.current = target;
    if (!target) {
      this.handle.classList.remove("visible");
      return;
    }
    const c = this.container.getBoundingClientRect();
    const list = target.li.parentElement!.getBoundingClientRect();
    const li = target.li.getBoundingClientRect();
    // With a mouse it sits in the margin left of the list. A phone has no such margin (it would be at
    // the screen edge, where swipes go), so there it sits in the item's own indent, over its bullet.
    const left = touchScreen.matches ? li.left - this.handle.offsetWidth - 2 : list.left - 22;
    this.handle.style.left = `${left - c.left}px`;
    this.handle.style.top = `${li.top - c.top + FIRST_LINE_MIDDLE - this.handle.offsetHeight / 2}px`;
    this.handle.classList.add("visible");
  }

  private onDown = (e: PointerEvent) => {
    if (!this.current || e.button !== 0) return;
    e.preventDefault();
    this.handle.setPointerCapture(e.pointerId);
    this.drag = { pointerId: e.pointerId, startY: e.clientY, active: false, slot: null };
  };

  /** The items this one may be dropped among: siblings in the same flag/checked group. */
  private dragContext() {
    if (!this.current) return null;
    const item = findItem(this.view.state.doc, 0, this.current.pos);
    if (!item) return null;
    const [lo, hi] = groupRange(item.list, item.index, this.opts.sinkChecked());
    const listEl = this.view.nodeDOM(item.listPos) as HTMLElement | null;
    if (!listEl) return null;
    const lis = Array.from(listEl.children).filter((n) => n.tagName === "LI") as HTMLElement[];
    return { item, lo, hi, lis, listEl };
  }

  private onMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.active && Math.abs(e.clientY - d.startY) < 4) return;
    const ctx = this.dragContext();
    if (!ctx) return;
    if (!d.active) {
      d.active = true;
      document.body.classList.add("list-dragging");
      this.view.dispatch(this.view.state.tr.setMeta(handleKey, { dragPos: ctx.item.pos }));
    }
    // Slot k = "before item k" (k = length means after the last one), limited to the group.
    let slot = ctx.lis.length;
    for (let k = 0; k < ctx.lis.length; k++) {
      const r = ctx.lis[k].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        slot = k;
        break;
      }
    }
    slot = Math.max(ctx.lo, Math.min(ctx.hi + 1, slot));
    d.slot = slot;
    const c = this.container.getBoundingClientRect();
    const ref = ctx.lis[Math.min(slot, ctx.lis.length - 1)].getBoundingClientRect();
    const y = slot < ctx.lis.length ? ref.top : ref.bottom;
    const list = ctx.listEl.getBoundingClientRect();
    this.line.style.top = `${y - c.top - 1}px`;
    this.line.style.left = `${list.left - c.left}px`;
    this.line.style.width = `${list.width}px`;
    this.line.classList.add("visible");
    this.handle.style.top = `${e.clientY - c.top - this.handle.offsetHeight / 2}px`;
  };

  private onUp = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const current = this.current;
    if (d.active) {
      const ctx = this.dragContext();
      if (ctx && d.slot !== null) {
        const target = d.slot > ctx.item.index ? d.slot - 1 : d.slot;
        const tr = this.view.state.tr.setMeta(handleKey, { dragPos: null });
        moveTo(tr, ctx.item, target);
        this.view.dispatch(tr);
      }
      this.endDrag();
    } else {
      this.endDrag();
      if (current) this.opts.onOpenMenu(current.pos, this.handle.getBoundingClientRect());
    }
  };

  private endDrag = () => {
    this.drag = null;
    this.line.classList.remove("visible");
    document.body.classList.remove("list-dragging");
    if (handleKey.getState(this.view.state) != null) {
      this.view.dispatch(this.view.state.tr.setMeta(handleKey, { dragPos: null }));
    }
    this.place();
  };
}

/** Exposed for the format bar: the flag of the item holding the cursor. */
export function currentItemPriority(state: EditorState): Priority | null | undefined {
  const item = findItem(state.doc, state.selection.from);
  return item ? ((item.node.attrs.priority as Priority | null) ?? null) : undefined;
}
