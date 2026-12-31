import type { ReactNode } from "react";
import { command, currentContext, isEnabled, keysOf, run, titleOf } from "./commands";
import { MenuItem, Tip } from "./ui";

export interface ButtonState {
  /** Pressed (a style or list that's on). */
  on?: boolean;
  enabled: boolean;
}

/**
 * A toolbar button for a registry command: its name and shortcut in the tooltip ("Bold ⌘B"), pressed
 * when the command is on, disabled when it doesn't apply. It doesn't take focus, so the cursor and
 * the on-screen keyboard stay in the note.
 */
export function CommandButton(props: { id: string; state: ButtonState; className?: string; children: ReactNode }) {
  const { id, state } = props;
  const title = titleOf(command(id), currentContext());
  return (
    <Tip label={title} keys={keysOf(id)}>
      <button
        className={`cap-btn ${props.className ?? ""}${state.on ? " active" : ""}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(id)}
        disabled={!state.enabled}
        aria-label={title}
        aria-pressed={state.on}
        data-command={id}
      >
        {props.children}
      </button>
    </Tip>
  );
}

/**
 * A menu row for a registry command, as it stands right now: its title ("Pin 3 Notes"), icon and
 * shortcut, and greyed out when it doesn't apply.
 */
export function CommandItem(props: { id: string; arg?: unknown; label?: string; icon?: ReactNode; danger?: boolean; meta?: ReactNode }) {
  const ctx = currentContext();
  const c = command(props.id);
  const Icon = c.icon;
  return (
    <MenuItem
      command={props.id}
      icon={props.icon ?? (Icon ? <Icon width={16} height={16} /> : <span className="menu-blank" />)}
      keys={keysOf(props.id)}
      danger={props.danger}
      meta={props.meta}
      disabled={!isEnabled(c, ctx)}
      onClick={() => run(props.id, props.arg)}
    >
      {props.label ?? titleOf(c, ctx)}
    </MenuItem>
  );
}
