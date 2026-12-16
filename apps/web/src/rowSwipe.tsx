/**
 * Swipe actions on note rows (docs/ux-plan.md Phase 5), as in Apple Notes and Mail: swipe a row right
 * to show Pin, left to show Move and Delete. Let go past half the buttons and they stay open for a
 * tap; swipe most of the way across to do the outer one at once (Pin, or Delete). A tap anywhere
 * else, or scrolling, closes them. Touch only: with a mouse or the keyboard, the same commands are in
 * the row's right-click menu and the note's toolbar.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { haptic } from "./haptics";
import { EASE_IOS, play, reducedMotion } from "./motion";
import { EDGE } from "./stack";
import * as I from "./icons";

export type SwipeSide = "lead" | "trail";
export type SwipeAction = "pin" | "move" | "delete";
export interface Swiped {
  id: string;
  side: SwipeSide;
}

/** Width of one action button. */
const BUTTON = 76;
const openWidth = (side: SwipeSide) => (side === "lead" ? BUTTON : BUTTON * 2);
/** Past this share of the row's width, letting go does the outer action. */
const FULL = 0.55;

const xOf = (el: HTMLElement) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;

/** Slides a row to `x` (0: closed), then calls `done`. */
function slideTo(row: HTMLElement, x: number, done?: () => void) {
  const from = xOf(row);
  for (const a of row.getAnimations()) a.cancel();
  row.style.transform = x ? `translateX(${x}px)` : "";
  if (Math.abs(from - x) < 1 || reducedMotion()) return done?.();
  play(row, [{ transform: `translateX(${from}px)` }, { transform: x ? `translateX(${x}px)` : "none" }], { duration: 320, easing: EASE_IOS }).finished.then(
    () => done?.(),
    () => {
      /* interrupted by another move */
    },
  );
}

/**
 * Handles the swipes in `listRef` (the note list). `swiped` is the row whose actions are showing (or
 * being uncovered); `act` runs when an action is chosen. Returns `swiped` and `choose`, for the
 * action buttons: it closes the row (or slides it away, for Delete) and runs the action.
 */
