/**
 * The app's own undo stack, for actions outside the editor (trash, move, pin, delete folder, …).
 * The editor keeps its own history; ⌘Z goes there while you're typing, and here otherwise.
 *
 * Undo never lives only in a toast: an action stays undoable after its toast has gone.
 */

export interface UndoEntry {
  /** What was done, e.g. "Moved to the Trash". */
  label: string;
  /** Returns false if there was nothing left to undo (say the note has since been deleted). */
  run: () => unknown;
  /** Called when the entry is used, e.g. to close its toast. */
  onTaken?: () => void;
}

const LIMIT = 30;
const stack: UndoEntry[] = [];

/** Records how to reverse an action that was just done. */
export function remember(label: string, run: () => unknown): UndoEntry {
  const entry: UndoEntry = { label, run };
  stack.push(entry);
  if (stack.length > LIMIT) stack.shift();
  return entry;
}

/** Reverses `entry` (once) and drops it from the stack. False if it was already used, or changed nothing. */
export async function runUndo(entry: UndoEntry): Promise<boolean> {
  const i = stack.indexOf(entry);
  if (i < 0) return false;
  stack.splice(i, 1);
  entry.onTaken?.();
  return (await entry.run()) !== false;
}

/** The most recent action that can still be undone. */
export const lastUndo = (): UndoEntry | undefined => stack[stack.length - 1];
