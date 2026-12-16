/**
 * The list item handle and touch gestures (docs/ux-plan.md §6.3):
 *  - One floating grip beside the hovered item (or the item holding the cursor, which is how it shows on
 *    touch screens). Drag it to reorder the item within its group; click or tap it for the item menu.
 *  - From the keyboard (Move Item with Keyboard, or Tab to the grip): Space picks the item up, ↑/↓ move
 *    it with a drop line, Space or Return drops it, Escape puts it back.
 *  - On touch screens: long-press a checkbox to drag its item; swipe an item right to indent it and left
 *    to outdent it.
 */
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { liftListItem, sinkListItem } from "@tiptap/pm/schema-list";
import type { EditorView } from "@tiptap/pm/view";
import { findItem, groupRange, handleKey, itemPosOf, ITEM_TYPES, moveTo, type ListToolsOptions } from "./listTools";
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
  private hoverLi: HTMLElement | null = null;
  private current: { li: HTMLElement; pos: number } | null = null;
  private drag: { pointerId: number; startY: number; active: boolean; slot: number | null } | null = null;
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
    this.handle.addEventListener("pointermove", this.onMove);
    this.handle.addEventListener("pointerup", this.onUp);
    this.handle.addEventListener("pointercancel", this.endDrag);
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

  update() {
    if (!this.drag && !this.kb) this.place();
  }

  destroy() {
    views.delete(this.view);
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
      if (!b) return null;
      const lis: HTMLElement[] = [];
      let p = 0;
      doc.forEach((n) => {
        lis.push(this.view.nodeDOM(p) as HTMLElement);
        p += n.nodeSize;
      });
      const item = { pos: b.pos, node: b.node, listPos: -1, list: doc, index: b.index };
      return { item, lo: 0, hi: doc.childCount - 1, lis, listEl: this.view.dom };
    }
    const item = findItem(this.view.state.doc, 0, this.current.pos);
    if (!item) return null;
    const [lo, hi] = groupRange(item.list, item.index, this.opts.sinkChecked());
    const listEl = this.view.nodeDOM(item.listPos) as HTMLElement | null;
    if (!listEl) return null;
    const lis = Array.from(listEl.children).filter((n) => n.tagName === "LI") as HTMLElement[];
    return { item, lo, hi, lis, listEl };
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
    this.handle.setPointerCapture(e.pointerId);
    this.drag = { pointerId: e.pointerId, startY: e.clientY, active: false, slot: null };
  };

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
      haptic.lift();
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
    if (d.slot !== null && slot !== d.slot) haptic.tick();
    d.slot = slot;
    const ref = ctx.lis[Math.min(slot, ctx.lis.length - 1)].getBoundingClientRect();
    this.showLine(ctx.listEl, slot < ctx.lis.length ? ref.top : ref.bottom);
    const c = this.container.getBoundingClientRect();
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
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { dragPos: ctx.item.pos }));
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
    const tr = this.view.state.tr.setMeta(handleKey, { dragPos: null });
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
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { dragPos: null }));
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
    if (pos === null) return;
    this.place({ li, pos });
    try {
      // The rest of the touch goes to the grip, which drags as usual.
      this.handle.setPointerCapture(pointerId);
    } catch {
      return; // the finger already lifted
    }
    this.drag = { pointerId, startY: y, active: true, slot: null };
    this.swallowClick = true;
    document.body.classList.add("list-dragging");
    this.view.dispatch(this.view.state.tr.setMeta(handleKey, { dragPos: pos }));
    haptic.lift();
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
