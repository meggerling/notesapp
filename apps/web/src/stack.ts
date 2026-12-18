/**
 * The phone's screens as a stack (docs/ux-plan.md §9.1, §4.4): Folders, then a folder's notes, then a
 * note. Going deeper pushes the new screen in from the right over the old one, which slides a little
 * to the left and dims; going back plays that in reverse. A swipe from the left edge drags the top
 * screen away with the finger and can be let go either way, as on iOS. Only `transform` and
 * `opacity` change, so the movement runs off the main thread.
 *
 * Going forward, the app shows the new screen first and it then slides in. Going back, the old screen
 * slides away first and the app changes screens after, so a note is still there while it leaves.
 * During a move both screens are shown: `data-stack` on each keeps it visible (styles.css).
 */
import { flushSync } from "react-dom";
import { EASE_IOS, play, reducedMotion } from "./motion";
import { isMobile } from "./panes";

export type Screen = "folders" | "list" | "note";

const DEPTH: Record<Screen, number> = { folders: 0, list: 1, note: 2 };
const PANE: Record<Screen, string> = { folders: ".sidebar", list: ".list-pane", note: ".editor-pane" };
/** The screen underneath sits this far to the left, and this dark, while the top one covers it. */
const UNDER_SHIFT = 0.3;
const SHADE = 0.14;
const DURATION = 450;
/** The strip along the left edge where a swipe goes back. (An item's own swipe in a note starts further in.) */
export const EDGE = 20;

/** The screen one level up from this one. */
export const parentOf = (s: Screen): Screen | null => (s === "note" ? "list" : s === "list" ? "folders" : null);

interface Move {
  top: HTMLElement;
  under: HTMLElement;
  shade: HTMLElement;
  anims: Animation[];
}
let moving: Move | null = null;
/** A move back that has already played, so the change of screen that follows doesn't play it again. */
let played: { from: Screen; to: Screen } | null = null;

const paneOf = (app: HTMLElement, s: Screen) => app.querySelector<HTMLElement>(`:scope > ${PANE[s]}`);

/** Shows both screens, the deeper one on top, ready to move. Anything still moving ends first. */
function begin(top: HTMLElement, under: HTMLElement): Move {
  settle();
  top.dataset.stack = "top";
  under.dataset.stack = "under";
  const shade = document.createElement("div");
  shade.className = "stack-shade";
  under.append(shade);
  moving = { top, under, shade, anims: [] };
  return moving;
}

/** Ends a move: both screens back in place, and only the current one shown. */
function settle() {
  const m = moving;
  if (!m) return;
  moving = null;
  for (const a of m.anims) a.cancel();
  m.top.style.transform = m.under.style.transform = m.top.style.opacity = "";
  delete m.top.dataset.stack;
  delete m.under.dataset.stack;
  m.shade.remove();
}

/** Sets where the screens are, `p` of the way back (0: the top screen covers, 1: it has gone). */
function place(m: Move, p: number, width: number) {
  m.top.style.transform = `translateX(${p * width}px)`;
  m.under.style.transform = `translateX(${-(1 - p) * UNDER_SHIFT * width}px)`;
  m.shade.style.opacity = String((1 - p) * SHADE);
}

const whenDone = (m: Move, then: () => void) =>
  Promise.all(m.anims.map((a) => a.finished)).then(
    () => moving === m && then(),
    () => {
      /* cancelled: a newer move took over */
    },
  );

/**
 * The app has changed screens (called before the browser draws the change). Deeper: the new screen
 * slides in. Back: it already played, or the app went back on its own and the old screen has gone,
 * so the new one just shows.
 */
