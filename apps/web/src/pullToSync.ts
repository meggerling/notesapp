/**
 * Pull to sync (docs/ux-plan.md Phase 5): pull the note list down from the top and let go to sync
 * now, as in Mail. The sync icon turns as you pull, ticks (with a haptic) once letting go will sync,
 * and spins while it does. On an iPhone the list itself stretches down with the finger (the system's
 * bounce); elsewhere the icon moves on its own.
 */
import { useEffect, type RefObject } from "react";
import { haptic } from "./haptics";

/** How far to pull before letting go syncs. */
const PULL = 64;

export function usePullToSync(scrollRef: RefObject<HTMLElement | null>, iconRef: RefObject<HTMLElement | null>, enabled: boolean, sync: () => Promise<unknown>) {
  useEffect(() => {
    const el = scrollRef.current;
    const icon = iconRef.current;
    if (!el || !icon || !enabled) return;
    let g: { y0: number; armed: boolean } | null = null;
    let busy = false;

    const show = (pull: number, own: number) => {
      icon.style.setProperty("--pull", String(Math.min(1, pull / PULL)));
      icon.style.transform = own ? `translateY(${own}px)` : "";
    };
    const reset = () => {
      icon.dataset.state = "idle";
      show(0, 0);
    };

    const cancel = () => {
      g = null;
      if (!busy) reset();
    };
    const start = (e: TouchEvent) => {
      g = null;
      if (busy || e.touches.length !== 1 || el.scrollTop > 0) return;
      g = { y0: e.touches[0].clientY, armed: false };
    };
    const move = (e: TouchEvent) => {
      if (!g || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - g.y0;
      if (el.scrollTop > 0 || dy <= 0) {
        if (el.scrollTop > 0) g = null;
        reset();
        return;
      }
      // On an iPhone the list bounces down by itself (scrollTop goes below 0); elsewhere, move the icon.
      const bounce = -el.scrollTop;
      const pull = bounce > 0 ? bounce : dy * 0.45;
      show(pull, bounce > 0 ? 0 : pull);
      icon.dataset.state = "pulling";
      const armed = pull >= PULL;
      if (armed !== g.armed) {
        g.armed = armed;
        if (armed) haptic.tick();
      }
      icon.toggleAttribute("data-armed", armed);
    };
    const end = async () => {
      const s = g;
      g = null;
      icon.removeAttribute("data-armed");
      if (!s?.armed) return reset();
      busy = true;
      show(PULL, 0);
      icon.dataset.state = "syncing";
      el.classList.add("pull-syncing");
      // Long enough to see that it ran, even when there was nothing to sync.
      await Promise.all([sync().catch(() => {}), new Promise((r) => setTimeout(r, 700))]);
      el.classList.remove("pull-syncing");
      reset();
      busy = false;
    };

    reset();
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", cancel);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", cancel);
    };
  }, [scrollRef, iconRef, enabled, sync]);
}
