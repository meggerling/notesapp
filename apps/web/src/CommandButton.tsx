import type { ReactNode } from "react";
import { command, keysOf, run, titleOf, currentContext } from "./commands";
import { Tip } from "./ui";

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
      >
        {props.children}
      </button>
    </Tip>
  );
}
