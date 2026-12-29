import { useMemo, useState, useSyncExternalStore } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { commands, formatKey, formatSingle, nameOf, primaryKey, singleKeys, type Command } from "./commands";
import { settings } from "./settings";
import { keyLabel } from "./platform";

interface Row {
  name: string;
  keys: string[];
}

const GROUPS: [Command["group"], string][] = [
  ["Note", "Notes"],
  ["Go", "Go"],
  ["Folder", "Folders"],
  ["View", "View"],
  ["Edit", "Edit"],
  ["Format", "Text"],
  ["List", "Lists"],
  ["Table", "Tables"],
  ["App", "ProperNotes"],
];

const mod = keyLabel("⌘", "Ctrl+");

/** Keys that aren't commands: moving around and selecting. */
function fixedSections(letters: boolean): [string, Row[]][] {
  return [
    [
      "Note list",
      [
        { name: "Move up or down", keys: letters ? ["↑ ↓", "K J"] : ["↑ ↓"] },
        { name: "Select more above or below", keys: ["⇧↑ ⇧↓"] },
        { name: "Add to or remove from the selection", keys: letters ? [`${mod}click`, "X"] : [`${mod}click`] },
        { name: "Select a range", keys: ["⇧click"] },
        { name: "Select all", keys: [`${mod}A`] },
        { name: "Deselect", keys: ["esc"] },
        { name: "Edit the note", keys: [keyLabel("↵", "Enter")] },
        { name: "Go to the sidebar or the note", keys: ["← →"] },
        ...(letters ? [] : [{ name: "Jump to a title", keys: ["Type its first letters"] }]),
      ],
    ],
    [
      "Moving around",
      [
        { name: "Next region (sidebar, list, note)", keys: ["Tab", "⇧Tab"] },
        { name: "From search to the list", keys: ["↓"] },
      ],
    ],
  ];
}

/** Every shortcut, generated from the registry: ? or ⌘/ (Linear, Evernote). */
export function ShortcutsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { singleKeys: letters } = useSyncExternalStore(settings.subscribe, settings.get);
  const [query, setQuery] = useState("");

  const sections = useMemo(() => {
    const byGroup = new Map<string, Row[]>();
    for (const c of commands()) {
      const key = primaryKey(c);
      const single = letters ? singleKeys(c).map(([k]) => formatSingle(k)) : [];
      if (!key && !single.length) continue;
      const label = GROUPS.find(([g]) => g === c.group)?.[1] ?? c.group;
      const rows = byGroup.get(label) ?? [];
      if (c.id === "go.scope") {
        // One row per sequence: G then E, Everything.
        const names: Record<string, string> = { all: "Everything", flagged: "Flagged", trash: "Trash" };
        for (const [k, arg] of singleKeys(c)) rows.push({ name: `Go to ${names[arg as string] ?? arg}`, keys: [formatSingle(k).replace(" ", " then ")] });
      } else {
        const row = { name: nameOf(c), keys: [...(key ? [formatKey(key)] : []), ...single] };
        // ⌘Z undoes typing in a note and the last action elsewhere: one row.
        if (!rows.some((r) => r.name === row.name && r.keys.join() === row.keys.join())) rows.push(row);
      }
      byGroup.set(label, rows);
    }
    const all: [string, Row[]][] = [...fixedSections(letters), ...GROUPS.map(([, label]) => [label, byGroup.get(label) ?? []] as [string, Row[]])];
    const q = query.trim().toLowerCase();
    return all
      .map(([label, rows]) => [label, q ? rows.filter((r) => `${r.name} ${label}`.toLowerCase().includes(q)) : rows] as [string, Row[]])
      .filter(([, rows]) => rows.length);
  }, [letters, query]);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()} onOpenChangeComplete={(o) => !o && setQuery("")}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Viewport className="dialog-viewport">
          <Dialog.Popup className="dialog shortcuts">
            <header className="shortcuts-header">
              <Dialog.Title className="dialog-title">Keyboard Shortcuts</Dialog.Title>
              <input
                className="shortcuts-filter"
                type="search"
                placeholder="Find a shortcut"
                aria-label="Find a shortcut"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <Dialog.Close className="text-btn">Done</Dialog.Close>
            </header>
            <div className="shortcuts-body">
              {sections.map(([label, rows]) => (
                <section key={label} className="shortcuts-section">
                  <h3>{label}</h3>
                  <dl>
                    {rows.map((r) => (
                      <div key={r.name} className="shortcut-row">
                        <dt>{r.name}</dt>
                        <dd>
                          {r.keys.map((k, i) => (
                            <span key={k}>
                              {i > 0 && <span className="or">or</span>}
                              <kbd>{k}</kbd>
                            </span>
                          ))}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
              {!sections.length && <p className="muted">No shortcut matches “{query}”.</p>}
            </div>
            <Dialog.Description className="shortcuts-foot">
              {letters
                ? "Single-letter shortcuts work when you aren't typing. You can turn them off in Settings."
                : "Single-letter shortcuts are off. You can turn them on in Settings."}
            </Dialog.Description>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
