/**
 * Quick list tools for bullet lists and checklists:
 *  - Flag items red / yellow / green (stored as data-priority on the <li>).
 *  - Flagged items are kept at the top of their list (red, then yellow, then green),
 *    and optionally checked items sink to the bottom.
 *  - Keyboard commands to move an item up/down or to the top/bottom of its group.
 *  - A drag handle beside each item, and beside every other block (blockTools.ts): drag to
 *    move, click/tap for its menu.
 */
import { Extension, InputRule } from "@tiptap/react";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { PRIORITIES, type Priority } from "@quill/shared";
import { blockSpan, firstMovable, indexAtPos, moveSpan, posOfIndex } from "./blockTools";

export type { Priority };
export type MoveDir = "up" | "down" | "top" | "bottom";

const ITEM_TYPES = new Set(["listItem", "taskItem"]);
const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
export const RANK: Record<string, number> = { red: 0, yellow: 1, green: 2 };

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
      /** Delete the list item at `pos`. */
      deleteListItem: (pos: number) => ReturnType;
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

  addKeyboardShortcuts() {
    const inItem = () => !!findItem(this.editor.state.doc, this.editor.state.selection.from);
    // Inside a list, these keys always belong to us (don't fall through to "select to start").
    const move = (dir: MoveDir) => () => this.editor.commands.moveListItem(dir) || inItem();
    return {
      "Mod-Alt-1": () => this.editor.commands.toggleItemPriority("red"),
      "Mod-Alt-2": () => this.editor.commands.toggleItemPriority("yellow"),
      "Mod-Alt-3": () => this.editor.commands.toggleItemPriority("green"),
      "Mod-Alt-0": () => this.editor.commands.setItemPriority(null),
      "Mod-Shift-ArrowUp": move("up"),
      "Mod-Shift-ArrowDown": move("down"),
      "Mod-Shift-Alt-ArrowUp": move("top"),
      "Mod-Shift-Alt-ArrowDown": move("bottom"),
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
      new Plugin<DragRange | null>({
        key: handleKey,
        // The range being dragged (a list item, or a block or section), so it can be faded via
        // decorations (changing the editor's DOM directly would make ProseMirror redraw it).
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const meta = tr.getMeta(handleKey) as { drag: DragRange | null } | undefined;
            if (meta) return meta.drag;
            return prev && { from: tr.mapping.map(prev.from), to: tr.mapping.map(prev.to, -1) };
          },
        },
        props: {
          decorations(state) {
            const range = handleKey.getState(state);
            if (!range) return null;
            const decos: Decoration[] = [];
            state.doc.nodesBetween(range.from, range.to, (node, pos) => {
              if (pos >= range.from && pos + node.nodeSize <= range.to) {
                decos.push(Decoration.node(pos, pos + node.nodeSize, { class: "li-dragging" }));
                return false;
              }
              return true;
            });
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

const handleKey = new PluginKey<DragRange | null>("listHandle");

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
  private container: HTMLElement;
  /** Where pointer movement is watched: the scrolling pane, so the margin counts as hovering. */
  private area: HTMLElement;
  private hover: Target | null = null;
  private current: Target | null = null;
  private drag: { pointerId: number; startY: number; active: boolean; slot: number | null } | null = null;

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
    this.container.append(this.handle, this.line);

    this.area.addEventListener("mousemove", this.onHover);
    this.area.addEventListener("mouseleave", this.onLeave);
    view.dom.addEventListener("contextmenu", this.onContextMenu);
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
    this.area.removeEventListener("mousemove", this.onHover);
    this.area.removeEventListener("mouseleave", this.onLeave);
    this.view.dom.removeEventListener("contextmenu", this.onContextMenu);
    this.handle.remove();
    this.line.remove();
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
    if (this.drag || (e.target as HTMLElement).closest?.(".li-handle")) return;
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
    if (!target) {
      this.handle.classList.remove("visible");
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
    this.handle.setPointerCapture(e.pointerId);
    this.drag = { pointerId: e.pointerId, startY: e.clientY, active: false, slot: null };
  };

  /** The items a list item may be dropped among: siblings in the same flag/checked group. */
  private itemContext() {
    if (!this.current) return null;
    const item = findItem(this.view.state.doc, 0, this.current.pos);
    if (!item) return null;
    const [lo, hi] = groupRange(item.list, item.index, this.opts.sinkChecked());
    const listEl = this.view.nodeDOM(item.listPos) as HTMLElement | null;
    if (!listEl) return null;
    const lis = Array.from(listEl.children).filter((n) => n.tagName === "LI") as HTMLElement[];
    return { item, lo, hi, lis, listEl };
  }

  /** The block (with its section) being dragged, and the slots it may go to. */
  private blockContext() {
    if (!this.current) return null;
    const doc = this.view.state.doc;
    const index = indexAtPos(doc, this.current.pos);
    if (index < 0) return null;
    const [start, end] = blockSpan(doc, index);
    const { els, first } = this.blocks();
    return { start, end, els, first };
  }

  /** Starts a drag: fades what's moving. */
  private lift(from: number, to: number) {
    document.body.classList.add("list-dragging");
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: { from, to } }));
  }

  private showLine(y: number, left: number, width: number) {
    const c = this.container.getBoundingClientRect();
    this.line.style.top = `${y - c.top - 1}px`;
    this.line.style.left = `${left - c.left}px`;
    this.line.style.width = `${width}px`;
    this.line.classList.add("visible");
  }

  private onMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId || !this.current) return;
    if (!d.active && Math.abs(e.clientY - d.startY) < 4) return;
    const c = this.container.getBoundingClientRect();
    if (this.current.kind === "item") {
      const ctx = this.itemContext();
      if (!ctx) return;
      if (!d.active) {
        d.active = true;
        this.lift(ctx.item.pos, ctx.item.pos + ctx.item.node.nodeSize);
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
      const ref = ctx.lis[Math.min(slot, ctx.lis.length - 1)].getBoundingClientRect();
      const list = ctx.listEl.getBoundingClientRect();
      this.showLine(slot < ctx.lis.length ? ref.top : ref.bottom, list.left, list.width);
    } else {
      const ctx = this.blockContext();
      if (!ctx) return;
      if (!d.active) {
        d.active = true;
        const doc = this.view.state.doc;
        this.lift(posOfIndex(doc, ctx.start), posOfIndex(doc, ctx.end));
      }
      // Slot k = "before block k", anywhere below the title.
      let slot = ctx.els.length;
      for (let k = ctx.first; k < ctx.els.length; k++) {
        const r = ctx.els[k].getBoundingClientRect();
        if (e.clientY < r.top + r.height / 2) {
          slot = k;
          break;
        }
      }
      d.slot = slot;
      const ed = this.view.dom.getBoundingClientRect();
      const y =
        slot < ctx.els.length
          ? ctx.els[slot].getBoundingClientRect().top - 3
          : ctx.els[ctx.els.length - 1].getBoundingClientRect().bottom + 3;
      this.showLine(y, ed.left, ed.width);
    }
    this.handle.style.top = `${e.clientY - c.top - 11}px`;
  };

  private onUp = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const current = this.current;
    if (d.active && current && d.slot !== null) {
      const tr = this.view.state.tr.setMeta(handleKey, { drag: null });
      if (current.kind === "item") {
        const ctx = this.itemContext();
        if (ctx) moveTo(tr, ctx.item, d.slot > ctx.item.index ? d.slot - 1 : d.slot);
      } else {
        const ctx = this.blockContext();
        if (ctx) moveSpan(tr, ctx.start, ctx.end, d.slot);
      }
      this.view.dispatch(tr);
      this.endDrag();
    } else if (d.active) {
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
      this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: null }));
    }
    this.place();
  };
}

/** Exposed for the format bar: the flag of the item holding the cursor. */
export function currentItemPriority(state: EditorState): Priority | null | undefined {
  const item = findItem(state.doc, state.selection.from);
  return item ? ((item.node.attrs.priority as Priority | null) ?? null) : undefined;
}
