/**
 * The grip beside list items and blocks, and touch gestures (docs/ux-plan.md §6.3):
 *  - One floating grip beside the hovered item or block (or the item holding the cursor, which is how it
 *    shows on touch screens). Click or tap it for the item's menu.
 *  - Drag it: the item lifts off the page as a card that follows the pointer, and the lines around it
 *    slide aside to open a gap where it will land; on release it glides into place. Items stay within
 *    their group (flagged, unflagged, checked). Holding near the top or bottom of the note scrolls it;
 *    Escape puts it back. Something taller than half the note zooms the note out while it's dragged. With
 *    several lines selected, the grip of any of them moves them all.
 *  - From the keyboard (Move Item with Arrow Keys, or Space on a focused grip): Space picks the item up, ↑/↓ move
 *    it with a drop line, Space or Return drops it, Escape puts it back.
 *  - On touch screens: long-press a checkbox to drag its item; swipe an item right to indent it and left
 *    to outdent it.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { liftListItem, sinkListItem } from "@tiptap/pm/schema-list";
import type { EditorView } from "@tiptap/pm/view";
import { findItem, groupRange, handleKey, itemPosOf, ITEM_TYPES, moveTo, reorderList, type DragState, type ListToolsOptions } from "./listTools";
import { haptic } from "./haptics";
import { blockAtPos, cursorBlock } from "./blocks";

const touchScreen = window.matchMedia("(pointer: coarse)");
/** Distance from an item's top to the middle of its first line of text. */
const FIRST_LINE_MIDDLE = 13;
/** Holding a checkbox this long (ms) picks its item up. */
const LONG_PRESS = 450;
/** A swipe this long (px) indents or outdents. */
const SWIPE = 56;
/** Swipes don't start this close to the screen's left edge (the system's back swipe), and the grip stays this far from it. */
const EDGE = 16;
/** A drag this close (px) to the pane's top or bottom scrolls it, at up to MAX_SPEED px a frame. */
const SCROLL_EDGE = 72;
const MAX_SPEED = 22;
/** How long (ms) a dropped card takes to glide into place, and the note to zoom. */
const SETTLE_MS = 200;
const ZOOM_MS = 220;
/** Zoom out when what's dragged is taller than this share of the visible note. */
const ZOOM_WHEN = 0.5;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * What a drag moves: lines [start, end) of `els` (the note's top-level blocks, or the items of one list),
 * which may land before any line in [lo, hi] (hi = els.length: the end). The layout is measured once, when
 * the drag starts, in the scroll pane's content coordinates, so lines sliding aside don't disturb it.
 */
interface DragPlan {
  els: HTMLElement[];
  start: number;
  end: number;
  lo: number;
  hi: number;
  /** tops[k]: where line k starts; tops[n]: where one past the last would start. */
  tops: number[];
  mids: number[];
  /** The document position where line k starts (k = n: the end). */
  posAt: (k: number) => number;
  /** The list the lines are in, or -1 for the note's blocks. */
  listPos: number;
  /** For items, the list element: the lifted copy is drawn in one like it. */
  listEl: HTMLElement | null;
}

interface DragSession {
  pointerId: number;
  startY: number;
  lastY: number;
  active: boolean;
  /** Released: the card is gliding into place. */
  settling: boolean;
  slot: number | null;
  plan: DragPlan | null;
  ghost: HTMLElement | null;
  /** The pointer's distance below the card's top, unzoomed. */
  grab: number;
  frame: number;
  /** The note when the drag began: the drop only lands if it's still the same. */
  doc: PMNode;
  /** The note changed under the drag, which is being put back. */
  stale: boolean;
  settleTimer: number;
}

const views = new WeakMap<EditorView, HandleView>();

/** Picks up the item holding the cursor, to move with the arrow keys. */
export function pickUpItem(view: EditorView): boolean {
  return views.get(view)?.pickUpAtCursor() ?? false;
}

/** What an item is called when telling a screen reader about it. */
const nameOf = (text: string | undefined) => (text?.trim() ? `"${text.trim().slice(0, 60)}"` : "Empty line");

const isItem = (el: HTMLElement) => el.tagName === "LI";

/** Distance from a block's top to the middle of its first line. */
function firstLineMiddle(el: HTMLElement): number {
  if (el.tagName === "HR") return el.getBoundingClientRect().height / 2;
  const cs = getComputedStyle(el);
  const lh = parseFloat(cs.lineHeight);
  return parseFloat(cs.paddingTop) + (Number.isFinite(lh) ? lh : parseFloat(cs.fontSize) * 1.2) / 2;
}

export class HandleView {
  private handle = document.createElement("button");
  private line = document.createElement("div");
  private status = document.createElement("div");
  private container: HTMLElement;
  /** The note's scrolling pane. */
  private area: HTMLElement;
  /** The note's zoom while something tall is dragged: scale, its top in content coordinates, the animation. */
  private zoom = { s: 1, top: 0, frame: 0 };
  private hoverLi: HTMLElement | null = null;
  private current: { li: HTMLElement; pos: number } | null = null;
  private drag: DragSession | null = null;
  /** Picked up from the keyboard: the place it will drop into. */
  private kb: { target: number } | null = null;
  /** A touch on a checkbox that becomes a drag if it's held. */
  private press: { pointerId: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /** After a long-press drag, the click the touch ends with mustn't tick the checkbox. */
  private swallowClick = false;
  private swipe: {
    li: HTMLElement;
    x0: number;
    y0: number;
    t0: number;
    horizontal: boolean;
    dx: number;
    anim: Animation | null;
    crossed: boolean;
  } | null = null;

  constructor(
    private view: EditorView,
    private opts: ListToolsOptions,
  ) {
    views.set(view, this);
    this.container = view.dom.parentElement!;
    this.area = (view.dom.closest(".editor-scroll") as HTMLElement | null) ?? this.container;
    // The handle and drop line are placed relative to the container. (Not via a class: React owns the
    // container's className and would drop one added here.)
    if (getComputedStyle(this.container).position === "static") this.container.style.position = "relative";
    this.handle.type = "button";
    this.handle.className = "li-handle";
    this.handle.setAttribute("aria-label", "Drag to reorder, or click for options");
    this.handle.setAttribute("aria-keyshortcuts", "Space");
    this.handle.title = "Drag to reorder · Click for options · Space to move with the arrow keys";
    this.handle.innerHTML =
      '<svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">' +
      [3, 8, 13].map((y) => `<circle cx="2.5" cy="${y}" r="1.4"/><circle cx="7.5" cy="${y}" r="1.4"/>`).join("") +
      "</svg>";
    this.line.className = "li-drop-line";
    this.status.className = "sr-only";
    this.status.setAttribute("role", "status");
    this.status.setAttribute("aria-live", "assertive");
    this.container.append(this.handle, this.line, this.status);

    view.dom.addEventListener("mousemove", this.onHover);
    this.container.addEventListener("mouseleave", this.onLeave);
    this.handle.addEventListener("mousedown", (e) => {
      if (document.activeElement !== this.handle) e.preventDefault(); // keep the editor's focus
    });
    this.handle.addEventListener("pointerdown", this.onDown);
    this.handle.addEventListener("keydown", this.onKey);
    this.handle.addEventListener("keyup", (e) => e.key === " " && e.preventDefault());
    this.handle.addEventListener("click", this.onKeyClick);
    this.handle.addEventListener("blur", this.onBlur);
    view.dom.addEventListener("pointerdown", this.onPress);
    view.dom.addEventListener("pointermove", this.onPressMove);
    view.dom.addEventListener("pointerup", this.clearPress);
    view.dom.addEventListener("pointercancel", this.clearPress);
    view.dom.addEventListener("click", this.onClickCapture, true);
    view.dom.addEventListener("touchstart", this.onTouchStart, { passive: true });
    view.dom.addEventListener("touchmove", this.onTouchMove, { passive: false });
    view.dom.addEventListener("touchend", this.onTouchEnd);
    view.dom.addEventListener("touchcancel", this.onTouchEnd);
    this.place();
  }

  update(_view: EditorView, prev: EditorState) {
    const d = this.drag;
    if (!d) {
      if (!this.kb) this.place();
      return;
    }
    // The note changed under a drag (a synced edit): what was measured is out of date, so the drag is
    // put back. Not from inside this update, which ProseMirror is in the middle of.
    if (!d.active || d.settling || d.stale || prev.doc === this.view.state.doc) return;
    if (!prev.doc.eq(this.view.state.doc)) {
      d.stale = true;
      setTimeout(() => this.drag === d && this.settle(false));
    } else {
      // Replaced with the same content (a sync echo): positions still hold, but the decorations hiding
      // the original were mapped away. Put them back.
      setTimeout(() => {
        if (this.drag !== d || d.settling || !d.plan) return;
        d.doc = this.view.state.doc;
        d.slot = null;
        this.follow();
      });
    }
  }

  destroy() {
    views.delete(this.view);
    this.cleanup(false);
    this.setZoom(1);
    this.clearPress();
    this.view.dom.removeEventListener("mousemove", this.onHover);
    this.container.removeEventListener("mouseleave", this.onLeave);
    this.view.dom.removeEventListener("pointerdown", this.onPress);
    this.view.dom.removeEventListener("pointermove", this.onPressMove);
    this.view.dom.removeEventListener("pointerup", this.clearPress);
    this.view.dom.removeEventListener("pointercancel", this.clearPress);
    this.view.dom.removeEventListener("click", this.onClickCapture, true);
    this.view.dom.removeEventListener("touchstart", this.onTouchStart);
    this.view.dom.removeEventListener("touchmove", this.onTouchMove);
    this.view.dom.removeEventListener("touchend", this.onTouchEnd);
    this.view.dom.removeEventListener("touchcancel", this.onTouchEnd);
    this.handle.remove();
    this.line.remove();
    this.status.remove();
  }

  // ---- Placing the grip ----

  private onHover = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    const li = t.closest?.("li");
    let next = li && this.view.dom.contains(li) ? (li as HTMLElement) : null;
    // Outside a list: the paragraph, heading, quote, code block or divider (with a mouse only: a phone
    // has no margin to put the grip in).
    if (!next && !touchScreen.matches) next = this.blockEl(t);
    if (next !== this.hoverLi) {
      this.hoverLi = next;
      if (!this.drag && !this.kb) this.place();
    }
  };

  private onLeave = () => {
    this.hoverLi = null;
    if (!this.drag && !this.kb) this.place();
  };

  /** The top-level block (not a list) an element is in. */
  private blockEl(el: HTMLElement | null): HTMLElement | null {
    while (el && el.parentElement !== this.view.dom) el = el.parentElement;
    // (Whether it's really one of the note's blocks is checked when the grip is placed.)
    return !el || el.tagName === "UL" || el.tagName === "OL" ? null : el;
  }

  /** Where the item or block an element shows is in the document. */
  private unitPos(el: HTMLElement): number | null {
    if (isItem(el)) return itemPosOf(this.view, el);
    let pos = 0;
    for (let i = 0; i < this.view.state.doc.childCount; i++) {
      if (this.view.nodeDOM(pos) === el) return pos;
      pos += this.view.state.doc.child(i).nodeSize;
    }
    return null;
  }

  /** Puts the grip on `held`, or else on the item the keyboard, the mouse or the cursor is on. */
  private place(held?: { li: HTMLElement; pos: number }) {
    const { state } = this.view;
    const focused = document.activeElement === this.handle;
    let target = held ?? null;
    if (!target && this.view.editable) {
      // While the grip has keyboard focus it stays with its item.
      if (focused && this.current?.li.isConnected) {
        const pos = this.unitPos(this.current.li);
        if (pos !== null) target = { li: this.current.li, pos };
      }
      if (!target && this.hoverLi && this.hoverLi.isConnected) {
        const pos = this.unitPos(this.hoverLi);
        if (pos !== null) target = { li: this.hoverLi, pos };
      }
      if (!target && (this.view.hasFocus() || focused)) {
        const item = findItem(state.doc, state.selection.from);
        const li = item && (this.view.nodeDOM(item.pos) as HTMLElement | null);
        if (item && li) target = { li, pos: item.pos };
      }
    }
    this.current = target;
    if (!target || !target.li.getClientRects().length) {
      this.handle.classList.remove("visible");
      return;
    }
    const c = this.container.getBoundingClientRect();
    const li = target.li.getBoundingClientRect();
    if (isItem(target.li)) {
      const list = target.li.parentElement!.getBoundingClientRect();
      // With a mouse it sits in the margin left of the list. A phone has no such margin (it would be at
      // the screen edge, where swipes go), so there it sits in the item's own indent, over its bullet.
      const left = touchScreen.matches ? Math.max(EDGE, li.left - this.handle.offsetWidth - 2) : list.left - 22;
      this.handle.style.left = `${left - c.left}px`;
      this.handle.style.top = `${li.top - c.top + FIRST_LINE_MIDDLE - this.handle.offsetHeight / 2}px`;
    } else {
      // Left of the block, and left of a heading's fold chevron.
      const gutter = target.li.querySelector(":scope > .fold-chev") ? 42 : 22;
      this.handle.style.left = `${li.left - gutter - c.left}px`;
      this.handle.style.top = `${li.top - c.top + firstLineMiddle(target.li) - this.handle.offsetHeight / 2}px`;
    }
    this.handle.classList.add("visible");
  }

  /** The items this one may be dropped among: siblings in the same flag/checked group. */
  private dragContext() {
    if (!this.current) return null;
    if (!isItem(this.current.li)) {
      // A top-level block moves among all the note's blocks.
      const doc = this.view.state.doc;
      const b = blockAtPos(doc, this.current.pos);
      const lis = this.lineEls(-1);
      if (!b || !lis) return null;
      const item = { pos: b.pos, node: b.node, listPos: -1, list: doc, index: b.index };
      return { item, lo: 0, hi: doc.childCount - 1, lis, listEl: this.view.dom };
    }
    const item = findItem(this.view.state.doc, 0, this.current.pos);
    if (!item) return null;
    const [lo, hi] = groupRange(item.list, item.index, this.opts.sinkChecked());
    const listEl = this.view.nodeDOM(item.listPos) as HTMLElement | null;
    const lis = this.lineEls(item.listPos);
    if (!listEl || !lis) return null;
    return { item, lo, hi, lis, listEl };
  }

  /** The elements showing the children of the list at `listPos` (-1: the note's blocks), from the document. */
  private lineEls(listPos: number): HTMLElement[] | null {
    const list = listPos < 0 ? this.view.state.doc : this.view.state.doc.nodeAt(listPos);
    if (!list) return null;
    const els: HTMLElement[] = [];
    let p = listPos + 1;
    for (let i = 0; i < list.childCount; i++) {
      const el = this.view.nodeDOM(p) as HTMLElement | null;
      if (!el) return null;
      els.push(el);
      p += list.child(i).nodeSize;
    }
    return els;
  }

  private announce(text: string) {
    this.status.textContent = "";
    // A fresh node, so the same words said twice are read twice.
    requestAnimationFrame(() => (this.status.textContent = text));
  }

  // ---- Dragging with a pointer ----

  private onDown = (e: PointerEvent) => {
    if (!this.current || e.button !== 0 || this.kb) return;
    e.preventDefault();
    // Still gliding into place from the last drop: land it now, so this press isn't lost.
    if (this.drag?.settling) {
      window.clearTimeout(this.drag.settleTimer);
      this.finish(this.drag.slot !== this.drag.plan?.start ? this.drag.slot : null, false);
    } else if (this.drag) {
      this.cleanup();
    }
    if (this.current) this.begin(e.pointerId, e.clientY);
  };

  /** Watches a press on the grip: moving makes it a drag; letting go without moving opens the menu. */
  private begin(pointerId: number, y: number) {
    this.stopZoom();
    try {
      this.handle.setPointerCapture(pointerId);
    } catch {
      // Not essential: the window's listeners see the pointer wherever it goes.
    }
    this.drag = {
      pointerId,
      startY: y,
      lastY: y,
      active: false,
      settling: false,
      slot: null,
      plan: null,
      ghost: null,
      grab: 0,
      frame: 0,
      doc: this.view.state.doc,
      stale: false,
      settleTimer: 0,
    };
    // On the window, not the grip: letting go anywhere (even outside the window, or after the grip has lost
    // the pointer) must end the drag.
    window.addEventListener("pointermove", this.onMove, true);
    window.addEventListener("pointerup", this.onUp, true);
    window.addEventListener("pointercancel", this.onCancel, true);
    window.addEventListener("blur", this.onCancel);
    window.addEventListener("keydown", this.onEscape, true);
  }

  private onMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId || d.settling || d.stale) return;
    d.lastY = e.clientY;
    if (!d.active && (Math.abs(e.clientY - d.startY) < 4 || !this.lift(e.clientY))) return;
    this.follow();
  };

  /** Starts the drag: a copy of what moves lifts off the page. False if there's nothing to move. */
  private lift(clientY: number): boolean {
    const d = this.drag;
    const plan = d && this.makePlan();
    if (!d || !plan) return false;
    d.active = true;
    d.plan = plan;
    this.zoom.top = this.contentY(this.container.getBoundingClientRect().top);
    const { ghost, grab } = this.makeGhost(plan, d.startY);
    d.ghost = ghost;
    d.grab = grab;
    document.body.classList.add("list-dragging");
    this.handle.classList.add("dragging");
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: this.dragState(plan, null) }));
    haptic.lift();
    // Taller than half the visible note: zoom out, to see where it can go.
    const r = this.area.getBoundingClientRect();
    const visible = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    const height = plan.tops[plan.end] - plan.tops[plan.start];
    if (height > visible * ZOOM_WHEN) {
      const target = Math.max(0.5, Math.min(0.85, (visible * 0.5) / height));
      ghost.style.maxHeight = `${(window.innerHeight * 0.6) / target}px`;
      this.animateZoom(target, this.toLayout(this.contentY(clientY)), clientY);
    } else if (height > window.innerHeight * 0.45) {
      ghost.classList.add("tall");
    }
    d.frame = requestAnimationFrame(this.tick);
    return true;
  }

  private dragState(p: DragPlan, shift: DragState["shift"]): DragState {
    return { from: p.posAt(p.start), to: p.posAt(p.end), lifted: true, shift };
  }

  /** A position in the scroll pane's content, which doesn't change as it scrolls. */
  private contentY(clientY: number) {
    return clientY - this.area.getBoundingClientRect().top + this.area.scrollTop;
  }

  /**
   * What the grip's drag moves: its item (within its group) or block. With a selection across several lines,
   * the grip of one of them moves them all: blocks, or items of one list in one group.
   */
  private makePlan(): DragPlan | null {
    const cur = this.current;
    const blocks = this.lineEls(-1);
    if (!cur || !blocks) return null;
    const { doc, selection: sel } = this.view.state;
    const posIn = (listPos: number, list: PMNode) => (k: number) => {
      let p = listPos + 1;
      for (let i = 0; i < k; i++) p += list.child(i).nodeSize;
      return p;
    };
    const blockPos = posIn(-1, doc);

    if (!sel.empty) {
      const fi = sel.$from.index(0);
      // A selection that ends right at the start of a block doesn't take it.
      const toIdx = sel.$to.depth > 0 && sel.$to.pos === sel.$to.start(1) ? sel.$to.index(0) - 1 : sel.$to.index(0);
      const ti = Math.min(toIdx, doc.childCount - 1);
      const at = doc.resolve(cur.pos).index(0);
      if (ti > fi && at >= fi && at <= ti) return this.measure(blocks, fi, ti + 1, 0, blocks.length, blockPos, -1, null);
    }

    if (isItem(cur.li)) {
      const item = findItem(doc, 0, cur.pos);
      const lis = item && this.lineEls(item.listPos);
      const listEl = item && (this.view.nodeDOM(item.listPos) as HTMLElement | null);
      if (!item || !lis || !listEl) return null;
      const [lo, hi] = groupRange(item.list, item.index, this.opts.sinkChecked());
      const itemPos = posIn(item.listPos, item.list);
      let start = item.index;
      let end = item.index + 1;
      if (!sel.empty && sel.from > item.listPos && sel.to < item.listPos + item.list.nodeSize) {
        let fi = -1;
        let ti = -1;
        for (let k = 0; k < item.list.childCount; k++) {
          const a = itemPos(k);
          if (sel.from < a + item.list.child(k).nodeSize && sel.to > a) {
            if (fi < 0) fi = k;
            ti = k;
          }
        }
        if (ti > fi && fi >= lo && ti <= hi && item.index >= fi && item.index <= ti) {
          start = fi;
          end = ti + 1;
        }
      }
      return this.measure(lis, start, end, lo, hi + 1, itemPos, item.listPos, listEl);
    }

    const b = blockAtPos(doc, cur.pos);
    return b ? this.measure(blocks, b.index, b.index + 1, 0, blocks.length, blockPos, -1, null) : null;
  }

  /** Measures the lines a drag moves among. */
  private measure(
    els: HTMLElement[],
    start: number,
    end: number,
    lo: number,
    hi: number,
    posAt: (k: number) => number,
    listPos: number,
    listEl: HTMLElement | null,
  ): DragPlan {
    const n = els.length;
    const boxes = els.map((el) => (el.getClientRects().length ? el.getBoundingClientRect() : null));
    const tops: number[] = [];
    const bottoms: number[] = [];
    for (let k = 0; k < n; k++) {
      const r = boxes[k];
      if (r) {
        tops.push(this.contentY(r.top));
        bottoms.push(this.contentY(r.bottom));
      } else {
        // Folded away: no height, where the line before it ends (or the next one starts).
        const next = boxes.slice(k).find(Boolean);
        const y = k ? bottoms[k - 1] : next ? this.contentY(next.top) : 0;
        tops.push(y);
        bottoms.push(y);
      }
    }
    // One past the last: its bottom, plus the usual gap between lines.
    const gap = end < n ? tops[end] - bottoms[end - 1] : 0;
    tops.push(bottoms[n - 1] + Math.max(0, gap));
    const mids = bottoms.map((b, k) => (tops[k] + b) / 2);
    return { els, start, end, lo, hi, tops, mids, posAt, listPos, listEl };
  }

  /** Content y → the note's own (unzoomed) layout y, and back. */
  private toLayout(y: number) {
    return this.zoom.top + (y - this.zoom.top) / this.zoom.s;
  }
  private toVisual(y: number) {
    return this.zoom.top + (y - this.zoom.top) * this.zoom.s;
  }

  /** Shrinks the note from its top centre; a negative margin shrinks the scroll range to match. */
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

  /** Animates the zoom to `target`, keeping the note's layout point `anchorY` at `clientY` on screen. */
  private animateZoom(target: number, anchorY: number, clientY: number) {
    this.stopZoom();
    const from = this.zoom.s;
    if (from === target) return;
    const start = performance.now();
    const duration = reducedMotion() ? 0 : ZOOM_MS;
    const step = (now: number) => {
      const t = duration ? Math.min(1, (now - start) / duration) : 1;
      this.setZoom(t === 1 ? target : from + (target - from) * (1 - Math.pow(1 - t, 3)));
      this.area.scrollTop = this.toVisual(anchorY) - (clientY - this.area.getBoundingClientRect().top);
      this.follow();
      this.zoom.frame = t < 1 ? requestAnimationFrame(step) : 0;
    };
    this.zoom.frame = requestAnimationFrame(step);
  }

  private padY = 6;

  /** A lifted copy of what's dragged, which follows the pointer. */
  private makeGhost(plan: DragPlan, clientY: number) {
    // Outside the note (which may be zoomed), in a host with the note's classes, so the copy looks the same.
    const host = document.createElement("div");
    host.className = this.container.className + " block-ghost-host";
    host.classList.remove("live"); // no check-off animations playing again in the copy
    // The open folder's ink, which is set further up than the host will be.
    host.style.setProperty("--accent", getComputedStyle(this.view.dom).getPropertyValue("--accent"));
    const ghost = document.createElement("div");
    ghost.className = "block-ghost";
    const inner = document.createElement("div");
    inner.className = this.view.dom.className + " block-ghost-inner";
    let holder: HTMLElement = inner;
    if (plan.listEl) {
      holder = plan.listEl.cloneNode(false) as HTMLElement;
      holder.classList.remove("li-shifted", "li-lifted");
      holder.removeAttribute("style");
      inner.append(holder);
    }
    for (let k = plan.start; k < plan.end; k++) {
      const clone = plan.els[k].cloneNode(true) as HTMLElement;
      clone.classList.remove("li-lifted", "li-shifted");
      clone.style.transform = "";
      holder.append(clone);
    }
    ghost.append(inner);
    host.append(ghost);

    const first = plan.els[plan.start].getBoundingClientRect();
    const box = (plan.listEl ?? this.view.dom).getBoundingClientRect();
    const note = this.container.getBoundingClientRect();
    const PAD_X = 12;
    const left = box.left - PAD_X;
    ghost.style.left = `${left}px`;
    ghost.style.width = `${box.width + PAD_X * 2}px`;
    ghost.style.padding = `${this.padY}px ${PAD_X}px`;
    // Zoom shrinks the note toward its centre line, so the copy shrinks about the same line.
    ghost.style.transformOrigin = `${note.left + note.width / 2 - left}px 0`;
    const top = first.top - this.padY;
    ghost.style.top = `${top}px`;
    document.body.append(host);
    // Lifted on the next frame, so the scale and shadow animate.
    requestAnimationFrame(() => ghost.classList.add("lifted"));
    return { ghost, grab: clientY - top };
  }

  /** Moves the lifted copy to the pointer and works out where it would land. */
  private follow() {
    const d = this.drag;
    if (!d?.active || !d.plan || !d.ghost || d.settling || d.stale) return;
    d.ghost.style.top = `${d.lastY - d.grab * this.zoom.s}px`;
    const p = d.plan;
    const y = this.toLayout(this.contentY(d.lastY));
    let slot = p.els.length;
    for (let k = 0; k < p.els.length; k++) {
      if (y < p.mids[k]) {
        slot = k;
        break;
      }
    }
    slot = Math.max(p.lo, Math.min(p.hi, slot));
    // Anywhere over what's dragged itself means "stay put".
    if (slot >= p.start && slot <= p.end) slot = p.start;
    if (slot === d.slot) return;
    if (d.slot !== null) haptic.tick();
    d.slot = slot;
    const height = p.tops[p.end] - p.tops[p.start];
    let shift: DragState["shift"] = null;
    if (slot > p.end) shift = { from: p.posAt(p.end), to: p.posAt(slot), dy: -height };
    else if (slot < p.start) shift = { from: p.posAt(slot), to: p.posAt(p.start), dy: height };
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: this.dragState(p, shift) }));
  }

  /** Every frame of a drag: near the pane's top or bottom, scroll it, faster closer to the edge. */
  private tick = () => {
    const d = this.drag;
    if (!d?.active || d.settling) return;
    const r = this.area.getBoundingClientRect();
    const top = Math.max(r.top, 0);
    const bottom = Math.min(r.bottom, window.innerHeight);
    let v = 0;
    if (d.lastY < top + SCROLL_EDGE) v = -Math.min(1, (top + SCROLL_EDGE - d.lastY) / SCROLL_EDGE);
    else if (d.lastY > bottom - SCROLL_EDGE) v = Math.min(1, (d.lastY - (bottom - SCROLL_EDGE)) / SCROLL_EDGE);
    if (v && !this.zoom.frame) {
      const before = this.area.scrollTop;
      this.area.scrollTop += Math.sign(v) * Math.max(1, v * v * MAX_SPEED);
      if (this.area.scrollTop !== before) this.follow();
    }
    d.frame = requestAnimationFrame(this.tick);
  };

  private onEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.drag?.active || this.drag.settling) return;
    e.preventDefault();
    e.stopPropagation();
    this.settle(false);
  };

  private onCancel = (e: Event) => {
    const d = this.drag;
    if (!d || (e instanceof PointerEvent && e.pointerId !== d.pointerId)) return;
    if (!d.active) this.cleanup();
    else if (!d.settling) this.settle(false);
  };

  private onUp = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId || d.settling) return;
    if (d.active) {
      d.lastY = e.clientY;
      this.follow();
      this.settle(!d.stale && d.slot !== null && d.slot !== d.plan?.start);
    } else {
      const current = this.current;
      this.cleanup();
      if (current) this.opts.onOpenMenu(current.pos, this.handle.getBoundingClientRect());
    }
  };

  /** Glides the copy into its gap (or back to where it came from), then makes the move. */
  private settle(commit: boolean) {
    const d = this.drag;
    if (!d?.active || !d.plan || !d.ghost || d.settling) return this.cleanup();
    d.settling = true;
    cancelAnimationFrame(d.frame);
    const p = d.plan;
    const slot = commit ? d.slot! : p.start;
    if (!commit && d.slot !== p.start && !d.stale) {
      // The lines slide back as the copy returns.
      this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: this.dragState(p, null) }));
    }
    const landing = slot > p.end ? p.tops[p.start] + p.tops[slot] - p.tops[p.end] : slot < p.start ? p.tops[slot] : p.tops[p.start];
    const clientTop = this.toVisual(landing) - this.area.scrollTop + this.area.getBoundingClientRect().top;
    d.ghost.classList.remove("lifted");
    d.ghost.classList.add("settling");
    d.ghost.style.top = `${clientTop - this.padY * this.zoom.s}px`;
    d.settleTimer = window.setTimeout(() => this.finish(commit ? slot : null), reducedMotion() ? 0 : SETTLE_MS);
  }

  /** Makes the move (if the note is as it was when the drag began) and ends the drag. */
  private finish(slot: number | null, unzoom = true) {
    const d = this.drag;
    if (!d) return;
    const p = d.plan;
    // Where the dropped lines sit, to keep them in place on screen while zooming back in.
    let anchor: { y: number; clientY: number } | null = null;
    try {
      // Stop the sliding first, so the gap doesn't animate shut once the move lands.
      document.body.classList.remove("list-dragging");
      const tr = this.view.state.tr.setMeta(handleKey, { drag: null });
      if (p && slot !== null && !d.stale && this.view.state.doc.eq(d.doc)) {
        const list = p.listPos < 0 ? tr.doc : tr.doc.nodeAt(p.listPos);
        if (list) {
          const order = Array.from({ length: list.childCount }, (_, i) => i);
          const moving = order.splice(p.start, p.end - p.start);
          order.splice(slot > p.end ? slot - moving.length : slot, 0, ...moving);
          reorderList(tr, p.listPos, order);
        }
      }
      if (p && this.zoom.s !== 1) {
        const s = slot ?? p.start;
        const y = s > p.end ? p.tops[p.start] + p.tops[s] - p.tops[p.end] : s < p.start ? p.tops[s] : p.tops[p.start];
        anchor = { y, clientY: this.toVisual(y) - this.area.scrollTop + this.area.getBoundingClientRect().top };
      }
      this.view.dispatch(tr);
    } catch (err) {
      console.error("Drag drop failed", err);
    } finally {
      // Whatever happened, never leave the copy (or hidden lines) behind.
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
    document.querySelectorAll(".block-ghost-host").forEach((el) => el.remove());
    window.removeEventListener("pointermove", this.onMove, true);
    window.removeEventListener("pointerup", this.onUp, true);
    window.removeEventListener("pointercancel", this.onCancel, true);
    window.removeEventListener("blur", this.onCancel);
    window.removeEventListener("keydown", this.onEscape, true);
    this.line.classList.remove("visible");
    this.handle.classList.remove("dragging");
    document.body.classList.remove("list-dragging");
    if (dispatch && handleKey.getState(this.view.state) != null) this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: null }));
    if (dispatch) this.place();
  };

  private showLine(listEl: HTMLElement, y: number) {
    const c = this.container.getBoundingClientRect();
    const list = listEl.getBoundingClientRect();
    this.line.style.top = `${y - c.top - 1}px`;
    this.line.style.left = `${list.left - c.left}px`;
    this.line.style.width = `${list.width}px`;
    this.line.classList.add("visible");
  }

  // ---- Moving with the keyboard ----

  private noun = () => (this.current && !isItem(this.current.li) ? "block" : "item");
  /** An item's own first line, or a block's text. */
  private textOf = (node: import("@tiptap/pm/model").Node) => (node.type.name === "listItem" || node.type.name === "taskItem" ? node.firstChild?.textContent : node.textContent);

  /** Puts the grip on the item holding the cursor, focuses it and picks the item up. */
  pickUpAtCursor(): boolean {
    const { state } = this.view;
    const unit = findItem(state.doc, state.selection.from) ?? cursorBlock(state);
    const li = unit && (this.view.nodeDOM(unit.pos) as HTMLElement | null);
    if (!unit || !li) return false;
    this.current = { li, pos: unit.pos };
    this.handle.focus({ preventScroll: true });
    this.place();
    return this.pickUp();
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === " " || (e.key === "Enter" && this.kb)) {
      if (this.kb) this.drop();
      else this.pickUp();
    } else if (this.kb && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      this.shift(e.key === "ArrowUp" ? -1 : 1);
    } else if (e.key === "Escape") {
      if (this.kb) this.cancelPick();
      else this.view.focus();
    } else {
      if (e.key === "Tab" && this.kb) this.cancelPick();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  /** Return on the grip (a click with no pointer) opens the item menu. */
  private onKeyClick = (e: MouseEvent) => {
    if (e.detail !== 0 || this.kb || !this.current) return;
    this.opts.onOpenMenu(this.current.pos, this.handle.getBoundingClientRect());
  };

  private onBlur = () => {
    if (this.kb) this.cancelPick();
    this.place();
  };

  private pickUp(): boolean {
    const ctx = this.dragContext();
    if (!ctx) return false;
    this.kb = { target: ctx.item.index };
    this.handle.classList.add("lifted");
    const pos = ctx.item.pos;
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: { from: pos, to: pos + ctx.item.node.nodeSize, lifted: false, shift: null } }));
    haptic.lift();
    this.announce(
      `Picked up ${nameOf(this.textOf(ctx.item.node))}, ${this.noun()} ${ctx.item.index + 1} of ${ctx.lis.length}. ` +
        "Use the up and down arrow keys to move it, Space to drop it, or Escape to put it back.",
    );
    return true;
  }

  private shift(by: number) {
    const ctx = this.dragContext();
    if (!ctx || !this.kb) return;
    const target = Math.max(ctx.lo, Math.min(ctx.hi, this.kb.target + by));
    if (target === this.kb.target) {
      const why = this.noun() === "item" && ctx.lo > 0 ? ": flagged and checked items keep to their own part of the list" : "";
      this.announce(by < 0 ? `It can't go higher${why}.` : "It can't go lower.");
      return;
    }
    this.kb.target = target;
    haptic.tick();
    if (target === ctx.item.index) this.line.classList.remove("visible");
    else {
      const r = ctx.lis[target].getBoundingClientRect();
      this.showLine(ctx.listEl, target < ctx.item.index ? r.top : r.bottom);
    }
    this.announce(`${this.noun() === "item" ? "Item" : "Block"} ${target + 1} of ${ctx.lis.length}.`);
  }

  private drop() {
    const ctx = this.dragContext();
    const target = this.kb?.target;
    this.kb = null;
    this.handle.classList.remove("lifted");
    this.line.classList.remove("visible");
    const tr = this.view.state.tr.setMeta(handleKey, { drag: null });
    if (ctx && target !== undefined) moveTo(tr, ctx.item, target);
    this.view.dispatch(tr);
    if (!ctx || target === undefined) return;
    // Keep the grip on the item in its new place, so it can be moved again.
    const list = ctx.item.listPos < 0 ? this.view.state.doc : this.view.state.doc.nodeAt(ctx.item.listPos);
    if (list) {
      let pos = ctx.item.listPos + 1;
      for (let i = 0; i < target; i++) pos += list.child(i).nodeSize;
      const li = this.view.nodeDOM(pos) as HTMLElement | null;
      if (li) this.current = { li, pos };
    }
    this.place();
    this.announce(`Dropped ${nameOf(this.textOf(ctx.item.node))}, now ${this.noun()} ${target + 1} of ${ctx.lis.length}.`);
  }

  private cancelPick() {
    const ctx = this.dragContext();
    this.kb = null;
    this.handle.classList.remove("lifted");
    this.line.classList.remove("visible");
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { drag: null }));
    this.place();
    if (ctx) this.announce(`${nameOf(this.textOf(ctx.item.node))} is back in its place.`);
  }

  // ---- Touch: long-press a checkbox to drag ----

  private onPress = (e: PointerEvent) => {
    this.swallowClick = false;
    if (e.pointerType !== "touch" || !this.view.editable || this.drag) return;
    const label = (e.target as HTMLElement).closest?.('ul[data-type="taskList"] > li > label');
    const li = label?.parentElement;
    if (!li || !this.view.dom.contains(li)) return;
    this.clearPress();
    const { pointerId, clientX: x, clientY: y } = e;
    this.press = { pointerId, x, y, timer: setTimeout(() => this.liftFromPress(li, pointerId, y), LONG_PRESS) };
  };

  private onPressMove = (e: PointerEvent) => {
    const p = this.press;
    if (p && e.pointerId === p.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) this.clearPress();
  };

  private clearPress = () => {
    if (this.press) clearTimeout(this.press.timer);
    this.press = null;
  };

  private liftFromPress(li: HTMLElement, pointerId: number, y: number) {
    this.press = null;
    const pos = itemPosOf(this.view, li);
    if (pos === null || this.drag) return;
    this.place({ li, pos });
    try {
      // The rest of the touch goes to the grip, which drags as usual.
      this.handle.setPointerCapture(pointerId);
    } catch {
      return; // the finger already lifted
    }
    this.begin(pointerId, y);
    this.swallowClick = true;
    if (!this.lift(y)) this.cleanup();
  }

  private onClickCapture = (e: MouseEvent) => {
    if (!this.swallowClick) return;
    this.swallowClick = false;
    e.preventDefault();
    e.stopPropagation();
  };

  // ---- Touch: swipe right to indent, left to outdent ----

  private onTouchStart = (e: TouchEvent) => {
    this.swipe = null;
    if (e.touches.length !== 1 || !this.view.editable || !this.view.state.selection.empty) return;
    const t = e.touches[0];
    const target = e.target as HTMLElement;
    if (t.clientX < EDGE * 1.5 || target.closest?.("label, .li-fold-row")) return;
    const li = target.closest?.("li");
    if (!li || !this.view.dom.contains(li)) return;
    this.swipe = { li: li as HTMLElement, x0: t.clientX, y0: t.clientY, t0: performance.now(), horizontal: false, dx: 0, anim: null, crossed: false };
  };

  private onTouchMove = (e: TouchEvent) => {
    // A long-press drag owns the touch: the page mustn't scroll under it.
    if (this.drag?.active) {
      e.preventDefault();
      return;
    }
    const s = this.swipe;
    if (!s || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - s.x0;
    const dy = t.clientY - s.y0;
    if (!s.horizontal) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      // Sideways and quick: a swipe. (A slow start is a press, and a drag after it selects text.)
      if (Math.abs(dx) < Math.abs(dy) * 1.5 || performance.now() - s.t0 > 350) {
        this.swipe = null;
        return;
      }
      s.horizontal = true;
      s.anim = s.li.animate([{ transform: "none" }, { transform: "none" }], { duration: 1000, fill: "both" });
      s.anim.pause();
    }
    e.preventDefault();
    s.dx = dx;
    const x = this.rubber(dx);
    (s.anim?.effect as KeyframeEffect | null)?.setKeyframes([{ transform: `translateX(${x}px)` }, { transform: `translateX(${x}px)` }]);
    const crossed = Math.abs(dx) >= SWIPE;
    if (crossed !== s.crossed) {
      s.crossed = crossed;
      if (crossed) haptic.tick();
    }
  };

  private onTouchEnd = () => {
    const s = this.swipe;
    this.swipe = null;
    if (!s?.horizontal) return;
    const x = this.rubber(s.dx);
    s.anim?.cancel();
    const done = s.crossed && this.indent(s.li, s.dx > 0);
    if (!done) s.li.animate([{ transform: `translateX(${x}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  };

  /** The finger's distance, with resistance past the point where the swipe acts. */
  private rubber(dx: number) {
    const a = Math.abs(dx);
    return Math.sign(dx) * (a <= SWIPE ? a : SWIPE + (a - SWIPE) * 0.3);
  }

  /** Indents (or outdents) the item rendered as `li`, leaving the cursor where it was. */
  private indent(li: HTMLElement, deeper: boolean): boolean {
    const pos = itemPosOf(this.view, li);
    if (pos === null) return false;
    const { state } = this.view;
    const node = state.doc.nodeAt(pos)!;
    // Only out of a nested list: a swipe doesn't turn an item into a paragraph (and its sub-items out).
    if (!deeper && !ITEM_TYPES.has(state.doc.resolve(pos).node(-1)?.type.name ?? "")) return false;
    const inside = state.apply(state.tr.setSelection(TextSelection.near(state.doc.resolve(pos + 1))));
    let made: Transaction | null = null;
    (deeper ? sinkListItem(node.type) : liftListItem(node.type))(inside, (t) => (made = t));
    if (!made) return false;
    const tr = state.tr;
    for (const step of (made as Transaction).steps) tr.step(step);
    tr.setSelection(state.selection.map(tr.doc, tr.mapping));
    this.view.dispatch(tr);
    return true;
  }
}
