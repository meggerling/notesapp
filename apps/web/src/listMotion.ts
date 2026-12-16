/**
 * Animated sorting (docs/ux-plan.md §6.3). When checking or flagging an item reorders its list, the
 * items first stay where they were, with the new check or flag showing, then slide to their new
 * places together (FLIP: measure where they were, let the list change, play the difference back).
 * Checking several in a row restarts the pause, so they all move at once. Nothing ever jumps.
 *
 * The document is sorted at once (so Undo, saving and syncing see one change); only the screen waits.
 * The moves use the Web Animations API rather than inline styles, because ProseMirror owns the
 * editor's DOM and redraws an element whose attributes change under it.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";

/** How long moved items stay put, then how long they take to slide (ms). */
export const HOLD = 700;
export const SLIDE = 320;

const ITEMS = new Set(["listItem", "taskItem"]);
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

export class ListMotion {
  /** Where each item was on screen before the change now being drawn, by its first paragraph (which moves keep). */
  private before: Map<PMNode, number> | null = null;
  /** The change starts a new pause (a sort), rather than carrying on with the current one. */
  private restart = false;
  private anims: Animation[] = [];
  private holdUntil = 0;
  private endsAt = 0;

  constructor(private view: EditorView) {}

  /** Items are paused or moving. */
  get active(): boolean {
    return this.anims.length > 0 && performance.now() < this.endsAt;
  }

  /**
   * Called while a transaction is being applied, before the editor redraws: notes where every item is
   * on screen right now (mid-move ones included), keyed by what it will be once the change is made.
   */
  capture(trs: readonly Transaction[], oldState: EditorState, newState: EditorState, restart: boolean) {
    // The screen shows the state before this dispatch; in a later round of appendTransaction it doesn't.
    if (this.view.state !== oldState) return;
    const mapping = new Mapping();
    for (const t of trs) mapping.appendMapping(t.mapping);
    const tops = this.before ?? new Map<PMNode, number>();
    oldState.doc.descendants((node, pos) => {
      if (!ITEMS.has(node.type.name)) return true;
      const el = this.view.nodeDOM(pos);
      if (!(el instanceof HTMLElement) || !el.getClientRects().length) return true;
      // Not mapResult().deleted: ticking a checkbox replaces the item's opening token, which counts as
      // deleting it. An item that really went maps onto the next one, whose own entry (later) wins.
      const now = newState.doc.nodeAt(mapping.map(pos, -1));
      if (now?.firstChild && ITEMS.has(now.type.name)) tops.set(now.firstChild, el.getBoundingClientRect().top);
      return true;
    });
    this.before = tops;
    this.restart ||= restart;
  }

  /** Called once the editor has redrawn: plays each item from where it was to where it is now. */
  play() {
    const before = this.before;
    if (!before) return;
    this.before = null;
    const now = performance.now();
    if (this.restart) this.holdUntil = now + HOLD;
    this.restart = false;
    this.cancel();
    const hold = Math.max(0, this.holdUntil - now);

    // Read every position first, then start the animations: one layout, not one per item.
    const items: { el: HTMLElement; from: number | undefined; to: number }[] = [];
    this.view.state.doc.descendants((node, pos) => {
      if (!ITEMS.has(node.type.name)) return true;
      const el = this.view.nodeDOM(pos);
      if (el instanceof HTMLElement && el.getClientRects().length) {
        items.push({ el, from: node.firstChild ? before.get(node.firstChild) : undefined, to: el.getBoundingClientRect().top });
      }
      return true;
    });
    // An item inside another moves with it, so it only plays its own part of the distance.
    const total = new Map<Element, number>();
    let far = 0;
    for (const it of items) {
      const parent = it.el.parentElement?.closest("li");
      const inherited = (parent && total.get(parent)) ?? 0;
      const want = it.from === undefined ? inherited : it.from - it.to;
      total.set(it.el, want);
      far = Math.max(far, Math.abs(want - inherited));
    }
    for (const it of items) {
      const parent = it.el.parentElement?.closest("li");
      const dy = total.get(it.el)! - ((parent && total.get(parent)) ?? 0);
      if (Math.abs(dy) >= 0.5) this.anims.push(this.animate(it.el, dy, hold, Math.abs(dy) === far));
    }
    this.endsAt = now + hold + (reducedMotion.matches ? 0 : SLIDE);
  }

  /** Stops every move, leaving items where they really are. */
  cancel() {
    for (const a of this.anims) a.cancel();
    this.anims = [];
  }

  private animate(el: HTMLElement, dy: number, hold: number, lead: boolean): Animation {
    const at = { transform: `translateY(${dy}px)`, zIndex: lead ? 2 : 1 };
    // With reduced motion, items still wait so the change can be seen, then switch places without sliding.
    if (reducedMotion.matches) return el.animate([at, at], { duration: Math.max(1, hold) });
    const duration = hold + SLIDE;
    return el.animate(
      [at, { ...at, offset: hold / duration, easing: "cubic-bezier(0.2, 0, 0, 1)" }, { transform: "none", zIndex: lead ? 2 : 1 }],
      { duration },
    );
  }
}
