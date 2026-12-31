import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Drawer } from "@base-ui/react/drawer";

const CloseSheet = createContext<() => void>(() => {});
/** Closes the sheet this is in: it slides away, then its `onClose` runs. */
export const useCloseSheet = () => useContext(CloseSheet);

/**
 * A sheet (docs/ux-plan.md §4.5). On a phone it rises from the bottom, follows the finger, and a
 * flick down puts it away; on wider screens it's a panel in the middle. Built on Base UI's Drawer, so
 * focus stays inside while it's open, Escape or a tap outside closes it, focus goes back where it
 * was, and a field in it stays above the on-screen keyboard. Rendering it opens it; `onClose` runs
 * once it has gone, so the caller can stop rendering it then.
 */
/** A sheet's title and its Done button, which closes it. */
export function SheetHeader({ title, children }: { title: string; children?: ReactNode }) {
  const close = useCloseSheet();
  return (
    <header className="sheet-header">
      <Drawer.Title render={<h2 />}>{title}</Drawer.Title>
      {children}
      <button className="text-btn" onClick={close}>
        Done
      </button>
    </header>
  );
}

const phone = window.matchMedia("(max-width: 767px)");
/** A phone sheet's stops: half the screen, and all of it. */
const STOPS = [0.5, 1];

/**
 * `stops` (phones only) says where a sheet taller than half the screen opens: at "medium" it covers
 * half and a drag up takes it to full height, where its contents scroll; "large" opens it at full
 * height, and a drag down brings it to half before it goes away. A sheet shorter than half the screen
 * is as tall as what's in it, either way.
 */
export function Sheet(props: { label: string; onClose: () => void; className?: string; stops?: "medium" | "large"; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [stops] = useState(() => (props.stops && phone.matches ? props.stops : null));
  // Mount closed, then open, so it slides in.
  useEffect(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  return (
    <Drawer.Root
      open={open}
      onOpenChange={(o) => !o && setOpen(false)}
      onOpenChangeComplete={(o) => !o && props.onClose()}
      snapPoints={stops ? STOPS : undefined}
      defaultSnapPoint={stops ? (stops === "medium" ? 0.5 : 1) : undefined}
    >
      <Drawer.VirtualKeyboardProvider>
        <Drawer.Portal>
          <Drawer.Backdrop className={"sheet-backdrop" + (stops ? " stops" : "")} />
          <Drawer.Viewport className="sheet-viewport">
            <Drawer.Popup className={"sheet" + (stops ? " stops" : "") + (props.className ? ` ${props.className}` : "")} aria-label={props.label}>
              <div className="sheet-grabber" aria-hidden="true" />
              <Drawer.Content className="sheet-content">
                <CloseSheet.Provider value={close}>{props.children}</CloseSheet.Provider>
              </Drawer.Content>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.VirtualKeyboardProvider>
    </Drawer.Root>
  );
}
