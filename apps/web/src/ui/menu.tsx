import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Menu as Base } from "@base-ui/react/menu";
import { ContextMenu as BaseContext } from "@base-ui/react/context-menu";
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

/**
 * A menu that opens where you right-click (or long-press, on a touch screen) inside `trigger`, which
 * is rendered as is with the menu's handlers added. `itemAt` says what the pressed element is (a
 * note's id, say), or null where there's no menu; it's asked on every touch, so it only looks.
 * `onOpen` runs with that item once the menu really opens; `menu` is rendered while it's open.
 */
export function ContextMenu<T>(props: {
  trigger: ReactElement;
  label: string;
  width?: number;
  itemAt: (target: Element) => T | null;
  onOpen: (item: T) => void;
  onClose?: () => void;
  menu: ReactNode;
  /**
   * In the Mac app, a right-click shows a native menu instead (docs/ux-plan.md §9): this shows it,
   * once `onOpen` has run, and settles once it's closed and what was chosen has run (desktopMenu.ts).
   */
  native?: () => Promise<void>;
}) {
  const pressed = useRef<T | null>(null);
  const check = (e: { type: string; target: EventTarget; preventDefault(): void; preventBaseUIHandler(): void }) => {
    pressed.current = e.target instanceof Element ? props.itemAt(e.target) : null;
    if (pressed.current === null) return e.preventBaseUIHandler();
    const bridge = window.quillDesktop;
    if (e.type === "contextmenu" && bridge?.popup && props.native) {
      e.preventBaseUIHandler();
      e.preventDefault();
      const item = pressed.current;
      // Make it the target first, so the menu describes what it's for.
      flushSync(() => props.onOpen(item));
      void props.native().finally(() => props.onClose?.());
    }
  };
  return (
    <BaseContext.Root
      onOpenChange={(open) => open && pressed.current !== null && props.onOpen(pressed.current)}
      onOpenChangeComplete={(o) => !o && props.onClose?.()}
    >
      <BaseContext.Trigger render={props.trigger} onContextMenu={check} onTouchStart={check} />
      <BaseContext.Portal>
        <BaseContext.Positioner className="menu-positioner" collisionPadding={8}>
          <BaseContext.Popup className="menu" style={{ width: props.width ?? 240 }} aria-label={props.label}>
            {props.menu}
          </BaseContext.Popup>
        </BaseContext.Positioner>
      </BaseContext.Portal>
    </BaseContext.Root>
  );
}

/** A row that opens a menu of its own to the side, e.g. Move to ▸. */
export function MenuSubmenu(props: { label: string; icon?: ReactNode; disabled?: boolean; width?: number; children: ReactNode }) {
  return (
    <Base.SubmenuRoot disabled={props.disabled}>
      <Base.SubmenuTrigger className="menu-item">
        {props.icon}
        <span className="menu-label">{props.label}</span>
        <I.Chevron className="menu-chevron" width={14} height={14} />
      </Base.SubmenuTrigger>
      <Base.Portal>
        <Base.Positioner className="menu-positioner" sideOffset={2} alignOffset={-5} collisionPadding={8}>
          <Base.Popup className="menu" style={{ width: props.width ?? 220 }} aria-label={props.label}>
            {props.children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.SubmenuRoot>
  );
}

/** A setting that's on or off, e.g. Group by Date. Like a Mac menu, choosing it closes the menu. */
export function MenuCheckboxItem(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
  command?: string;
  /** An icon, where the items around it have one (so the labels line up). */
  icon?: ReactNode;
}) {
  return (
    <Base.CheckboxItem
      className="menu-item"
      checked={props.checked}
      onCheckedChange={props.onChange}
      disabled={props.disabled}
      closeOnClick
      data-command={props.command}
    >
      {props.icon}
      <span className="menu-label">{props.children}</span>
      <Base.CheckboxItemIndicator className="menu-check" keepMounted={false}>
        <I.Check width={16} height={16} />
      </Base.CheckboxItemIndicator>
    </Base.CheckboxItem>
  );
}

/** One of several choices, as a row with a tick (e.g. Sort by Title). Picking it keeps the menu open. */
export function MenuChoice(props: { value: string; children: ReactNode; command?: string }) {
  return (
    <Base.RadioItem className="menu-item" value={props.value} closeOnClick data-command={props.command}>
      <span className="menu-label">{props.children}</span>
      <Base.RadioItemIndicator className="menu-check" keepMounted={false}>
        <I.Check width={16} height={16} />
      </Base.RadioItemIndicator>
    </Base.RadioItem>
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
  /** The registry command it runs (for tests that check every command can be reached). */
  command?: string;
  /** A note at the right, e.g. when a reminder preset is for. */
  meta?: ReactNode;
  /** Picking it leaves the menu open (it changes what the menu shows). */
  keepOpen?: boolean;
}) {
  return (
    <Base.Item
      className={"menu-item" + (props.danger ? " danger" : "")}
      onClick={props.onClick}
      closeOnClick={!props.keepOpen}
      disabled={props.disabled}
      aria-current={props.checked || undefined}
      data-command={props.command}
    >
      {props.icon}
      <span className="menu-label">{props.children}</span>
      {props.meta && <span className="menu-meta">{props.meta}</span>}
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
  label?: string;
  value: T;
  onChange: (value: T) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Base.Group>
      {props.label && <Base.GroupLabel className="menu-caption">{props.label}</Base.GroupLabel>}
      <Base.RadioGroup className={props.className} value={props.value} onValueChange={(v) => props.onChange(v as T)}>
        {props.children}
      </Base.RadioGroup>
    </Base.Group>
  );
}

export function MenuRadioItem(props: {
  value: string;
  label: string;
  className?: string;
  /** What it shows (a symbol); without it, CSS draws it (an ink swatch). */
  children?: ReactNode;
  [data: `data-${string}`]: string | undefined;
}) {
  const { value, label, className, children, ...data } = props;
  return (
    <Base.RadioItem className={className} value={value} label={label} aria-label={label} title={label} closeOnClick={false} {...data}>
      {children}
    </Base.RadioItem>
  );
}
