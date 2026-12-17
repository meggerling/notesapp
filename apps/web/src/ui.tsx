/**
 * Quill's own dialogs, menus and Undo toasts, in place of the browser's prompt()/confirm() and
 * native selects (which look like a web page on iPhone).
 */
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import * as I from "./icons";

// ---------- Store --------------------------------------------------------------

interface Toast {
  id: number;
  message: string;
  undo?: () => unknown;
}
interface Dialog {
  title: string;
  message?: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** Just a notice: one button, no Cancel. */
  notice?: boolean;
  resolve: (ok: boolean) => void;
}

let state: { toasts: Toast[]; dialog: Dialog | null } = { toasts: [], dialog: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<typeof state>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const store = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

let nextId = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

/** A short message at the bottom of the screen; with `undo`, an Undo button that reverses the action. */
export function toast(message: string, undo?: () => unknown) {
  const id = ++nextId;
  set({ toasts: [...state.toasts.slice(-2), { id, message, undo }] });
  timers.set(id, setTimeout(() => dismissToast(id), undo ? 7000 : 3500));
}

function dismissToast(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  set({ toasts: state.toasts.filter((t) => t.id !== id) });
}

/** Asks before something that can't be undone. Resolves true when the user confirms. */
export function confirmDialog(opts: Omit<Dialog, "resolve">): Promise<boolean> {
  state.dialog?.resolve(false);
  return new Promise((resolve) =>
    set({
      dialog: {
        ...opts,
        resolve: (ok) => {
          set({ dialog: null });
          resolve(ok);
        },
      },
    }),
  );
}

// ---------- Rendering ----------------------------------------------------------

export function Overlays() {
  const { toasts, dialog } = useSyncExternalStore(store.subscribe, store.get);
  return (
    <>
      {dialog && <ConfirmDialog dialog={dialog} />}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <span>{t.message}</span>
            {t.undo && (
              <button
                onClick={() => {
                  dismissToast(t.id);
                  void t.undo!();
                }}
              >
                <I.Undo width={16} height={16} /> Undo
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function ConfirmDialog({ dialog }: { dialog: Dialog }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && dialog.resolve(false);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [dialog]);
  return (
    <div className="sheet-backdrop dialog-backdrop" onClick={() => dialog.resolve(false)}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="dialog-title">{dialog.title}</h2>
        {dialog.message && <p>{dialog.message}</p>}
        <div className="row-buttons">
          {!dialog.notice && (
            <button className="text-btn" autoFocus={dialog.destructive} onClick={() => dialog.resolve(false)}>
              Cancel
            </button>
          )}
          <button
            className={"primary-btn small" + (dialog.destructive ? " destructive" : "")}
            autoFocus={!dialog.destructive}
            onClick={() => dialog.resolve(true)}
          >
            {dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * A popover menu below (or above) `anchor`. Closes on Escape or a click outside it; arrow keys move
 * between its items.
 */
export function Menu(props: { anchor: DOMRect; onClose: () => void; label: string; width?: number; children: ReactNode }) {
  const { anchor, width = 240 } = props;
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(props.onClose);
  close.current = props.onClose;

  useEffect(() => {
    const onClose = () => close.current();
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const items = Array.from(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)") ?? []);
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
      items[next].focus();
    };
    // Defer so the click that opened the menu doesn't close it.
    const t = setTimeout(() => document.addEventListener("pointerdown", down));
    document.addEventListener("keydown", key);
    ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, []);

  const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
  const below = anchor.bottom + 340 < window.innerHeight;
  const style = below ? { left, top: anchor.bottom + 6, width } : { left, bottom: window.innerHeight - anchor.top + 6, width };
  return (
    <div className="menu" role="menu" aria-label={props.label} ref={ref} style={style}>
      {props.children}
    </div>
  );
}

/**
 * Keeps --kb at the height the on-screen keyboard covers, so things pinned to the bottom (the
 * formatting capsule, toasts) can sit above it. Touch screens only: desktop zoom changes the
 * visual viewport too.
 */
export function useKeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !window.matchMedia("(pointer: coarse)").matches) return;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--kb", `${Math.round(inset)}px`);
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    update();
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const keyLabel = (mac: string, other: string) => (isMac ? mac : other);
