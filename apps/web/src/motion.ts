/**
 * How ProperNotes moves (docs/ux-plan.md §4.4), in one place:
 *  - Reduce Motion: movement becomes a fade or happens at once (the system setting).
 *  - Slow motion for review: `localStorage["quill.slowMotion"] = "5"` plays every animation five
 *    times slower, CSS transitions included. Hidden on purpose; it's for checking animations.
 *  - Keyboard first: a change the keyboard caused (j/k, a key that pins) happens at once.
 * Animations only ever move `transform` and `opacity`, so they stay smooth in the iPhone's web view.
 */

const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
export const reducedMotion = () => reduce.matches;

/** How much slower than normal everything plays (1 = normal). */
export const slowMotion = Math.max(1, Number(localStorage.getItem("quill.slowMotion")) || 1);

if (slowMotion > 1) {
  // CSS transitions and animations: slow each one down as it starts.
  const slow = (e: Event) => {
    for (const a of (e.target as Element).getAnimations?.() ?? []) a.playbackRate = 1 / slowMotion;
  };
  document.addEventListener("transitionrun", slow, true);
  document.addEventListener("animationstart", slow, true);
}

/** Element.animate, at the slow-motion speed when that's on. */
export function play(el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation {
  const a = el.animate(keyframes, options);
  if (slowMotion > 1) a.playbackRate = 1 / slowMotion;
  return a;
}

/**
 * Changes the page in a view transition, where the browser has them, so what moved slides to its new
 * place (styles.css says how). With Reduce Motion, or without them, the change just happens.
 */
export function viewTransition(update: () => void) {
  if (reducedMotion() || !document.startViewTransition) return update();
  const t = document.startViewTransition(update);
  t.ready.then(
    () => {
      if (slowMotion === 1) return;
      for (const a of document.getAnimations())
        if ((a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith("::view-transition")) a.playbackRate = 1 / slowMotion;
    },
    () => {
      /* skipped: the change happened anyway */
    },
  );
}

/** iOS's own curve for pushes, pops and sheets; and a quick settle for things that slide into place. */
export const EASE_IOS = "cubic-bezier(0.32, 0.72, 0, 1)";
export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
/** Close to Motion's `spring.layout` (no bounce, 0.35 s): how rows slide to new places. */
export const EASE_LAYOUT = "cubic-bezier(0.25, 1, 0.5, 1)";

let lastInput: "key" | "mouse" | "touch" | "pen" = "mouse";
const MODIFIERS = new Set(["Shift", "Meta", "Control", "Alt", "CapsLock"]);
document.addEventListener("keydown", (e) => !MODIFIERS.has(e.key) && (lastInput = "key"), true);
document.addEventListener("pointerdown", (e) => (lastInput = (e.pointerType as typeof lastInput) || "mouse"), true);
/** The last thing the user did was press a key (not click or tap). */
export const byKeyboard = () => lastInput === "key";
/** The last thing the user did was touch the screen. */
export const byTouch = () => lastInput === "touch";
