import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { htmlToText, noteTitle } from "@quill/shared";
import type { LocalNote } from "./db";
import * as I from "./icons";

export interface Command {
  id: string;
  label: string;
  icon: ReactNode;
  /** Extra words it matches, e.g. "go" for views. */
  keywords?: string;
  hint?: ReactNode;
  run: () => void;
}

interface Row {
  key: string;
  group: string;
  label: string;
  icon: ReactNode;
  hint?: ReactNode;
  run: () => void;
}

/** ⌘K: jump to a note or folder, or run an action, from the keyboard. */
export function CommandBar(props: { commands: Command[]; notes: LocalNote[]; onOpenNote: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  const rows = useMemo<Row[]>(() => {
    const match = (hay: string) => terms.every((t) => hay.toLowerCase().includes(t));
    const notes = props.notes
      .filter((n) => n.trashedAt === null)
      .map((n) => ({ n, title: noteTitle(n.body) }))
      .filter(({ n, title }) => !terms.length || match(title) || match(htmlToText(n.body)))
      // Title matches first, then the most recent.
      .sort((a, b) => Number(match(b.title)) - Number(match(a.title)) || b.n.updatedAt - a.n.updatedAt)
      .slice(0, terms.length ? 8 : 5)
      .map(({ n, title }) => ({
        key: "note:" + n.id,
        group: terms.length ? "Notes" : "Recent notes",
        label: title,
        icon: <I.Pages width={16} height={16} />,
        run: () => props.onOpenNote(n.id),
      }));
    const commands = props.commands
      .filter((c) => !terms.length || match(c.label + " " + (c.keywords ?? "")))
      .map((c) => ({ key: c.id, group: "Actions", label: c.label, icon: c.icon, hint: c.hint, run: c.run }));
    return terms.length ? [...commands.slice(0, 8), ...notes] : [...notes, ...commands];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, props.notes, props.commands]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = (r: Row | undefined) => {
    if (!r) return;
    props.onClose();
    r.run();
  };

  let lastGroup = "";
  return (
    <div className="cmd-backdrop" onClick={props.onClose}>
      <div className="cmd" role="dialog" aria-modal="true" aria-label="Commands" onClick={(e) => e.stopPropagation()}>
        <label className="cmd-input">
          <I.Search width={18} height={18} />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-list"
            aria-activedescendant={rows[active] ? `cmd-${active}` : undefined}
            placeholder="Find a note, folder or action"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, rows.length - 1));
              else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
              else if (e.key === "Enter") run(rows[active]);
              else if (e.key === "Escape") props.onClose();
              else return;
              e.preventDefault();
            }}
          />
          <kbd>esc</kbd>
        </label>
        <div className="cmd-list" id="cmd-list" role="listbox" ref={listRef}>
          {rows.map((r, i) => {
            const heading = r.group !== lastGroup ? <div className="cmd-group" role="presentation">{r.group}</div> : null;
            lastGroup = r.group;
            return (
              <div key={r.key} role="presentation">
                {heading}
                <div
                  id={`cmd-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  className={"cmd-row" + (i === active ? " active" : "")}
                  onMouseMove={() => setActive(i)}
                  onClick={() => run(r)}
                >
                  <span className="cmd-icon">{r.icon}</span>
                  <span className="cmd-label">{r.label}</span>
                  {r.hint && <span className="hint">{r.hint}</span>}
                </div>
              </div>
            );
          })}
          {!rows.length && <p className="cmd-empty">Nothing matches “{query}”.</p>}
        </div>
      </div>
    </div>
  );
}
