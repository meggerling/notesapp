/**
 * Resizable panes on wide screens (docs/ux-plan.md §6.6): drag the edge between the sidebar and the
 * list, or between the list and the note; double-click it to go back to the usual width. From the
 * keyboard, the edge is a separator: ← and → resize it (⇧ for bigger steps), Home and End go to the
 * smallest and largest. Widths are kept on this device.
 */
import { useSyncExternalStore, type CSSProperties } from "react";

export type ResizablePane = "sidebar" | "list";
type Sizes = Partial<Record<ResizablePane, number>>;

const KEY = "quill.panes";
const LIMITS: Record<ResizablePane, [min: number, max: number]> = { sidebar: [180, 360], list: [240, 560] };
/** The note keeps at least this much room. */
const EDITOR_MIN = 380;
const NAMES: Record<ResizablePane, string> = { sidebar: "sidebar", list: "note list" };

let sizes: Sizes = read();
const listeners = new Set<() => void>();

function read(): Sizes {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}

function save(next: Sizes) {
  sizes = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(sizes));
  } catch {
    /* storage unavailable: keep in memory */
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The widths the user chose, as the CSS variables the app's grid uses (none: the usual widths). */
export function usePaneWidths(): CSSProperties {
  const s = useSyncExternalStore(subscribe, () => sizes);
  return {
    ...(s.sidebar ? { "--sidebar-w": `${s.sidebar}px` } : {}),
    ...(s.list ? { "--list-w": `${s.list}px` } : {}),
  } as CSSProperties;
}

/** The pane's element and the largest it may be now, leaving the note its room. */
function bounds(pane: ResizablePane, handle: HTMLElement) {
  const el = handle.parentElement!;
  const app = el.closest<HTMLElement>(".app")!;
  const other = app.querySelector<HTMLElement>(pane === "sidebar" ? ".list-pane" : ".sidebar");
  const otherWidth = other && other.offsetParent ? other.getBoundingClientRect().width : 0;
  const [min, limit] = LIMITS[pane];
  return { el, app, min, max: Math.max(min, Math.min(limit, app.clientWidth - otherWidth - EDITOR_MIN)) };
}

const VAR: Record<ResizablePane, string> = { sidebar: "--sidebar-w", list: "--list-w" };

export function PaneResizer({ pane }: { pane: ResizablePane }) {
  useSyncExternalStore(subscribe, () => sizes);

  const set = (handle: HTMLElement, width: number, keep: boolean) => {
    const { app, min, max } = bounds(pane, handle);
    const w = Math.round(Math.max(min, Math.min(max, width)));
    // While dragging, straight onto the grid (no re-render per pixel); kept once let go.
    app.style.setProperty(VAR[pane], `${w}px`);
    handle.setAttribute("aria-valuenow", String(w));
    if (keep) save({ ...sizes, [pane]: w });
  };

  return (
    <div
      className="pane-resizer"
      data-pane={pane}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize the ${NAMES[pane]}`}
      aria-valuemin={LIMITS[pane][0]}
      aria-valuemax={LIMITS[pane][1]}
      aria-valuenow={sizes[pane]}
      tabIndex={0}
      title="Drag to resize. Double-click for the usual width."
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const handle = e.currentTarget;
        const start = e.clientX;
        const from = handle.parentElement!.getBoundingClientRect().width;
        handle.setPointerCapture(e.pointerId);
        handle.dataset.dragging = "";
        document.documentElement.dataset.resizing = "";
        const move = (ev: PointerEvent) => set(handle, from + ev.clientX - start, false);
        const up = (ev: PointerEvent) => {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", up);
          handle.removeEventListener("pointercancel", up);
          delete handle.dataset.dragging;
          delete document.documentElement.dataset.resizing;
          if (ev.clientX !== start) set(handle, from + ev.clientX - start, true);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", up);
        handle.addEventListener("pointercancel", up);
      }}
      onDoubleClick={(e) => {
        bounds(pane, e.currentTarget).app.style.removeProperty(VAR[pane]);
        const { [pane]: _, ...rest } = sizes;
        save(rest);
      }}
      onKeyDown={(e) => {
        const handle = e.currentTarget;
        const now = handle.parentElement!.getBoundingClientRect().width;
        const step = e.shiftKey ? 48 : 16;
        const { min, max } = bounds(pane, handle);
        const to =
          e.key === "ArrowLeft" ? now - step : e.key === "ArrowRight" ? now + step : e.key === "Home" ? min : e.key === "End" ? max : null;
        if (to === null) return;
        e.preventDefault();
        set(handle, to, true);
      }}
    />
  );
}
