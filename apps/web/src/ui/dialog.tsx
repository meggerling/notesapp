import { useRef, useSyncExternalStore, type ReactNode } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";

interface Dialog {
  title: string;
  message?: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** Just a notice: one button, no Cancel. */
  notice?: boolean;
  resolve: (ok: boolean) => void;
}

// The last dialog stays in the store after it closes, so its text is still there while it fades out.
let state: { dialog: Dialog | null; open: boolean } = { dialog: null, open: false };
const listeners = new Set<() => void>();
const set = (next: typeof state) => {
  state = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Asks before something that can't be undone. Resolves true when the user confirms. */
export function confirmDialog(opts: Omit<Dialog, "resolve">): Promise<boolean> {
  if (state.open) state.dialog?.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const dialog: Dialog = {
      ...opts,
      resolve: (ok) => {
        if (done) return;
        done = true;
        if (state.dialog === dialog) set({ dialog, open: false });
        resolve(ok);
      },
    };
    set({ dialog, open: true });
  });
}

export function ConfirmDialogHost() {
  const { dialog, open } = useSyncExternalStore(subscribe, () => state);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  if (!dialog) return null;
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => !o && dialog.resolve(false)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="backdrop" />
        <AlertDialog.Viewport className="dialog-viewport">
          {/* Something destructive starts on Cancel, so Return doesn't delete by accident. */}
          <AlertDialog.Popup className="dialog" initialFocus={dialog.destructive ? cancel : confirm}>
            <AlertDialog.Title className="dialog-title">{dialog.title}</AlertDialog.Title>
            {dialog.message && <AlertDialog.Description className="dialog-message">{dialog.message}</AlertDialog.Description>}
            <div className="row-buttons">
              {!dialog.notice && (
                <button ref={cancel} className="text-btn" onClick={() => dialog.resolve(false)}>
                  Cancel
                </button>
              )}
              <button
                ref={confirm}
                className={"primary-btn small" + (dialog.destructive ? " destructive" : "")}
                onClick={() => dialog.resolve(true)}
              >
                {dialog.confirmLabel}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
