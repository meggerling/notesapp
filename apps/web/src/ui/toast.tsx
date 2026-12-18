import { Toast } from "@base-ui/react/toast";
import { remember, runUndo } from "../undo";
import * as I from "../icons";

const manager = Toast.createToastManager();

/**
 * A short message at the bottom of the screen. With `undo`, an Undo button that reverses the action;
 * the action also goes on the app's undo stack, so ⌘Z reverses it after the toast has gone.
 */
export function toast(message: string, undo?: () => unknown) {
  if (!undo) {
    manager.add({ title: message, timeout: 3500 });
    return;
  }
  const entry = remember(message, undo);
  const id = manager.add({
    title: message,
    timeout: 6000,
    actionProps: {
      children: (
        <>
          <I.Undo width={16} height={16} /> Undo
        </>
      ),
      onClick: () => void runUndo(entry),
    },
  });
  entry.onTaken = () => manager.close(id);
}

/** How the last touch, click or pen press was made. */
let lastPointer = "mouse";
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", (e) => (lastPointer = e.pointerType), { capture: true, passive: true });
}

/**
 * A tap sends a mouseenter just before its click. Base UI would treat that as hovering and expand the
 * toasts, and iOS, seeing the page change under the finger, drops the click: Undo would need two taps.
 */
function ignoreTapHover(event: { preventBaseUIHandler(): void }) {
  if (lastPointer === "touch") event.preventBaseUIHandler();
}

/**
 * Where toasts appear: bottom centre, above the on-screen keyboard. Timers pause while a toast is
 * hovered or focused, or the window is in the background; F6 moves keyboard focus to them.
 */
export function Toaster() {
  return (
    <Toast.Provider toastManager={manager} limit={3}>
      <Toast.Portal>
        <Toast.Viewport className="toasts" onMouseEnter={ignoreTapHover} onMouseMove={ignoreTapHover}>
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

function ToastList() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((t) => (
    <Toast.Root key={t.id} toast={t} className="toast" swipeDirection={["down", "left", "right"]}>
      <Toast.Content className="toast-content">
        <Toast.Title className="toast-title" />
        {t.actionProps && <Toast.Action className="toast-action" />}
      </Toast.Content>
    </Toast.Root>
  ));
}
