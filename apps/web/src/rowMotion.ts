/**
 * The note list's rows slide to their new places when it re-sorts (a note pinned, edited and moved
 * to the top, deleted and the rows below closing up), and a new row fades in (docs/ux-plan.md §4.4).
 * FLIP: where each row is gets noted after every render; when the order has changed, each row plays
 * from where it was to where it is now, with `transform` only.
 *
 * Nothing moves when the keyboard made the change in the list (it happens at once), when the list
 * itself changed (another folder, a search being typed), or with Reduce Motion.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_LAYOUT, EASE_OUT, byKeyboard, play, reducedMotion } from "./motion";

type At = { x: number; y: number };

/** Where a row is laid out within the list, leaving out any slide it's in the middle of. */
function placeOf(row: HTMLElement, origin: DOMRect): At {
  const r = row.getBoundingClientRect();
  let x = r.left - origin.left;
  let y = r.top - origin.top;
  if (row.style.transform || row.getAnimations().length) {
    const m = new DOMMatrixReadOnly(getComputedStyle(row).transform);
    x -= m.m41;
    y -= m.m42;
  }
  return { x, y };
}

/**
 * `order` is the rows' ids in order (the list re-sorted when it changes); `list` names what's listed
 * (folder and search), so a different list doesn't animate from the last one.
 */
export function useRowMotion(ref: RefObject<HTMLElement | null>, order: string, list: string) {
  const last = useRef<{ list: string; order: string; at: Map<string, At> } | null>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    // Not on screen (a phone showing a note): nothing to measure, and nothing to animate from later.
    if (!root || !root.getClientRects().length) {
      last.current = null;
      return;
    }
    const origin = root.getBoundingClientRect();
    const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-note-id]"));
    const at = new Map<string, At>();
    for (const r of rows) at.set(r.dataset.noteId!, placeOf(r, origin));
    const prev = last.current;
    last.current = { list, order, at };
    if (!prev || prev.list !== list || prev.order === order || reducedMotion()) return;
    if (byKeyboard() && root.contains(document.activeElement)) return;

    // Only rows that are on screen (or just off it), before or after, need to move.
    const scroller = root.closest<HTMLElement>(".list-scroll") ?? root;
    const view = scroller.getBoundingClientRect();
    const near = (y: number, h: number) => origin.top + y + h > view.top - 120 && origin.top + y < view.bottom + 120;
    for (const r of rows) {
      const id = r.dataset.noteId!;
      const now = at.get(id)!;
      const was = prev.at.get(id);
      const h = r.offsetHeight;
      if (!was) {
        if (near(now.y, h)) play(r, [{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: EASE_OUT });
        continue;
      }
      const dx = was.x - now.x;
      const dy = was.y - now.y;
      if ((Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) || !(near(was.y, h) || near(now.y, h))) continue;
      play(r, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 340, easing: EASE_LAYOUT, composite: "add" });
    }
  });
}
