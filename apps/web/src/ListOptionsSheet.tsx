/**
 * A note's List Options as a sheet (docs/settings-plan.md §5.2): on a phone, where the ••• menu has no room
 * for its Lists submenu, and from ⌘K ▸ List Options… anywhere. It changes this note only; Settings ▸ Lists
 * holds the defaults for notes that haven't chosen for themselves.
 */
import { LIST_ORDERS, LIST_ORDER_NAMES, flagColours, noteTitle } from "@quill/shared";
import type { LocalNote } from "./db";
import { currentContext, keysOf, run } from "./commands";
import { FLAG_COUNTS, flagColourList, listRulesOf } from "./settings";
import { Sheet, SheetHeader } from "./ui";
import * as I from "./icons";
import { FlagDots } from "./SettingsSheet";

export function ListOptionsSheet({ note, onClose }: { note: LocalNote; onClose: () => void }) {
  const rules = listRulesOf(note);
  const go = (id: string, arg?: unknown) => run(id, arg, { ...currentContext(), targets: [note] });
  return (
    <Sheet label="List Options" onClose={onClose}>
      <SheetHeader title="List Options" />
      <p className="sheet-sub muted">
        “{noteTitle(note.body) || "Untitled"}” · {note.lists ? "this note's own settings" : "using your defaults"}
      </p>
      <section className="sheet-section">
        <label className="switch-row">
          <span>
            Flagged Items on Top
            <small>Most urgent colour first (red, then yellow…), above the rest of each list.</small>
          </span>
          <input type="checkbox" checked={rules.flagsFirst} onChange={() => go("note.flagsFirst")} data-command="note.flagsFirst" />
        </label>
        <label className="switch-row">
          <span>
            Checked Items at Bottom
            <small>When you check off an item, it moves below the items still to do.</small>
          </span>
          <input type="checkbox" checked={rules.checkedLast} onChange={() => go("note.checkedLast")} data-command="note.checkedLast" />
        </label>
      </section>
      <section className="sheet-section">
        <h3>Flag Colours</h3>
        <div className="flag-counts" role="radiogroup" aria-label="Flag colours">
          {FLAG_COUNTS.map((n) => (
            <button
              key={n}
              className="flag-count"
              role="radio"
              aria-checked={rules.flagCount === n}
              data-command="note.flagCount"
              onClick={() => go("note.flagCount", n)}
            >
              {n}
            </button>
          ))}
        </div>
        <p className="muted flag-count-hint">
          <FlagDots count={rules.flagCount} /> {flagColourList(rules.flagCount)}.
          <span className="hide-touch">
            {" "}
            {keysOf("list.flag.red")} to {keysOf(`list.flag.${flagColours(rules.flagCount).at(-1)}`)} flag an item.
          </span>
        </p>
      </section>
      <section className="sheet-section">
        <h3>Keep Lists Sorted</h3>
        <div className="choice-list" role="radiogroup" aria-label="Keep lists sorted">
          {LIST_ORDERS.map((o) => (
            <button
              key={o}
              className="choice-row"
              role="radio"
              aria-checked={rules.order === o}
              aria-current={rules.order === o || undefined}
              data-command="note.listOrder"
              onClick={() => go("note.listOrder", o)}
            >
              <span className="choice-name">{LIST_ORDER_NAMES[o]}</span>
              {rules.order === o && <I.Check width={18} height={18} className="choice-check" />}
            </button>
          ))}
        </div>
      </section>
      {note.lists && (
        <button className="text-btn" data-command="note.listDefaults" onClick={() => go("note.listDefaults")}>
          Use My Defaults
        </button>
      )}
    </Sheet>
  );
}
