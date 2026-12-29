/**
 * ProperNotes UI: dialogs, menus, toasts and tooltips on Base UI primitives (accessible, keyboard-complete,
 * touch-aware), styled with the app's tokens (ui/tokens.css). In place of the browser's prompt() and
 * confirm() and native selects, which look like a web page on iPhone. See docs/ux-plan.md §4.
 */
import { useEffect, type ReactNode } from "react";
import { ConfirmDialogHost } from "./dialog";
import { Toaster } from "./toast";
import { TipProvider } from "./tooltip";

export { toast } from "./toast";
export { confirmDialog } from "./dialog";
export {
  ContextMenu,
  Menu,
  MenuCheckboxItem,
  MenuChoice,
  MenuGroup,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSubmenu,
} from "./menu";
export { Tip } from "./tooltip";
export { Sheet, SheetHeader, useCloseSheet } from "./sheet";
export { isMac, keyLabel } from "../platform";

/** Wraps the app: shared tooltip timing. */
export function UIProvider({ children }: { children: ReactNode }) {
  return <TipProvider>{children}</TipProvider>;
}

/** Toasts and the confirmation dialog, rendered once at the root of the app. */
export function Overlays() {
  return (
    <>
      <ConfirmDialogHost />
      <Toaster />
    </>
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
