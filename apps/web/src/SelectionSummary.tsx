import { useEffect } from "react";
import { command, currentContext, isEnabled, keysOf, run, titleOf } from "./commands";
import { focusPane } from "./panes";
import { Tip } from "./ui";

/** One action for the selected notes, labelled as it stands ("Pin 3 Notes"). */
function Action({ id, danger }: { id: string; danger?: boolean }) {
  const ctx = currentContext();
  const c = command(id);
  if (!isEnabled(c, ctx)) return null;
  const Icon = c.icon;
  return (
    <Tip label={titleOf(c, ctx)} keys={keysOf(id)}>
      <button className={"summary-btn" + (danger ? " danger" : "")} onClick={() => run(id)} data-command={id}>
        {Icon && <Icon width={18} height={18} />}
        {titleOf(c, ctx).replace(/ \d+ Notes/, "")}
      </button>
    </Tip>
  );
}

/**
 * In place of the editor while several notes are selected (⌘-click, ⇧-click, ⌘A): how many, and
 * what you can do to all of them. The same actions are in the right-click menu and the ⌘K bar.
 */
export function SelectionSummary({ count, onClear }: { count: number; onClear: () => void }) {
  const ctx = currentContext();
  const inTrash = ctx.targets.every((n) => n.trashedAt !== null);
  // Escape deselects from anywhere (the list handles it itself), except in a field, menu or dialog.
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      const el = e.target as Element;
      if (e.key !== "Escape" || e.defaultPrevented || el.closest?.('input,textarea,[contenteditable],[role="menu"],[role="dialog"],[role="alertdialog"]')) return;
      onClear();
      focusPane("list");
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClear]);
  return (
    <section className="editor-pane summary" aria-label={`${count} notes selected`}>
      <div className="summary-card">
        <div className="summary-stack" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <h2 className="summary-title">{count} notes selected</h2>
        <div className="summary-actions">
          {inTrash ? (
            <>
              <Action id="note.restore" />
              <Action id="note.deleteForever" danger />
            </>
          ) : (
            <>
              <Action id="note.moveTo" />
              <Action id="note.pin" />
              <Action id="note.copyMarkdown" />
              <Action id="note.trash" danger />
            </>
          )}
        </div>
        <button className="text-btn" onClick={onClear}>
          Deselect <kbd className="hide-touch">esc</kbd>
        </button>
      </div>
    </section>
  );
}