export function useRowSwipe(listRef: RefObject<HTMLElement | null>, enabled: boolean, act: (id: string, action: SwipeAction) => void) {
  const [swiped, setSwiped] = useState<Swiped | null>(null);
  const actRef = useRef(act);
  actRef.current = act;
  const chooseRef = useRef<(id: string, action: SwipeAction) => void>(() => {});

  useEffect(() => {
    const root = listRef.current;
    if (!root || !enabled) return;
    const rowOf = (id: string) => root.querySelector<HTMLElement>(`.note-item[data-note-id="${CSS.escape(id)}"]`);
    /** The row left open, showing its buttons. */
    let open: { id: string; side: SwipeSide } | null = null;
    let g: {
      row: HTMLElement;
      id: string;
      x0: number;
      y0: number;
      base: number;
      horizontal: boolean;
      x: number;
      side: SwipeSide | null;
      armed: boolean;
      samples: { x: number; t: number }[];
    } | null = null;
    /** A click right after a swipe (or a tap that only closed a row) doesn't open the note. */
    let swallowUntil = 0;

    const setArmed = (row: HTMLElement, armed: boolean) => row.parentElement?.toggleAttribute("data-armed", armed);
    const close = (id: string) => {
      if (open?.id === id) open = null;
      const row = rowOf(id);
      let called = false;
      const done = () => {
        if (called) return;
        called = true;
        // Unless it has been swiped open again since.
        if (g?.id !== id && open?.id !== id) setSwiped((s) => (s?.id === id ? null : s));
      };
      if (!row) return done();
      setArmed(row, false);
      slideTo(row, 0, done);
      // In case the row leaves the list meanwhile (pinning moves it to the top).
      setTimeout(done, 450);
    };
    const closeOpen = () => open && close(open.id);

    chooseRef.current = (id, action) => {
      const row = rowOf(id);
      open = null;
      if (action === "delete" && row) {
        // The row slides away, then leaves the list (the rows below close up).
        slideTo(row, -row.offsetWidth, () => {
          setSwiped(null);
          actRef.current(id, action);
        });
        return;
      }
      close(id);
      actRef.current(id, action);
    };

    const onStart = (e: TouchEvent) => {
      g = null;
      if (e.touches.length !== 1) return;
      const target = e.target as Element;
      if (target.closest(".row-actions")) return; // a tap on one of the buttons
      const row = target.closest<HTMLElement>(".note-item");
      const t = e.touches[0];
      // With a row open, a touch anywhere else just closes it.
      if (open && (!row || row.dataset.noteId !== open.id)) {
        closeOpen();
        swallowUntil = e.timeStamp + 800;
        return;
      }
      if (!row || t.clientX <= EDGE) return;
      const id = row.dataset.noteId!;
      const base = open?.id === id ? xOf(row) : 0;
      g = { row, id, x0: t.clientX, y0: t.clientY, base, horizontal: false, x: base, side: open?.side ?? null, armed: false, samples: [] };
    };

    const onMove = (e: TouchEvent) => {
      if (!g || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - g.x0;
      const dy = t.clientY - g.y0;
      if (!g.horizontal) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (Math.abs(dx) < Math.abs(dy) * 1.5) {
          g = null; // scrolling
          return;
        }
        g.horizontal = true;
        for (const a of g.row.getAnimations()) a.cancel();
      }
      e.preventDefault();
      const width = g.row.offsetWidth;
      const x = Math.max(-width, Math.min(width, g.base + dx));
      const side: SwipeSide = x >= 0 ? "lead" : "trail";
      if (side !== g.side) {
        g.side = side;
        setSwiped({ id: g.id, side });
      }
      g.row.style.transform = `translateX(${x}px)`;
      g.x = x;
      const armed = Math.abs(x) > width * FULL;
      if (armed !== g.armed) {
        g.armed = armed;
        setArmed(g.row, armed);
        haptic.tick();
      }
      g.samples.push({ x, t: e.timeStamp });
      if (g.samples.length > 5) g.samples.shift();
    };

    const onEnd = (e: TouchEvent) => {
      const s = g;
      g = null;
      if (!s) return;
      if (!s.horizontal) {
        // A tap on the open row closes it, rather than opening the note.
        if (open?.id === s.id) {
          close(s.id);
          swallowUntil = e.timeStamp + 800;
        }
        return;
      }
      swallowUntil = e.timeStamp + 800;
      const side = s.side ?? "lead";
      if (s.armed && e.type !== "touchcancel") {
        chooseRef.current(s.id, side === "lead" ? "pin" : "delete");
        return;
      }
      const first = s.samples[0];
      const last = s.samples[s.samples.length - 1];
      const speed = first && last && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
      const w = openWidth(side);
      const flick = side === "lead" ? speed > 0.3 : speed < -0.3;
      if (e.type !== "touchcancel" && (Math.abs(s.x) > w / 2 || (flick && Math.abs(s.x) > 24))) {
        open = { id: s.id, side };
        slideTo(s.row, side === "lead" ? w : -w);
      } else {
        open = null;
        close(s.id);
      }
    };

    const onClick = (e: MouseEvent) => {
      if (e.timeStamp > swallowUntil || (e.target as Element).closest(".row-actions")) return;
      swallowUntil = 0;
      e.preventDefault();
      e.stopPropagation();
    };
    // Scrolling the list closes an open row.
    const scroller = root.closest(".list-scroll") ?? root;
    const onScroll = () => !g && closeOpen();

    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: false });
    root.addEventListener("touchend", onEnd);
    root.addEventListener("touchcancel", onEnd);
    root.addEventListener("click", onClick, true);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", onEnd);
      root.removeEventListener("click", onClick, true);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [listRef, enabled]);

  return { swiped, choose: (id: string, action: SwipeAction) => chooseRef.current(id, action) };
}

/** The buttons a swiped row uncovers. They're for touch; the row's menu has the same commands. */
export function RowActions({ side, pinned, onChoose }: { side: SwipeSide; pinned: boolean; onChoose: (action: SwipeAction) => void }) {
  if (side === "lead") {
    return (
      <div className="row-actions lead" aria-hidden="true">
        <button className="row-act pin" tabIndex={-1} data-command="note.pin" onClick={() => onChoose("pin")}>
          <I.Pin width={20} height={20} />
          {pinned ? "Unpin" : "Pin"}
        </button>
      </div>
    );
  }
  return (
    <div className="row-actions trail" aria-hidden="true">
      <button className="row-act move" tabIndex={-1} data-command="note.moveTo" onClick={() => onChoose("move")}>
        <I.FolderIcon width={20} height={20} />
        Move
      </button>
      <button className="row-act delete" tabIndex={-1} data-command="note.trash" onClick={() => onChoose("delete")}>
        <I.Trash width={20} height={20} />
        Delete
      </button>
    </div>
  );
}
