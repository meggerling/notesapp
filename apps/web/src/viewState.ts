/**
 * Two things about how a note is shown that aren't the note's or the list's: the info panel beside it
 * (docs/ux-update-plan.md §4; ⌥⌘I) and focus mode (the note alone, the other panes away). Kept on this
 * device. On a phone the info panel is a sheet, so it doesn't stay open from one note to the next.
 */
import { isMobile } from "./panes";
import "./desktopMenu"; // (for window.quillDesktop's type)

const KEY = "quill.info";
/** The id of the note this window is for, when it's a note's own window (#/window/<id>). */
export const soloNote = /^#\/window\/([\w-]+)/.exec(location.hash)?.[1] ?? null;
let state = { info: !isMobile() && !soloNote && localStorage.getItem(KEY) === "1", focus: false, onTop: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<typeof state>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const viewState = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  setInfo(info: boolean) {
    if (!isMobile()) localStorage.setItem(KEY, info ? "1" : "0");
    set({ info });
  },
  toggleInfo: () => viewState.setInfo(!state.info),
  toggleFocus: () => set({ focus: !state.focus }),
  /** Keeps this window over other apps' windows (the Mac app). */
  async toggleOnTop() {
    const bridge = window.quillDesktop?.keepOnTop;
    if (bridge) set({ onTop: await bridge.set(!state.onTop) });
  },
};
