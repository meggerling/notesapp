import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Menu as Base } from "@base-ui/react/menu";
import * as I from "../icons";

/**
 * A popover menu below (or above, if there's no room) `anchor`, its right edge lined up with the
 * anchor's. Arrow keys and typing a letter move between items; Escape, a click outside or picking an
 * item closes it, and focus goes back to where it was. `onClose` runs once it has faded out.
 */
export function Menu(props: {
  anchor: DOMRect;
  onClose: () => void;
  label: string;
  width?: number;
  align?: "start" | "end";
  children: ReactNode;
}) {
  const { anchor, onClose, width = 240 } = props;
  const virtual = useMemo(() => ({ getBoundingClientRect: () => anchor }), [anchor]);
  // Mount closed, then open, so the menu animates in.
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(true), []);
  return (
    <Base.Root open={open} onOpenChange={(o) => !o && setOpen(false)} onOpenChangeComplete={(o) => !o && onClose()}>
      <Base.Portal>
        <Base.Positioner
          className="menu-positioner"
          anchor={virtual}
          side="bottom"
          align={props.align ?? "end"}
          sideOffset={6}
          collisionPadding={8}
        >
          <Base.Popup className="menu" style={{ width }} aria-label={props.label}>
            {props.children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

/** One menu row. `checked` marks the current choice with a tick; `keys` shows its shortcut. */
export function MenuItem(props: {
  onClick: () => void;
  children: ReactNode;
  icon?: ReactNode;
  keys?: string;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
}) {
  return (
    <Base.Item
      className={"menu-item" + (props.danger ? " danger" : "")}
      onClick={props.onClick}
      disabled={props.disabled}
      aria-current={props.checked || undefined}
    >
      {props.icon}
      <span className="menu-label">{props.children}</span>
      {props.keys && <kbd className="hide-touch">{props.keys}</kbd>}
      {props.checked && <I.Check className="menu-check" width={16} height={16} />}
    </Base.Item>
  );
}

/** Items under a small caption, e.g. "Move to". */
export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Base.Group>
      <Base.GroupLabel className="menu-caption">{label}</Base.GroupLabel>
      {children}
    </Base.Group>
  );
}

export function MenuSeparator() {
  return <Base.Separator className="menu-sep" />;
}

/** A row of choices where one is picked, e.g. a folder's ink. Picking one keeps the menu open. */
export function MenuRadioGroup<T extends string>(props: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Base.Group>
      <Base.GroupLabel className="menu-caption">{props.label}</Base.GroupLabel>
      <Base.RadioGroup className={props.className} value={props.value} onValueChange={(v) => props.onChange(v as T)}>
        {props.children}
      </Base.RadioGroup>
    </Base.Group>
  );
}

export function MenuRadioItem(props: { value: string; label: string; className?: string; [data: `data-${string}`]: string }) {
  const { value, label, className, ...data } = props;
  return <Base.RadioItem className={className} value={value} label={label} aria-label={label} title={label} closeOnClick={false} {...data} />;
}