export function screenChanged(app: HTMLElement, from: Screen, to: Screen) {
  if (played && played.from === from && played.to === to) {
    played = null;
    return;
  }
  played = null;
  if (from === to || !isMobile() || DEPTH[to] < DEPTH[from]) return settle();
  const top = paneOf(app, to);
  const under = paneOf(app, from);
  if (!top || !under) return settle();
  const m = begin(top, under);
  const width = app.clientWidth;
  const opts = { duration: DURATION, easing: EASE_IOS };
  m.anims = reducedMotion()
    ? [play(top, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease" })]
    : [
        play(top, [{ transform: `translateX(${width}px)` }, { transform: "none" }], opts),
        play(under, [{ transform: "none" }, { transform: `translateX(${-UNDER_SHIFT * width}px)` }], opts),
        play(m.shade, [{ opacity: 0 }, { opacity: SHADE }], opts),
      ];
  void whenDone(m, settle);
}

/**
 * Goes back from `from` to `to`: the top screen slides away (from wherever a swipe left it), then
 * `commit` changes the app's screen. `speed` is how fast the finger was moving (px/ms), so a flick
 * finishes quickly. Off a phone, it just commits.
 */
export function back(app: HTMLElement, from: Screen, to: Screen, commit: () => void, speed = 0) {
  const top = paneOf(app, from);
  const under = paneOf(app, to);
  if (!isMobile() || !top || !under) {
    settle();
    commit();
    return;
  }
  const width = app.clientWidth;
  // Carry on from a swipe in progress, or start from the top screen covering the other.
  const m = moving && moving.top === top && moving.under === under ? moving : begin(top, under);
  const p = progressOf(m, width);
  for (const a of m.anims) a.cancel();
  const finish = () => {
    played = { from, to };
    flushSync(commit);
    played = null;
    settle();
  };
  if (reducedMotion()) {
    m.anims = [play(top, [{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: "ease", fill: "forwards" })];
  } else {
    const left = (1 - p) * width;
    // A flick covers the rest at its own speed (but no slower than the usual move).
    const duration = Math.max(160, Math.min(DURATION * (1 - p) + 120, speed > 0.3 ? left / speed : Infinity));
    const opts: KeyframeAnimationOptions = { duration, easing: speed > 0.3 ? "cubic-bezier(0.2, 0.6, 0.35, 1)" : EASE_IOS, fill: "forwards" };
    m.anims = [
      play(top, [{ transform: `translateX(${p * width}px)` }, { transform: `translateX(${width}px)` }], opts),
      play(under, [{ transform: `translateX(${-(1 - p) * UNDER_SHIFT * width}px)` }, { transform: "none" }], opts),
      play(m.shade, [{ opacity: (1 - p) * SHADE }, { opacity: 0 }], opts),
    ];
  }
  void whenDone(m, finish);
}

/** A swipe let go too soon: the top screen slides back over the other. */
function cancel(width: number) {
  const m = moving;
  if (!m) return;
  const p = progressOf(m, width);
  const opts: KeyframeAnimationOptions = { duration: Math.max(150, 350 * p), easing: EASE_IOS, fill: "forwards" };
  m.anims = [
    play(m.top, [{ transform: `translateX(${p * width}px)` }, { transform: "none" }], opts),
    play(m.under, [{ transform: `translateX(${-(1 - p) * UNDER_SHIFT * width}px)` }, { transform: `translateX(${-UNDER_SHIFT * width}px)` }], opts),
    play(m.shade, [{ opacity: (1 - p) * SHADE }, { opacity: SHADE }], opts),
  ];
  void whenDone(m, settle);
}

/** How far back the top screen is now (0–1), from its transform. */
function progressOf(m: Move, width: number): number {
  const x = new DOMMatrixReadOnly(getComputedStyle(m.top).transform).m41;
  return width ? Math.min(1, Math.max(0, x / width)) : 0;
}

/**
 * Swipe from the left edge to go back: the top screen follows the finger, and letting go past a third
 * of the way (or with a flick) finishes the move, otherwise it slides back. `goBack(from, speed)`
 * finishes it by calling `back`. Returns a function that stops listening.
 */
export function edgeSwipe(app: HTMLElement, current: () => Screen, goBack: (from: Screen, speed: number) => void): () => void {
  let g: { x0: number; y0: number; from: Screen; to: Screen; dragging: boolean; samples: { x: number; t: number }[] } | null = null;

  const start = (e: TouchEvent) => {
    g = null;
    if (e.touches.length !== 1 || !isMobile()) return;
    const t = e.touches[0];
    const from = current();
    const to = parentOf(from);
    if (!to || t.clientX > EDGE) return;
    g = { x0: t.clientX, y0: t.clientY, from, to, dragging: false, samples: [{ x: 0, t: e.timeStamp }] };
  };

  const move = (e: TouchEvent) => {
    if (!g || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - g.x0;
    const dy = t.clientY - g.y0;
    if (!g.dragging) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      const top = paneOf(app, g.from);
      const under = paneOf(app, g.to);
      // Sideways and to the right, or it's not a swipe back (the page scrolls, text is selected).
      if (dx <= 0 || Math.abs(dx) < Math.abs(dy) * 1.2 || !top || !under) {
        g = null;
        return;
      }
      g.dragging = true;
      begin(top, under);
    }
    e.preventDefault();
    const width = app.clientWidth;
    const x = Math.min(width, Math.max(0, dx));
    if (moving) place(moving, x / width, width);
    g.samples.push({ x, t: e.timeStamp });
    if (g.samples.length > 6) g.samples.shift();
  };

  const end = (e: TouchEvent) => {
    const s = g;
    g = null;
    if (!s?.dragging || !moving) return;
    const width = app.clientWidth;
    const first = s.samples[0];
    const last = s.samples[s.samples.length - 1];
    const speed = last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
    const p = progressOf(moving, width);
    if (e.type !== "touchcancel" && (p > 0.35 || (speed > 0.35 && p > 0.05))) goBack(s.from, speed);
    else cancel(width);
  };

  app.addEventListener("touchstart", start, { passive: true });
  app.addEventListener("touchmove", move, { passive: false });
  app.addEventListener("touchend", end);
  app.addEventListener("touchcancel", end);
  return () => {
    app.removeEventListener("touchstart", start);
    app.removeEventListener("touchmove", move);
    app.removeEventListener("touchend", end);
    app.removeEventListener("touchcancel", end);
    settle();
  };
}
