import type { ReactElement, ReactNode } from "react";
import { Tooltip } from "@base-ui/react/tooltip";

/** A phone or tablet without a pointer: nothing to hover, and no keyboard to show shortcuts for. */
const noHover = typeof matchMedia === "function" && matchMedia("(hover: none)").matches;

/**
 * A label with its shortcut, e.g. "Bold ⌘B", shown on hover or keyboard focus after a short delay.
 * Once one is showing, its neighbours open at once. Left out on touch screens: a tooltip opening there
 * (when focus returns to a button after a menu closes) makes iOS treat the next tap as a hover.
 */
export function Tip({ label, keys, children, side = "top" }: { label: ReactNode; keys?: string; children: ReactElement; side?: "top" | "bottom" }) {
  if (noHover) return children;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner className="tip-positioner" side={side} sideOffset={8} collisionPadding={8}>
          <Tooltip.Popup className="tip">
            {label}
            {keys && <kbd>{keys}</kbd>}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** Shares the hover delay between tooltips, so moving along a toolbar doesn't wait again. */
export function TipProvider({ children }: { children: ReactNode }) {
  return <Tooltip.Provider delay={500}>{children}</Tooltip.Provider>;
}
